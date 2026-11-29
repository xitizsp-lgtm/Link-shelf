const http = require('http'), fs = require('fs'), path = require('path'), dns = require('dns').promises, net = require('net');
const PORT = process.env.PORT || 3000, CODE = process.env.SIGNUP_CODE || '', MAX_USERS = +process.env.MAX_USERS || 20;
const store = require('./store')({ dir: process.env.DATA_DIR || path.join(__dirname, 'data'), url: process.env.DATABASE_URL || '' });
if (!store.persistent) console.warn('WARNING: no permanent storage detected. Accounts and saved data will be erased on restart. Set DATABASE_URL to a free database (see README), or add a Render Disk.');

const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
const readBody = req => new Promise(ok => {
  let b = ''; req.on('data', c => { b += c; if (b.length > 2e6) req.destroy(); });
  req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch { ok({}); } });
});

// Block requests to private/internal addresses (so the site can't be used to probe your network)
function priv(ip) {
  if (net.isIPv6(ip)) return ip === '::' || /^(::1$|f[cd]|fe80|::ffff:)/i.test(ip);
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}
async function safe(u) {
  const x = new URL(u);
  if (!/^https?:$/.test(x.protocol)) throw new Error('bad protocol');
  const r = await dns.lookup(x.hostname, { all: true });
  if (r.some(a => priv(a.address))) throw new Error('private address');
}

const ent = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
function tag(html, names) {
  for (const m of html.matchAll(/<meta\s[^>]*>/gi)) {
    const t = m[0], k = (t.match(/(?:property|name)\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (k && names.includes(k.toLowerCase())) {
      const c = t.match(/content\s*=\s*"([^"]*)"|content\s*=\s*'([^']*)'/i) || [];
      if (c[1] || c[2]) return ent(c[1] || c[2]);
    }
  }
  return '';
}
function parse(html) {
  const t = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  return { title: tag(html, ['og:title', 'twitter:title']) || ent(t || ''), description: tag(html, ['og:description', 'description', 'twitter:description']) };
}
async function meta(url) {
  let u = url;
  for (let i = 0; i < 5; i++) {
    await safe(u);
    const r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; LinkShelf/1.0)', accept: 'text/html' } });
    const loc = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && loc) { u = new URL(loc, u).href; continue; }
    if (!/html/.test(r.headers.get('content-type') || '')) return {};
    const rd = r.body.getReader(), dec = new TextDecoder(); let html = '';
    while (html.length < 3e5) {
      const { done, value } = await rd.read(); if (done) break;
      html += dec.decode(value, { stream: true }); if (/<\/head>/i.test(html)) break;
    }
    rd.cancel().catch(() => {});
    return parse(html);
  }
  return {};
}

const RULES = [
  ['Video', /youtube\.com|youtu\.be|vimeo|twitch|netflix|tiktok|nicovideo/],
  ['Social', /twitter\.com|x\.com|reddit|facebook|instagram|linkedin|threads\.net|discord|pinterest|bsky/],
  ['Code', /github|gitlab|stackoverflow|npmjs|dev\.to|codepen|replit|developer\.|docs\.|huggingface/],
  ['Shopping', /amazon|ebay|etsy|aliexpress|rakuten|shopify|\/shop|store\./],
  ['News', /news|bbc\.|cnn\.|nytimes|theguardian|reuters|bloomberg|substack|medium\.com/],
  ['Learning', /wikipedia|coursera|udemy|khanacademy|\.edu|\.ac\.|tutorial|course/],
  ['Music', /spotify|soundcloud|bandcamp|music\./],
  ['Design', /figma|dribbble|behance|canva|unsplash|pexels/],
  ['Games', /steampowered|itch\.io|roblox|epicgames|gamespot|ign\.com/],
  ['Tools', /generator|converter|tool/]
];
function category(url, m) {
  const text = (m.title + ' ' + m.description).toLowerCase();
  for (const [c, re] of RULES) if (re.test(url.toLowerCase())) return c;
  for (const [c, re] of RULES) if (c !== 'Tools' && re.test(text)) return c;
  return 'Other';
}

const crypto = require('crypto');
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 32);
const wait = ms => new Promise(r => setTimeout(r, ms));
async function newSession(uid) {
  const token = crypto.randomBytes(24).toString('hex');
  await store.addSession(token, uid, Date.now() + 365 * 864e5);
  return token;
}
async function userOf(req) {
  const t = req.headers['x-token']; if (!t || typeof t !== 'string') return null;
  const s = await store.getSession(t); return s && s.exp > Date.now() ? s.uid : null;
}
async function account(p, req, res) {
  const b = await readBody(req);
  const name = String(b.username || '').trim().toLowerCase(), pw = String(b.password || '');
  if (p === '/api/signup') {
    if (!/^[a-z0-9_.-]{3,30}$/.test(name)) return json(res, 400, { error: 'Username: 3 to 30 letters, numbers, dots or dashes.' });
    if (pw.length < 8 || pw.length > 200) return json(res, 400, { error: 'Password must be at least 8 characters.' });
    if (CODE && b.code !== CODE) { await wait(600); return json(res, 403, { error: 'That invite code is not right.' }); }
    if (await store.getUser(name)) return json(res, 409, { error: 'That username is taken.' });
    if (await store.countUsers() >= MAX_USERS) return json(res, 403, { error: 'This site is full.' });
    const salt = crypto.randomBytes(16).toString('hex'), id = crypto.randomBytes(6).toString('hex');
    if (!(await store.addUser(name, { id, salt, hash: hashPw(pw, salt).toString('hex') }))) return json(res, 409, { error: 'That username is taken.' });
    return json(res, 200, { token: await newSession(id) });
  }
  const u = await store.getUser(name);
  const h = hashPw(pw, u ? u.salt : 'x'.repeat(32));
  if (!u || !crypto.timingSafeEqual(h, Buffer.from(u.hash, 'hex'))) { await wait(600); return json(res, 401, { error: 'Wrong username or password.' }); }
  return json(res, 200, { token: await newSession(u.id) });
}
const COMMON = async (p, req, res) => {
  if (p === '/api/config') return json(res, 200, { code: !!CODE, persistent: store.persistent });
  if (p === '/api/signup' || p === '/api/login') { if (req.method !== 'POST') return json(res, 405, {}); return account(p, req, res); }
  if (p === '/api/logout') { const t = req.headers['x-token']; if (t) await store.delSession(String(t)); return json(res, 200, { ok: true }); }
  return null;
};
const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  try {
    if (p.startsWith('/api/')) {
      if (await COMMON(p, req, res) !== null || res.writableEnded) return;
      const uid = await userOf(req);
      if (!uid) { await wait(300); return json(res, 401, { error: 'sign in' }); }
      if (p === '/api/links' && req.method === 'GET') {
        const d = await store.getDoc(uid, 'links') || {};
        return json(res, 200, { items: d.items || [] });
      }
      if (p === '/api/links' && req.method === 'PUT') {
        const b = await readBody(req);
        if (!Array.isArray(b.items)) return json(res, 400, { error: 'items' });
        await store.putDoc(uid, 'links', { items: b.items });
        return json(res, 200, { ok: true });
      }
      if (p === '/api/meta' && req.method === 'POST') {
        const { url } = await readBody(req); let m = {};
        try { m = await meta(url); } catch {}
        m = { title: m.title || '', description: m.description || '' };
        return json(res, 200, { ...m, category: category(url || '', m) });
      }
      return json(res, 404, { error: 'not found' });
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
  } catch (e) { console.error(e); if (!res.headersSent) json(res, 500, { error: 'server' }); }
});

(async () => {
  for (let i = 0; i < 4; i++) {
    try { await store.init(); break; }
    catch (e) { console.error('Database not ready:', e.message); if (i === 3) process.exit(1); await wait(2500); }
  }
  server.listen(PORT, () => console.log('Link shelf on port ' + PORT + ' (storage: ' + store.kind + ')' + (CODE ? '' : ' (WARNING: SIGNUP_CODE not set, anyone with the URL can create an account)')));
})();

// Where the data lives:
//   DATABASE_URL set  -> a Postgres database (e.g. a free Neon database). Survives restarts and redeploys.
//   otherwise         -> JSON files under DATA_DIR (needs a Render Disk, or just your own computer).
const fs = require('fs'), path = require('path');

module.exports = function makeStore({ dir, url }) {
  return url ? postgres(url) : files(dir);
};

function files(DIR) {
  fs.mkdirSync(DIR, { recursive: true });
  const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const wr = (f, o) => { fs.writeFileSync(f + '.tmp', JSON.stringify(o)); fs.renameSync(f + '.tmp', f); };
  const U = path.join(DIR, 'users.json'), S = path.join(DIR, 'sessions.json');
  const udir = uid => { const d = path.join(DIR, 'u', uid); fs.mkdirSync(d, { recursive: true }); return d; };
  // On Render, files only survive restarts if DATA_DIR is a mounted Disk (a different device from the temporary root).
  const persistent = !process.env.RENDER || (!!process.env.DATA_DIR && (() => { try { return fs.statSync(DIR).dev !== fs.statSync('/').dev; } catch { return false; } })());
  return {
    kind: 'files', persistent,
    async init() {},
    async getUser(n) { return rd(U, {})[n] || null; },
    async countUsers() { return Object.keys(rd(U, {})).length; },
    async addUser(n, rec) { const u = rd(U, {}); if (u[n]) return false; u[n] = rec; wr(U, u); return true; },
    async addSession(t, uid, exp) { const s = rd(S, {}), now = Date.now(); for (const k in s) if (s[k].exp < now) delete s[k]; s[t] = { uid, exp }; wr(S, s); },
    async getSession(t) { return rd(S, {})[t] || null; },
    async delSession(t) { const s = rd(S, {}); if (s[t]) { delete s[t]; wr(S, s); } },
    async getDoc(uid, kind) { return rd(path.join(udir(uid), kind + '.json'), null); },
    async putDoc(uid, kind, o) { wr(path.join(udir(uid), kind + '.json'), o); },
    async getPhoto(uid, id) { const o = rd(path.join(udir(uid), 'photos', id + '.json'), null); return o ? o.data : null; },
    async putPhoto(uid, id, data) { const d = path.join(udir(uid), 'photos'); fs.mkdirSync(d, { recursive: true }); wr(path.join(d, id + '.json'), { data }); },
    async delPhoto(uid, id) { try { fs.unlinkSync(path.join(udir(uid), 'photos', id + '.json')); } catch {} }
  };
}

function postgres(raw) {
  const { Pool } = require('pg');
  const u = new URL(raw);
  u.searchParams.delete('channel_binding');
  const cfg = { connectionString: u.toString(), max: 4, idleTimeoutMillis: 30000, connectionTimeoutMillis: 20000 };
  if (!/^(localhost|127\.0\.0\.1)$/.test(u.hostname) && !u.searchParams.has('sslmode')) cfg.ssl = { rejectUnauthorized: false };
  const pool = new Pool(cfg);
  pool.on('error', e => console.error('Database connection dropped (it will reconnect):', e.message));
  const q = (text, params) => pool.query(text, params);
  return {
    kind: 'postgres', persistent: true,
    async init() {
      for (const sql of [
        'CREATE TABLE IF NOT EXISTS users (name text PRIMARY KEY, id text NOT NULL, salt text NOT NULL, hash text NOT NULL)',
        'CREATE TABLE IF NOT EXISTS sessions (token text PRIMARY KEY, uid text NOT NULL, exp bigint NOT NULL)',
        'CREATE TABLE IF NOT EXISTS docs (uid text NOT NULL, kind text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (uid, kind))',
        'CREATE TABLE IF NOT EXISTS photos (uid text NOT NULL, id text NOT NULL, data text NOT NULL, PRIMARY KEY (uid, id))'
      ]) await q(sql);
    },
    async getUser(n) { const r = await q('SELECT id, salt, hash FROM users WHERE name = $1', [n]); return r.rows[0] || null; },
    async countUsers() { const r = await q('SELECT count(*) AS n FROM users'); return Number(r.rows[0].n); },
    async addUser(n, rec) { const r = await q('INSERT INTO users (name, id, salt, hash) VALUES ($1, $2, $3, $4) ON CONFLICT (name) DO NOTHING', [n, rec.id, rec.salt, rec.hash]); return r.rowCount === 1; },
    async addSession(t, uid, exp) { await q('DELETE FROM sessions WHERE exp < $1', [Date.now()]); await q('INSERT INTO sessions (token, uid, exp) VALUES ($1, $2, $3)', [t, uid, exp]); },
    async getSession(t) { const r = await q('SELECT uid, exp FROM sessions WHERE token = $1', [t]); return r.rows[0] ? { uid: r.rows[0].uid, exp: Number(r.rows[0].exp) } : null; },
    async delSession(t) { await q('DELETE FROM sessions WHERE token = $1', [t]); },
    async getDoc(uid, kind) { const r = await q('SELECT data FROM docs WHERE uid = $1 AND kind = $2', [uid, kind]); return r.rows[0] ? r.rows[0].data : null; },
    async putDoc(uid, kind, o) { await q('INSERT INTO docs (uid, kind, data) VALUES ($1, $2, $3::jsonb) ON CONFLICT (uid, kind) DO UPDATE SET data = EXCLUDED.data', [uid, kind, JSON.stringify(o)]); },
    async getPhoto(uid, id) { const r = await q('SELECT data FROM photos WHERE uid = $1 AND id = $2', [uid, id]); return r.rows[0] ? r.rows[0].data : null; },
    async putPhoto(uid, id, data) { await q('INSERT INTO photos (uid, id, data) VALUES ($1, $2, $3) ON CONFLICT (uid, id) DO UPDATE SET data = EXCLUDED.data', [uid, id, data]); },
    async delPhoto(uid, id) { await q('DELETE FROM photos WHERE uid = $1 AND id = $2', [uid, id]); }
  };
}

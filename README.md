# Link shelf

Paste links and they become sorted, clickable cards with real titles.

## Put it online for free (Render + Neon)

Render's free plan forgets every file whenever the site sleeps or restarts, so the accounts and items live in a free Neon database instead.

### A. Make the free database (about 3 minutes)
1. Go to neon.com and sign up (free, no credit card).
2. Create a project. Any name. Pick a region close to you.
3. On the project page click **Connect** and copy the connection string. It starts with `postgresql://`.

### B. Put the code on GitHub
Create a new GitHub repository and upload these files so that `server.js` and `package.json` are at the top level.

### C. Deploy on Render
1. On render.com choose **New > Web Service** and pick your repository.
2. Settings: Runtime **Node**, Build Command `npm install`, Start Command `node server.js`, Instance Type **Free**.
3. Under Environment add two variables:
   - `DATABASE_URL`: the Neon connection string you copied
   - `SIGNUP_CODE`: a secret word you choose (you type it once when creating your account)
4. Deploy. Open the address Render gives you, tap **New here? Create an account**, and sign up.

You stay signed in on that phone. The first visit after the site has been idle takes up to a minute, because Render's free plan puts it to sleep. Your data is safe in Neon the whole time.

Use a separate Neon project for each app, so their accounts and data stay separate.

## Run it on your own computer (optional)
`npm install`, then `SIGNUP_CODE=test node server.js`, then open http://localhost:3000. Without `DATABASE_URL` it saves to a local `data` folder.

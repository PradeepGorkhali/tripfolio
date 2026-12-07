# Yatrafolio deployment

Yatrafolio can run as a split deployment:

- **API:** Netlify Functions backed by MongoDB Atlas.
- **Frontend:** static Vite build uploaded to cPanel.

The browser Firebase configuration and Maps key are public build-time settings. Never put MongoDB credentials or other server secrets in a `VITE_` variable.

## Required configuration

Copy `.env.example` to `.env` for local work. For production, configure the API variables in **Netlify → Site configuration → Environment variables**:

| Variable | Where | Purpose |
| --- | --- | --- |
| `MONGODB_URI` | Netlify | MongoDB Atlas connection string |
| `MONGODB_DB_NAME` | Netlify | Database name (defaults to `tripfolio`) |
| `FIREBASE_PROJECT_ID` | Netlify | Firebase project ID used to verify Firebase ID tokens |
| `CORS_ALLOWED_ORIGINS` | Netlify | Exact cPanel site origins, comma-separated, no paths |
| `VITE_API_BASE_URL` | Frontend build | Netlify site origin, e.g. `https://yatrafolio-api.netlify.app` |
| `VITE_GOOGLE_MAPS_API_KEY` | Frontend build | Optional browser Maps JavaScript API key |

For `CORS_ALLOWED_ORIGINS`, include every frontend origin users may visit, for example:

```text
https://example.com,https://www.example.com
```

The API uses the Firebase project ID from `firebase-applet-config.json` locally; set `FIREBASE_PROJECT_ID` in Netlify because serverless deployments should not depend on reading files outside the function bundle. Add the cPanel domain to Firebase Authentication's authorized domains as well.

MongoDB Atlas must allow connections from Netlify. Prefer a supported private-network/egress option; if your plan requires a public IP allowlist, use a dedicated least-privilege database user and understand that Netlify egress addresses may not be static.

## Deploy the API to Netlify

1. Import the repository as a Netlify site. `netlify.toml` sets `backend/` as the base directory, uses its lockfile, and configures the API function and `/.netlify/functions/api` rewrite.
2. Set `MONGODB_URI`, `MONGODB_DB_NAME`, `FIREBASE_PROJECT_ID`, and `CORS_ALLOWED_ORIGINS` in Netlify. Set `CORS_ALLOWED_ORIGINS` to the final HTTPS cPanel origin(s).
3. Deploy. The API health check is:

   ```text
   https://<your-netlify-site>.netlify.app/api/health
   ```

The Netlify site serves only a small API status page; the actual frontend is deployed separately.

## Build and upload the frontend to cPanel

1. Set `VITE_API_BASE_URL` in the root `.env` or `frontend/.env` to the Netlify site origin. Set `VITE_GOOGLE_MAPS_API_KEY` there if needed.
2. From the repository root, build the static frontend:

   ```bash
   npm --prefix frontend ci
   npm --prefix frontend run build
   ```

3. Upload the **contents** of `frontend/dist/` (including `.htaccess`) into the cPanel document root, commonly `public_html/`.
4. Ensure the cPanel site uses HTTPS and that its exact origin appears in `CORS_ALLOWED_ORIGINS`.

The Vite build embeds `VITE_API_BASE_URL` into the public JavaScript bundle, so rebuild and upload after changing it. The `.htaccess` file provides client-side route fallback for direct links and refreshes.

## Local development

At the repository root, `npm run dev` starts the combined local app. Alternatively, run the backend from `backend/` and the Vite frontend from `frontend/`; Vite proxies `/api/*` to `http://localhost:5001` by default. Leave `VITE_API_BASE_URL` empty for same-origin `/api` requests during local development.

Browser GPS requires a secure context: use `http://localhost:5173` on the development computer, or use the HTTPS site when testing from another device.

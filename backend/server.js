import fs from 'fs';
import path from 'path';
import {
  FRONTEND_DIR,
  FRONTEND_DIST_DIR,
  IS_PROD,
  PORT,
  STANDALONE_BACKEND,
} from './config.js';
import { getDb, isMongoConfigured } from './db/mongo.js';
import { createApiApp } from './app.js';

async function startServer() {
  const app = createApiApp();

  if (isMongoConfigured()) {
    void getDb().catch((err) => {
      console.warn('MongoDB initial connection warning:', err instanceof Error ? err.message : err);
    });
  } else {
    console.warn('MONGODB_URI is not set. Set MONGODB_URI in .env to enable MongoDB persistence.');
  }

  if (STANDALONE_BACKEND) {
    app.get('/', (_req, res) => {
      res.json({
        ok: true,
        service: 'yatrafolio-backend',
        mode: 'standalone-api',
        frontendDevUrl: 'http://localhost:5173',
        healthUrl: `http://localhost:${PORT}/api/health`,
      });
    });
  } else if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      configFile: path.join(FRONTEND_DIR, 'vite.config.js'),
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(
      express.static(FRONTEND_DIST_DIR, {
        index: false,
        setHeaders(res, filePath) {
          if (
            filePath.endsWith(`${path.sep}sw.js`) ||
            filePath.endsWith(`${path.sep}manifest.webmanifest`) ||
            filePath.endsWith(`${path.sep}assetlinks.json`)
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          }
          if (filePath.endsWith(`${path.sep}assetlinks.json`)) {
            res.setHeader('Access-Control-Allow-Origin', '*');
          }
        },
      })
    );

    app.get('*', (_req, res) => {
      const indexPath = path.join(FRONTEND_DIST_DIR, 'index.html');
      if (!fs.existsSync(indexPath)) {
        return res.status(503).send('Frontend build not found. Run npm run build first.');
      }
      return res.sendFile(indexPath);
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Yatrafolio server listening on http://localhost:${PORT} (${
        STANDALONE_BACKEND ? 'standalone-api' : IS_PROD ? 'production' : 'development'
      })`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start Yatrafolio server:', err);
  process.exit(1);
});

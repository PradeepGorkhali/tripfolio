import express from 'express';
import { adminRouter } from './routes/admin.js';
import { healthRouter } from './routes/health.js';
import { profilesRouter } from './routes/profiles.js';
import { treksRouter } from './routes/treks.js';
import { userControlsRouter } from './routes/userControls.js';
import { weatherRouter } from './routes/weather.js';
import { STANDALONE_BACKEND } from './config.js';

function getAllowedOrigins() {
  const configuredOrigins = (process.env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return new Set(
    configuredOrigins.map((value) => {
      let parsed;
      try {
        parsed = new URL(value);
      } catch {
        throw new Error(`Invalid CORS_ALLOWED_ORIGINS entry: ${value}`);
      }

      if (parsed.origin !== value.replace(/\/+$/, '')) {
        throw new Error(`CORS_ALLOWED_ORIGINS must contain origins only: ${value}`);
      }
      return parsed.origin;
    })
  );
}

export function createApiApp() {
  const app = express();
  const allowedOrigins = getAllowedOrigins();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    return next();
  });

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    const isLocalStandaloneOrigin =
      STANDALONE_BACKEND &&
      typeof origin === 'string' &&
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);

    if (typeof origin === 'string' && (allowedOrigins.has(origin) || isLocalStandaloneOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
      res.setHeader('Access-Control-Max-Age', '600');
    } else if (req.method === 'OPTIONS' && origin) {
      return res.status(403).json({ error: 'Origin is not allowed.' });
    }

    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  app.use(express.json({ limit: '2mb' }));
  app.use('/api', healthRouter);
  app.use('/api', weatherRouter);
  app.use('/api', profilesRouter);
  app.use('/api', treksRouter);
  app.use('/api', userControlsRouter);
  app.use('/api', adminRouter);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use((err, req, res, next) => {
    if (err instanceof SyntaxError && 'body' in err && req.path.startsWith('/api')) {
      return res.status(400).json({ error: 'Invalid JSON request body.' });
    }
    return next(err);
  });

  return app;
}

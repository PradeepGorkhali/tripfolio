import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const moduleUrl = import.meta.url;
const __dirname =
  typeof moduleUrl === 'string' ? path.dirname(fileURLToPath(moduleUrl)) : process.cwd();

export const ROOT_DIR = path.resolve(__dirname, '..');
export const BACKEND_DIR = __dirname;
export const FRONTEND_DIR = path.resolve(ROOT_DIR, 'frontend');
export const FRONTEND_DIST_DIR = path.resolve(FRONTEND_DIR, 'dist');
export const FRONTEND_PUBLIC_DIR = path.resolve(FRONTEND_DIR, 'public');

dotenv.config({ path: path.join(BACKEND_DIR, '.env'), quiet: true });
dotenv.config({ path: path.join(ROOT_DIR, '.env'), quiet: true });

export const STANDALONE_BACKEND =
  process.env.NETLIFY !== 'true' &&
  (process.env.BACKEND_ONLY === 'true' || path.resolve(process.cwd()) === BACKEND_DIR);
export const PORT = Number(process.env.PORT) || (STANDALONE_BACKEND ? 5001 : 3000);
export const IS_PROD = process.env.NODE_ENV === 'production';

function cleanEnvValue(raw) {
  const trimmed = (raw || '').trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export const MONGODB_URI = cleanEnvValue(process.env.MONGODB_URI);
export const MONGODB_DB_NAME = cleanEnvValue(process.env.MONGODB_DB_NAME) || 'tripfolio';
export const FIREBASE_PROJECT_ID = cleanEnvValue(process.env.FIREBASE_PROJECT_ID);
export const FIRESTORE_DATABASE_ID = cleanEnvValue(process.env.FIRESTORE_DATABASE_ID);
export const SUPER_ADMIN_EMAIL = 'itpradeepadhikari@gmail.com';

export function isSuperAdminEmail(email, emailVerified) {
  return Boolean(
    typeof email === 'string' &&
      email.toLowerCase() === SUPER_ADMIN_EMAIL &&
      emailVerified !== false
  );
}

export function getPublicFirebaseMeta() {
  try {
    const raw = fs.readFileSync(path.join(ROOT_DIR, 'firebase-applet-config.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      projectId:
        FIREBASE_PROJECT_ID ||
        (typeof parsed.projectId === 'string' ? parsed.projectId : null),
      firestoreDatabaseId:
        FIRESTORE_DATABASE_ID ||
        (typeof parsed.firestoreDatabaseId === 'string' ? parsed.firestoreDatabaseId : null),
    };
  } catch {
    return {
      projectId: FIREBASE_PROJECT_ID || null,
      firestoreDatabaseId: FIRESTORE_DATABASE_ID || null,
    };
  }
}

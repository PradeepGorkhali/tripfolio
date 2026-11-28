import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getPublicFirebaseMeta, isSuperAdminEmail } from '../config.js';
import { getCollections } from '../db/mongo.js';

let firebaseAdminAuth = null;

function getFirebaseAdminAuth() {
  if (firebaseAdminAuth) {
    return firebaseAdminAuth;
  }
  const { projectId } = getPublicFirebaseMeta();
  if (!projectId || projectId === 'remixed-project-id') {
    throw new Error('Firebase projectId is not configured in firebase-applet-config.json.');
  }
  const app = getApps().length ? getApp() : initializeApp({ projectId });
  firebaseAdminAuth = getAuth(app);
  return firebaseAdminAuth;
}

function extractBearerToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

async function verifyRequestToken(token) {
  const auth = getFirebaseAdminAuth();
  const decoded = await auth.verifyIdToken(token);
  const email = typeof decoded.email === 'string' ? decoded.email : '';
  const emailVerified = Boolean(decoded.email_verified);
  return {
    uid: decoded.uid,
    email,
    emailVerified,
    name: typeof decoded.name === 'string' ? decoded.name : '',
    picture: typeof decoded.picture === 'string' ? decoded.picture : '',
    isSuperAdmin: isSuperAdminEmail(email, emailVerified),
  };
}

export async function optionalAuth(req, _res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    req.authUser = null;
    return next();
  }
  try {
    req.authUser = await verifyRequestToken(token);
  } catch {
    req.authUser = null;
  }
  return next();
}

export async function requireAuth(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  try {
    req.authUser = await verifyRequestToken(token);
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired authentication session.' });
  }
}

export function requireSuperAdmin(req, res, next) {
  if (!req.authUser?.isSuperAdmin) {
    return res.status(403).json({ error: 'Super Admin access required.' });
  }
  return next();
}

export async function checkUserSuspended(uid) {
  const { userControls } = await getCollections();
  const control = await userControls.findOne({ uid: String(uid) });
  return control?.status === 'suspended' ? control : null;
}

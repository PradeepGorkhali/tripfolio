import { MongoClient, ServerApiVersion } from 'mongodb';
import { MONGODB_DB_NAME, MONGODB_URI } from '../config.js';

let clientPromise = null;
let indexesPromise = null;
let lastMongoError = null;
let lastFailureAt = 0;
let isConnected = false;

const RETRY_COOLDOWN_MS = 4000;

function formatMongoError(err) {
  const raw = err instanceof Error ? err.message : String(err || 'Unable to connect to MongoDB.');
  if (
    raw.includes('SSL alert number 80') ||
    raw.includes('tlsv1 alert internal error')
  ) {
    return 'MongoDB Atlas TLS handshake failed (SSL alert 80). In MongoDB Atlas -> Network Access -> IP Access List, allow 0.0.0.0/0 (for cloud hosting egress IPs) and verify your MONGODB_URI.';
  }
  if (raw.includes('Authentication failed') || raw.includes('bad auth')) {
    return 'MongoDB authentication failed. Verify the username and password in MONGODB_URI (and URL-encode special password characters).';
  }
  if (raw.includes('ENOTFOUND') || raw.includes('querySrv')) {
    return 'MongoDB cluster hostname could not be resolved. Check your MONGODB_URI cluster address.';
  }
  if (raw.includes('Server selection timed out')) {
    return 'Timed out connecting to MongoDB. Check Atlas Network Access (allow 0.0.0.0/0) and cluster status.';
  }
  return raw;
}

export function isMongoConfigured() {
  return Boolean(MONGODB_URI);
}

async function ensureIndexes(db) {
  await Promise.all([
    db.collection('publicProfiles').createIndex({ uid: 1 }, { unique: true }),
    db.collection('publicProfiles').createIndex({ handle: 1 }),
    db.collection('treks').createIndex({ id: 1 }, { unique: true }),
    db.collection('treks').createIndex({ ownerId: 1, updatedAt: -1 }),
    db.collection('treks').createIndex({ isPublic: 1, updatedAt: -1 }),
    db.collection('waypoints').createIndex({ id: 1 }, { unique: true }),
    db.collection('waypoints').createIndex({ trekId: 1, orderIndex: 1 }),
    db.collection('waypoints').createIndex({ ownerId: 1 }),
    db.collection('userControls').createIndex({ uid: 1 }, { unique: true }),
    db.collection('notificationSettings').createIndex({ uid: 1 }, { unique: true }),
  ]);
}

export async function getDb({ forceRetry = false } = {}) {
  if (!MONGODB_URI) {
    const err = new Error('MongoDB is not configured. Set MONGODB_URI in your .env file.');
    err.code = 'MONGODB_NOT_CONFIGURED';
    throw err;
  }

  if (
    !forceRetry &&
    !clientPromise &&
    lastMongoError &&
    Date.now() - lastFailureAt < RETRY_COOLDOWN_MS
  ) {
    const cachedErr = new Error(lastMongoError);
    cachedErr.code = 'MONGODB_UNAVAILABLE';
    throw cachedErr;
  }

  if (!clientPromise) {
    const client = new MongoClient(MONGODB_URI, {
      serverApi: {
        version: ServerApiVersion.v1,
        strict: false,
        deprecationErrors: false,
      },
      family: 4,
      autoSelectFamily: false,
      ecdhCurve: 'X25519:P-256:P-384',
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 5000,
    });
    clientPromise = client
      .connect()
      .then((connectedClient) => {
        isConnected = true;
        lastMongoError = null;
        lastFailureAt = 0;
        return connectedClient;
      })
      .catch((err) => {
        clientPromise = null;
        isConnected = false;
        lastMongoError = formatMongoError(err);
        lastFailureAt = Date.now();
        try {
          void client.close();
        } catch {
          // Ignore close errors after failed connect
        }
        const friendlyErr = new Error(lastMongoError);
        friendlyErr.code = 'MONGODB_UNAVAILABLE';
        throw friendlyErr;
      });
  }

  const client = await clientPromise;
  const db = client.db(MONGODB_DB_NAME);

  if (!indexesPromise) {
    indexesPromise = ensureIndexes(db).catch((err) => {
      indexesPromise = null;
      throw err;
    });
  }
  await indexesPromise;

  return db;
}

export async function getCollections() {
  const db = await getDb();
  return {
    db,
    publicProfiles: db.collection('publicProfiles'),
    treks: db.collection('treks'),
    waypoints: db.collection('waypoints'),
    userControls: db.collection('userControls'),
    notificationSettings: db.collection('notificationSettings'),
  };
}

export async function getMongoStatus() {
  if (!MONGODB_URI) {
    return {
      configured: false,
      connected: false,
      dbName: MONGODB_DB_NAME,
      error: 'MONGODB_URI is not set in server environment.',
    };
  }

  try {
    const db = await getDb({ forceRetry: true });
    await db.command({ ping: 1 });
    isConnected = true;
    lastMongoError = null;
    lastFailureAt = 0;
    return {
      configured: true,
      connected: true,
      dbName: MONGODB_DB_NAME,
      error: null,
    };
  } catch (err) {
    isConnected = false;
    lastMongoError = formatMongoError(err);
    lastFailureAt = Date.now();
    return {
      configured: true,
      connected: false,
      dbName: MONGODB_DB_NAME,
      error: lastMongoError,
    };
  }
}

export async function requireDbMiddleware(_req, res, next) {
  if (!isMongoConfigured()) {
    return res.status(503).json({
      error:
        'MongoDB is not configured. Set MONGODB_URI in your server .env or AI Studio Secrets.',
      code: 'MONGODB_NOT_CONFIGURED',
    });
  }
  try {
    await getDb();
    return next();
  } catch (err) {
    return res.status(503).json({
      error:
        (err instanceof Error ? err.message : null) ||
        lastMongoError ||
        'Unable to connect to MongoDB database.',
      code: 'MONGODB_UNAVAILABLE',
    });
  }
}

export function getCachedMongoFlags() {
  return {
    configured: isMongoConfigured(),
    connected: isConnected,
    dbName: MONGODB_DB_NAME,
  };
}

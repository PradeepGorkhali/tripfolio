import { Router } from 'express';
import { getPublicFirebaseMeta } from '../config.js';
import { getMongoStatus } from '../db/mongo.js';

export const healthRouter = Router();

healthRouter.get('/health', async (_req, res) => {
  const firebase = getPublicFirebaseMeta();
  const mongo = await getMongoStatus();
  res.json({
    ok: true,
    service: 'yatrafolio-backend',
    database: 'mongodb',
    mongoConfigured: mongo.configured,
    mongoConnected: mongo.connected,
    dbName: mongo.dbName,
    mongoError: mongo.error,
    firebaseProjectId: firebase.projectId,
    timestamp: new Date().toISOString(),
  });
});

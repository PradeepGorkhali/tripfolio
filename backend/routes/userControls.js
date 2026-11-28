import { Router } from 'express';
import { getCollections, requireDbMiddleware } from '../db/mongo.js';
import { requireAuth } from '../middleware/auth.js';
import { asBoolean, asFiniteNumber, serializeDoc } from '../utils/validation.js';

export const userControlsRouter = Router();

userControlsRouter.use(requireDbMiddleware);

userControlsRouter.get('/user-controls/me', requireAuth, async (req, res) => {
  try {
    const { userControls } = await getCollections();
    const doc = await userControls.findOne({ uid: req.authUser.uid });
    return res.json({ item: doc ? serializeDoc(doc) : null });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to fetch account standing.' });
  }
});

userControlsRouter.get('/notification-settings/me', requireAuth, async (req, res) => {
  try {
    const { notificationSettings } = await getCollections();
    const doc = await notificationSettings.findOne({ uid: req.authUser.uid });
    return res.json({ item: doc ? serializeDoc(doc) : null });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load notification settings.' });
  }
});

userControlsRouter.put('/notification-settings/me', requireAuth, async (req, res) => {
  try {
    const { notificationSettings } = await getCollections();
    const uid = req.authUser.uid;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const enabled = asBoolean(body.enabled, true);
    const rawRadius = asFiniteNumber(body.radiusKm, 100);
    const radiusKm = Math.min(500, Math.max(5, Math.round(rawRadius)));
    const markRead = asBoolean(body.markRead, false);
    const now = new Date();

    const existing = await notificationSettings.findOne({ uid });
    if (existing) {
      const updates = {
        enabled,
        radiusKm,
        updatedAt: now,
      };
      if (markRead) {
        updates.lastReadAt = now;
      }
      await notificationSettings.updateOne({ uid }, { $set: updates });
    } else {
      await notificationSettings.insertOne({
        uid,
        enabled,
        radiusKm,
        lastReadAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }

    const updated = await notificationSettings.findOne({ uid });
    return res.json({ item: serializeDoc(updated) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save notification settings.' });
  }
});

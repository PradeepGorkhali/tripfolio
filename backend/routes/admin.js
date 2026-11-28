import { Router } from 'express';
import { getCollections, requireDbMiddleware } from '../db/mongo.js';
import { requireAuth, requireSuperAdmin } from '../middleware/auth.js';
import { asCleanString, asValidId, serializeDoc } from '../utils/validation.js';

export const adminRouter = Router();

adminRouter.use(requireDbMiddleware);
adminRouter.use(requireAuth, requireSuperAdmin);

adminRouter.get('/admin/treks', async (_req, res) => {
  try {
    const { treks } = await getCollections();
    const docs = await treks.find({}).sort({ updatedAt: -1 }).toArray();
    return res.json({ items: docs.map(serializeDoc) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load all treks.' });
  }
});

adminRouter.get('/admin/user-controls', async (_req, res) => {
  try {
    const { userControls } = await getCollections();
    const docs = await userControls.find({}).toArray();
    return res.json({ items: docs.map(serializeDoc) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load user controls.' });
  }
});

adminRouter.put('/admin/user-controls/:targetUid', async (req, res) => {
  const targetUid = asValidId(req.params.targetUid);
  if (!targetUid) {
    return res.status(400).json({ error: 'Invalid target user ID.' });
  }

  try {
    const { userControls } = await getCollections();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const status = body.status === 'suspended' ? 'suspended' : 'active';
    const role = body.role === 'moderator' ? 'moderator' : 'user';
    const moderationNote = asCleanString(body.moderationNote, 300, '');
    const now = new Date();

    const existing = await userControls.findOne({ uid: targetUid });
    if (existing) {
      await userControls.updateOne(
        { uid: targetUid },
        {
          $set: {
            status,
            role,
            moderationNote,
            updatedBy: req.authUser.uid,
            updatedAt: now,
          },
        }
      );
    } else {
      await userControls.insertOne({
        uid: targetUid,
        status,
        role,
        moderationNote,
        updatedBy: req.authUser.uid,
        createdAt: now,
        updatedAt: now,
      });
    }

    const updated = await userControls.findOne({ uid: targetUid });
    return res.json({ item: serializeDoc(updated) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update moderation control.' });
  }
});

adminRouter.get('/admin/treks/:trekId/waypoints', async (req, res) => {
  const trekId = asValidId(req.params.trekId);
  if (!trekId) {
    return res.status(400).json({ error: 'Invalid trek ID.' });
  }

  try {
    const { waypoints } = await getCollections();
    const docs = await waypoints.find({ trekId }).sort({ orderIndex: 1 }).toArray();
    return res.json({ items: docs.map(serializeDoc) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to fetch trek waypoints.' });
  }
});

adminRouter.delete('/admin/users/:targetUid', async (req, res) => {
  const targetUid = asValidId(req.params.targetUid);
  if (!targetUid) {
    return res.status(400).json({ error: 'Invalid target user ID.' });
  }
  if (targetUid === req.authUser.uid) {
    return res.status(400).json({ error: 'Super Admin cannot delete their own admin account here.' });
  }

  try {
    const { publicProfiles, treks, waypoints, notificationSettings, userControls } =
      await getCollections();
    await Promise.all([
      waypoints.deleteMany({ ownerId: targetUid }),
      treks.deleteMany({ ownerId: targetUid }),
      publicProfiles.deleteOne({ uid: targetUid }),
      notificationSettings.deleteOne({ uid: targetUid }),
      userControls.deleteOne({ uid: targetUid }),
    ]);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to remove user and data.' });
  }
});

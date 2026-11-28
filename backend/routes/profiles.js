import { Router } from 'express';
import { getCollections, requireDbMiddleware } from '../db/mongo.js';
import { requireAuth } from '../middleware/auth.js';
import {
  asCleanString,
  asSafeImageUrl,
  asValidId,
  BLUEPRINT_LIMITS,
  serializeDoc,
  slugifyHandle,
} from '../utils/validation.js';

export const profilesRouter = Router();

profilesRouter.use(requireDbMiddleware);

profilesRouter.get('/public-profiles', async (_req, res) => {
  try {
    const { publicProfiles } = await getCollections();
    const docs = await publicProfiles.find({}).sort({ completedTreksCount: -1, updatedAt: -1 }).toArray();
    return res.json({ items: docs.map(serializeDoc) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list profiles.' });
  }
});

profilesRouter.get('/public-profiles/by-handle/:handle', async (req, res) => {
  const rawHandle = typeof req.params.handle === 'string' ? req.params.handle.trim().toLowerCase() : '';
  if (!rawHandle || rawHandle.length > BLUEPRINT_LIMITS.HANDLE_MAX || !BLUEPRINT_LIMITS.HANDLE_REGEX.test(rawHandle)) {
    return res.status(400).json({ error: 'Invalid explorer handle.' });
  }

  try {
    const { publicProfiles } = await getCollections();
    const doc = await publicProfiles.findOne({ handle: rawHandle });
    if (!doc) {
      return res.status(404).json({ error: 'Explorer profile not found.' });
    }
    return res.json({ item: serializeDoc(doc) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load profile.' });
  }
});

profilesRouter.get('/public-profiles/:uid', async (req, res) => {
  const uid = asValidId(req.params.uid);
  if (!uid) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }

  try {
    const { publicProfiles } = await getCollections();
    const doc = await publicProfiles.findOne({ uid });
    if (!doc) {
      return res.status(404).json({ error: 'Explorer profile not found.' });
    }
    return res.json({ item: serializeDoc(doc) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load profile.' });
  }
});

profilesRouter.post('/profiles/ensure', requireAuth, async (req, res) => {
  try {
    const { publicProfiles } = await getCollections();
    const uid = req.authUser.uid;
    const existing = await publicProfiles.findOne({ uid });
    if (existing) {
      return res.json({ item: serializeDoc(existing) });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const emailPrefix = req.authUser.email ? req.authUser.email.split('@')[0] : '';
    const displayName =
      asCleanString(body.displayName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX) ||
      asCleanString(req.authUser.name, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX) ||
      asCleanString(emailPrefix, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX) ||
      'Explorer';

    const baseHandle = slugifyHandle(
      body.displayName || req.authUser.name || emailPrefix || 'explorer',
      uid.slice(0, 5).toLowerCase()
    );
    let handle = baseHandle;
    const handleTaken = await publicProfiles.findOne({ handle });
    if (handleTaken) {
      handle = slugifyHandle(`${baseHandle}-${uid.slice(0, 4).toLowerCase()}`, uid.slice(0, 5).toLowerCase());
    }

    const rawAvatar = typeof body.avatarUrl === 'string' ? body.avatarUrl : req.authUser.picture || '';
    const avatarUrl = asSafeImageUrl(rawAvatar, BLUEPRINT_LIMITS.PHOTO_MAX_CHARS);
    const now = new Date();

    const newProfile = {
      uid,
      displayName,
      handle,
      bio: 'Documenting trails, mountain passes, viewpoints, and travel routes.',
      homeBase: '',
      avatarUrl,
      completedTreksCount: 0,
      totalDistanceKm: 0,
      createdAt: now,
      updatedAt: now,
    };

    try {
      await publicProfiles.insertOne(newProfile);
      return res.status(201).json({ item: serializeDoc(newProfile) });
    } catch (insertErr) {
      if (insertErr && typeof insertErr === 'object' && insertErr.code === 11000) {
        const concurrent = await publicProfiles.findOne({ uid });
        if (concurrent) {
          return res.json({ item: serializeDoc(concurrent) });
        }
      }
      throw insertErr;
    }
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Profile setup failed.' });
  }
});

profilesRouter.put('/public-profiles/:uid', requireAuth, async (req, res) => {
  const uid = asValidId(req.params.uid);
  if (!uid) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }
  if (req.authUser.uid !== uid && !req.authUser.isSuperAdmin) {
    return res.status(403).json({ error: 'Not authorized to modify this profile.' });
  }

  try {
    const { publicProfiles, treks } = await getCollections();
    const existing = await publicProfiles.findOne({ uid });
    if (!existing) {
      return res.status(404).json({ error: 'Profile not found.' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const cleanHandle = slugifyHandle(
      typeof body.handle === 'string' ? body.handle : existing.handle,
      uid.slice(0, 4).toLowerCase()
    );
    const conflict = await publicProfiles.findOne({ handle: cleanHandle, uid: { $ne: uid } });
    if (conflict) {
      return res.status(409).json({ error: `Handle @${cleanHandle} is already taken by another explorer.` });
    }

    const cleanDisplayName =
      asCleanString(body.displayName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX) || existing.displayName || 'Explorer';
    const cleanBio =
      typeof body.bio === 'string' ? asCleanString(body.bio, BLUEPRINT_LIMITS.BIO_MAX) : existing.bio || '';
    const cleanHomeBase =
      typeof body.homeBase === 'string'
        ? asCleanString(body.homeBase, BLUEPRINT_LIMITS.HOME_BASE_MAX)
        : existing.homeBase || '';
    const cleanAvatar =
      typeof body.avatarUrl === 'string'
        ? asSafeImageUrl(body.avatarUrl, BLUEPRINT_LIMITS.PHOTO_MAX_CHARS)
        : existing.avatarUrl || '';
    const now = new Date();

    await publicProfiles.updateOne(
      { uid },
      {
        $set: {
          displayName: cleanDisplayName,
          handle: cleanHandle,
          bio: cleanBio,
          homeBase: cleanHomeBase,
          avatarUrl: cleanAvatar,
          updatedAt: now,
        },
      }
    );

    await treks.updateMany(
      { ownerId: uid },
      {
        $set: {
          ownerName: cleanDisplayName,
          ownerHandle: cleanHandle,
        },
      }
    );

    const updated = await publicProfiles.findOne({ uid });
    return res.json({ item: serializeDoc(updated) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to update profile.' });
  }
});

profilesRouter.delete('/users/:uid', requireAuth, async (req, res) => {
  const uid = asValidId(req.params.uid);
  if (!uid) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }
  if (req.authUser.uid !== uid && !req.authUser.isSuperAdmin) {
    return res.status(403).json({ error: 'Not authorized to delete this user data.' });
  }

  try {
    const { publicProfiles, treks, waypoints, notificationSettings } = await getCollections();
    await Promise.all([
      waypoints.deleteMany({ ownerId: uid }),
      treks.deleteMany({ ownerId: uid }),
      publicProfiles.deleteOne({ uid }),
      notificationSettings.deleteOne({ uid }),
    ]);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to delete account data.' });
  }
});

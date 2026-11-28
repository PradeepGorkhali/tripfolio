import { Router } from 'express';
import { getCollections, requireDbMiddleware } from '../db/mongo.js';
import { checkUserSuspended, optionalAuth, requireAuth } from '../middleware/auth.js';
import {
  asBoolean,
  asCategory,
  asCleanString,
  asCoord,
  asDifficulty,
  asElevation,
  asPhotosArray,
  asSafeImageUrl,
  asValidId,
  BLUEPRINT_LIMITS,
  calculatePathDistanceKm,
  generateSafeId,
  recalculateOwnerStatsInDb,
  serializeDoc,
} from '../utils/validation.js';

export const treksRouter = Router();

treksRouter.use(requireDbMiddleware);

async function authorizeTrekMutation(req, res, trek) {
  if (!trek) {
    res.status(404).json({ error: 'Trip not found.' });
    return false;
  }
  const isOwner = trek.ownerId === req.authUser.uid;
  if (!isOwner && !req.authUser.isSuperAdmin) {
    res.status(403).json({ error: 'Not authorized to modify this trip.' });
    return false;
  }
  if (!req.authUser.isSuperAdmin) {
    const suspended = await checkUserSuspended(req.authUser.uid);
    if (suspended) {
      res.status(403).json({
        error: suspended.moderationNote
          ? `Account suspended: ${suspended.moderationNote}`
          : 'Your account is currently suspended from modifying trips.',
      });
      return false;
    }
  }
  return true;
}

treksRouter.get('/treks/public', async (_req, res) => {
  try {
    const { treks } = await getCollections();
    const docs = await treks.find({ isPublic: true }).sort({ updatedAt: -1 }).toArray();
    return res.json({ items: docs.map(serializeDoc) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list public trips.' });
  }
});

treksRouter.get('/treks/mine', requireAuth, async (req, res) => {
  try {
    const { treks } = await getCollections();
    const docs = await treks.find({ ownerId: req.authUser.uid }).sort({ updatedAt: -1 }).toArray();
    return res.json({ items: docs.map(serializeDoc) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load your trips.' });
  }
});

treksRouter.get('/treks/:trekId', optionalAuth, async (req, res) => {
  const trekId = asValidId(req.params.trekId);
  if (!trekId) {
    return res.status(400).json({ error: 'Invalid trip ID.' });
  }

  try {
    const { treks } = await getCollections();
    const trek = await treks.findOne({ id: trekId });
    if (!trek) {
      return res.status(404).json({ error: 'Trip not found.' });
    }
    const canView =
      trek.isPublic === true ||
      (req.authUser && (trek.ownerId === req.authUser.uid || req.authUser.isSuperAdmin));
    if (!canView) {
      return res.status(403).json({ error: 'This trip is private.' });
    }
    return res.json({ item: serializeDoc(trek) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load trip.' });
  }
});

treksRouter.post('/treks', requireAuth, async (req, res) => {
  try {
    if (!req.authUser.isSuperAdmin) {
      const suspended = await checkUserSuspended(req.authUser.uid);
      if (suspended) {
        return res.status(403).json({
          error: suspended.moderationNote
            ? `Account suspended: ${suspended.moderationNote}`
            : 'Your account is currently suspended from creating trips.',
        });
      }
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const title = asCleanString(body.title, BLUEPRINT_LIMITS.TREK_TITLE_MAX);
    const region = asCleanString(body.region, BLUEPRINT_LIMITS.REGION_MAX);
    const startLocationName = asCleanString(body.startLocationName, BLUEPRINT_LIMITS.LOCATION_NAME_MAX);
    const startLat = asCoord(body.startLat, -90, 90);
    const startLng = asCoord(body.startLng, -180, 180);

    if (!title || !region || !startLocationName || startLat === null || startLng === null) {
      return res.status(400).json({
        error: 'Title, region, starting location name, and valid coordinates are required.',
      });
    }

    const { publicProfiles, treks, waypoints } = await getCollections();
    const ownerProfile = await publicProfiles.findOne({ uid: req.authUser.uid });

    const ownerName = asCleanString(
      ownerProfile?.displayName || req.authUser.name || 'Explorer',
      BLUEPRINT_LIMITS.DISPLAY_NAME_MAX,
      'Explorer'
    );
    const ownerHandle =
      typeof ownerProfile?.handle === 'string' && ownerProfile.handle
        ? ownerProfile.handle
        : `explorer-${req.authUser.uid.slice(0, 5).toLowerCase()}`;

    const trekId = generateSafeId('trek');
    const wpId = generateSafeId('wp');
    const isPublic = asBoolean(body.isPublic, true);
    const difficulty = asDifficulty(body.difficulty, 'Moderate');
    const sanitizedPhotos = asPhotosArray(body.photos);
    const coverPhotoDataUrl = sanitizedPhotos[0] || '';
    const elevVal = asElevation(body.elevationM, null);
    const initialElev = elevVal !== null ? elevVal : 0;
    const note = asCleanString(body.note, BLUEPRINT_LIMITS.NOTE_MAX, '');
    const now = new Date();

    const trekDoc = {
      id: trekId,
      ownerId: req.authUser.uid,
      ownerName,
      ownerHandle,
      title,
      region,
      summary: '',
      difficulty,
      status: 'active',
      isPublic,
      startLocationName,
      startLat,
      startLng,
      endLocationName: startLocationName,
      endLat: startLat,
      endLng: startLng,
      distanceKm: 0,
      maxElevationM: initialElev,
      waypointCount: 1,
      photoCount: sanitizedPhotos.length,
      coverPhotoDataUrl,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    };

    const wpDoc = {
      id: wpId,
      trekId,
      ownerId: req.authUser.uid,
      trekIsPublic: isPublic,
      orderIndex: 0,
      name: asCleanString(startLocationName, BLUEPRINT_LIMITS.WAYPOINT_NAME_MAX),
      category: 'trailhead',
      lat: startLat,
      lng: startLng,
      elevationM: elevVal !== null ? Math.round(elevVal) : null,
      note,
      photos: sanitizedPhotos,
      reachedAt: now,
    };

    await treks.insertOne(trekDoc);
    await waypoints.insertOne(wpDoc);

    return res.status(201).json({
      id: trekId,
      item: serializeDoc(trekDoc),
      waypoint: serializeDoc(wpDoc),
    });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to start trip.' });
  }
});

treksRouter.patch('/treks/:trekId', requireAuth, async (req, res) => {
  const trekId = asValidId(req.params.trekId);
  if (!trekId) {
    return res.status(400).json({ error: 'Invalid trip ID.' });
  }

  try {
    const { treks, waypoints } = await getCollections();
    const trek = await treks.findOne({ id: trekId });
    if (!(await authorizeTrekMutation(req, res, trek))) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const cleanTitle = asCleanString(body.title, BLUEPRINT_LIMITS.TREK_TITLE_MAX) || trek.title;
    const cleanRegion = asCleanString(body.region, BLUEPRINT_LIMITS.REGION_MAX) || trek.region;
    const cleanSummary =
      typeof body.summary === 'string'
        ? asCleanString(body.summary, BLUEPRINT_LIMITS.SUMMARY_MAX)
        : trek.summary;
    const nextIsPublic = asBoolean(body.isPublic, trek.isPublic);
    const nextDifficulty = asDifficulty(body.difficulty, trek.difficulty);
    const cleanCover =
      typeof body.coverPhotoDataUrl === 'string'
        ? asSafeImageUrl(body.coverPhotoDataUrl, BLUEPRINT_LIMITS.PHOTO_MAX_CHARS)
        : trek.coverPhotoDataUrl;
    const now = new Date();

    await treks.updateOne(
      { id: trekId },
      {
        $set: {
          title: cleanTitle,
          region: cleanRegion,
          difficulty: nextDifficulty,
          summary: cleanSummary,
          isPublic: nextIsPublic,
          coverPhotoDataUrl: cleanCover,
          updatedAt: now,
        },
      }
    );

    if (nextIsPublic !== trek.isPublic) {
      await waypoints.updateMany({ trekId }, { $set: { trekIsPublic: nextIsPublic } });
    }

    const updated = await treks.findOne({ id: trekId });
    return res.json({ item: serializeDoc(updated) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update trip.' });
  }
});

treksRouter.patch('/treks/:trekId/difficulty', requireAuth, async (req, res) => {
  const trekId = asValidId(req.params.trekId);
  if (!trekId) {
    return res.status(400).json({ error: 'Invalid trip ID.' });
  }

  try {
    const { treks } = await getCollections();
    const trek = await treks.findOne({ id: trekId });
    if (!(await authorizeTrekMutation(req, res, trek))) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const difficulty = asDifficulty(body.difficulty, null);
    if (!difficulty) {
      return res.status(400).json({ error: 'Valid difficulty level is required.' });
    }

    await treks.updateOne(
      { id: trekId },
      { $set: { difficulty, updatedAt: new Date() } }
    );
    const updated = await treks.findOne({ id: trekId });
    return res.json({ item: serializeDoc(updated) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update difficulty.' });
  }
});

treksRouter.post('/treks/:trekId/finish', requireAuth, async (req, res) => {
  const trekId = asValidId(req.params.trekId);
  if (!trekId) {
    return res.status(400).json({ error: 'Invalid trip ID.' });
  }

  try {
    const collections = await getCollections();
    const { treks, waypoints } = collections;
    const trek = await treks.findOne({ id: trekId });
    if (!(await authorizeTrekMutation(req, res, trek))) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const cleanSummary =
      typeof body.summary === 'string'
        ? asCleanString(body.summary, BLUEPRINT_LIMITS.SUMMARY_MAX)
        : trek.summary;
    const nextIsPublic = asBoolean(body.isPublic, trek.isPublic);
    const cover =
      typeof body.coverPhotoDataUrl === 'string'
        ? asSafeImageUrl(body.coverPhotoDataUrl, BLUEPRINT_LIMITS.PHOTO_MAX_CHARS)
        : trek.coverPhotoDataUrl;
    const now = new Date();

    await treks.updateOne(
      { id: trekId },
      {
        $set: {
          status: 'completed',
          summary: cleanSummary,
          isPublic: nextIsPublic,
          coverPhotoDataUrl: cover,
          completedAt: trek.completedAt || now,
          updatedAt: now,
        },
      }
    );

    if (nextIsPublic !== trek.isPublic) {
      await waypoints.updateMany({ trekId }, { $set: { trekIsPublic: nextIsPublic } });
    }

    await recalculateOwnerStatsInDb(collections, trek.ownerId);
    const updated = await treks.findOne({ id: trekId });
    return res.json({ item: serializeDoc(updated) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to finish trip.' });
  }
});

treksRouter.patch('/treks/:trekId/visibility', requireAuth, async (req, res) => {
  const trekId = asValidId(req.params.trekId);
  if (!trekId) {
    return res.status(400).json({ error: 'Invalid trip ID.' });
  }

  try {
    const { treks, waypoints } = await getCollections();
    const trek = await treks.findOne({ id: trekId });
    if (!(await authorizeTrekMutation(req, res, trek))) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (typeof body.isPublic !== 'boolean') {
      return res.status(400).json({ error: 'isPublic boolean is required.' });
    }

    await treks.updateOne(
      { id: trekId },
      { $set: { isPublic: body.isPublic, updatedAt: new Date() } }
    );
    await waypoints.updateMany({ trekId }, { $set: { trekIsPublic: body.isPublic } });

    const updated = await treks.findOne({ id: trekId });
    return res.json({ item: serializeDoc(updated) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update visibility.' });
  }
});

treksRouter.delete('/treks/:trekId', requireAuth, async (req, res) => {
  const trekId = asValidId(req.params.trekId);
  if (!trekId) {
    return res.status(400).json({ error: 'Invalid trip ID.' });
  }

  try {
    const collections = await getCollections();
    const { treks, waypoints } = collections;
    const trek = await treks.findOne({ id: trekId });
    if (!(await authorizeTrekMutation(req, res, trek))) return;

    await waypoints.deleteMany({ trekId });
    await treks.deleteOne({ id: trekId });
    await recalculateOwnerStatsInDb(collections, trek.ownerId);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete trip.' });
  }
});

treksRouter.get('/treks/:trekId/waypoints', optionalAuth, async (req, res) => {
  const trekId = asValidId(req.params.trekId);
  if (!trekId) {
    return res.status(400).json({ error: 'Invalid trip ID.' });
  }

  try {
    const { treks, waypoints } = await getCollections();
    const trek = await treks.findOne({ id: trekId });
    if (!trek) {
      return res.status(404).json({ error: 'Trip not found.' });
    }
    const canView =
      trek.isPublic === true ||
      (req.authUser && (trek.ownerId === req.authUser.uid || req.authUser.isSuperAdmin));
    if (!canView) {
      return res.status(403).json({ error: 'Not authorized to view stops for this private trip.' });
    }

    const docs = await waypoints.find({ trekId }).sort({ orderIndex: 1 }).toArray();
    return res.json({ items: docs.map(serializeDoc) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load stops.' });
  }
});

treksRouter.post('/treks/:trekId/waypoints', requireAuth, async (req, res) => {
  const trekId = asValidId(req.params.trekId);
  if (!trekId) {
    return res.status(400).json({ error: 'Invalid trip ID.' });
  }

  try {
    const collections = await getCollections();
    const { treks, waypoints } = collections;
    const trek = await treks.findOne({ id: trekId });
    if (!(await authorizeTrekMutation(req, res, trek))) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const name = asCleanString(body.name, BLUEPRINT_LIMITS.WAYPOINT_NAME_MAX);
    const lat = asCoord(body.lat, -90, 90);
    const lng = asCoord(body.lng, -180, 180);
    if (!name || lat === null || lng === null) {
      return res.status(400).json({ error: 'Stop name and valid coordinates are required.' });
    }

    const existingWaypoints = await waypoints.find({ trekId }).sort({ orderIndex: 1 }).toArray();
    const nextOrderIndex =
      existingWaypoints.length > 0
        ? Math.max(...existingWaypoints.map((w) => Number(w.orderIndex) || 0)) + 1
        : 0;

    const elevationM = asElevation(body.elevationM, null);
    const sanitizedPhotos = asPhotosArray(body.photos);
    const wpId = generateSafeId('wp');
    const now = new Date();

    const wpDoc = {
      id: wpId,
      trekId,
      ownerId: trek.ownerId,
      trekIsPublic: trek.isPublic,
      orderIndex: nextOrderIndex,
      name,
      category: asCategory(body.category, 'viewpoint'),
      lat,
      lng,
      elevationM,
      note: asCleanString(body.note, BLUEPRINT_LIMITS.NOTE_MAX, ''),
      photos: sanitizedPhotos,
      reachedAt: now,
    };

    const allWaypoints = [...existingWaypoints, wpDoc];
    const distanceKm = calculatePathDistanceKm(allWaypoints.map((w) => ({ lat: w.lat, lng: w.lng })));
    const maxElevationM = allWaypoints.reduce(
      (max, w) => (w.elevationM !== null && Number.isFinite(w.elevationM) ? Math.max(max, w.elevationM) : max),
      0
    );
    const photoCount = allWaypoints.reduce((acc, w) => acc + (w.photos?.length || 0), 0);
    const coverPhotoDataUrl = trek.coverPhotoDataUrl || sanitizedPhotos[0] || '';

    await waypoints.insertOne(wpDoc);
    await treks.updateOne(
      { id: trekId },
      {
        $set: {
          endLocationName: asCleanString(name, BLUEPRINT_LIMITS.LOCATION_NAME_MAX),
          endLat: lat,
          endLng: lng,
          distanceKm,
          maxElevationM,
          waypointCount: allWaypoints.length,
          photoCount,
          coverPhotoDataUrl,
          updatedAt: now,
        },
      }
    );

    if (trek.status === 'completed') {
      await recalculateOwnerStatsInDb(collections, trek.ownerId);
    }

    return res.status(201).json({ item: serializeDoc(wpDoc) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to log stop.' });
  }
});

treksRouter.patch('/treks/:trekId/waypoints/:waypointId', requireAuth, async (req, res) => {
  const trekId = asValidId(req.params.trekId);
  const waypointId = asValidId(req.params.waypointId);
  if (!trekId || !waypointId) {
    return res.status(400).json({ error: 'Invalid trip or stop ID.' });
  }

  try {
    const collections = await getCollections();
    const { treks, waypoints } = collections;
    const trek = await treks.findOne({ id: trekId });
    if (!(await authorizeTrekMutation(req, res, trek))) return;

    const targetWp = await waypoints.findOne({ id: waypointId, trekId });
    if (!targetWp) {
      return res.status(404).json({ error: 'Stop not found.' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const cleanName = asCleanString(body.name, BLUEPRINT_LIMITS.WAYPOINT_NAME_MAX) || targetWp.name || 'Waypoint';
    const cleanNote =
      typeof body.note === 'string' ? asCleanString(body.note, BLUEPRINT_LIMITS.NOTE_MAX) : targetWp.note;
    const lat = asCoord(body.lat, -90, 90) ?? targetWp.lat;
    const lng = asCoord(body.lng, -180, 180) ?? targetWp.lng;
    const cleanElev =
      body.elevationM === null ? null : asElevation(body.elevationM, targetWp.elevationM);
    const category = asCategory(body.category, targetWp.category);
    const sanitizedPhotos = Array.isArray(body.photos) ? asPhotosArray(body.photos) : targetWp.photos;

    await waypoints.updateOne(
      { id: waypointId, trekId },
      {
        $set: {
          name: cleanName,
          category,
          lat,
          lng,
          elevationM: cleanElev,
          note: cleanNote,
          photos: sanitizedPhotos,
        },
      }
    );

    const updatedList = await waypoints.find({ trekId }).sort({ orderIndex: 1 }).toArray();
    const first = updatedList[0];
    const last = updatedList[updatedList.length - 1];
    const startLocationName = asCleanString(
      first ? first.name : trek.startLocationName,
      BLUEPRINT_LIMITS.LOCATION_NAME_MAX
    );
    const startLat = first ? first.lat : trek.startLat;
    const startLng = first ? first.lng : trek.startLng;
    const endLocationName = asCleanString(
      last ? last.name : startLocationName,
      BLUEPRINT_LIMITS.LOCATION_NAME_MAX
    );
    const endLat = last ? last.lat : startLat;
    const endLng = last ? last.lng : startLng;

    const distanceKm = calculatePathDistanceKm(updatedList.map((w) => ({ lat: w.lat, lng: w.lng })));
    const photoCount = updatedList.reduce((acc, w) => acc + (w.photos?.length || 0), 0);
    const maxElevationM = updatedList.reduce(
      (max, w) => (w.elevationM !== null && Number.isFinite(w.elevationM) ? Math.max(max, w.elevationM) : max),
      0
    );

    const prevWpHadCover =
      Boolean(trek.coverPhotoDataUrl) && (targetWp.photos || []).includes(trek.coverPhotoDataUrl);
    const newWpHasCover =
      Boolean(trek.coverPhotoDataUrl) && sanitizedPhotos.includes(trek.coverPhotoDataUrl);
    const firstAvailablePhoto = updatedList.find((w) => w.photos && w.photos.length > 0)?.photos[0] || '';
    let coverPhotoDataUrl = trek.coverPhotoDataUrl || '';
    if (!coverPhotoDataUrl || (prevWpHadCover && !newWpHasCover)) {
      coverPhotoDataUrl = firstAvailablePhoto;
    }

    await treks.updateOne(
      { id: trekId },
      {
        $set: {
          startLocationName,
          startLat,
          startLng,
          endLocationName,
          endLat,
          endLng,
          distanceKm,
          maxElevationM,
          photoCount,
          coverPhotoDataUrl: coverPhotoDataUrl.slice(0, BLUEPRINT_LIMITS.PHOTO_MAX_CHARS),
          updatedAt: new Date(),
        },
      }
    );

    if (trek.status === 'completed') {
      await recalculateOwnerStatsInDb(collections, trek.ownerId);
    }

    const updatedWp = await waypoints.findOne({ id: waypointId, trekId });
    return res.json({ item: serializeDoc(updatedWp) });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update stop.' });
  }
});

treksRouter.delete('/treks/:trekId/waypoints/:waypointId', requireAuth, async (req, res) => {
  const trekId = asValidId(req.params.trekId);
  const waypointId = asValidId(req.params.waypointId);
  if (!trekId || !waypointId) {
    return res.status(400).json({ error: 'Invalid trip or stop ID.' });
  }

  try {
    const collections = await getCollections();
    const { treks, waypoints } = collections;
    const trek = await treks.findOne({ id: trekId });
    if (!(await authorizeTrekMutation(req, res, trek))) return;

    const deletedWp = await waypoints.findOne({ id: waypointId, trekId });
    if (!deletedWp) {
      return res.status(404).json({ error: 'Stop not found.' });
    }
    const totalStops = await waypoints.countDocuments({ trekId });
    if (totalStops <= 1) {
      return res.status(400).json({ error: 'Cannot delete the only remaining stop of a trip.' });
    }

    await waypoints.deleteOne({ id: waypointId, trekId });
    const remaining = await waypoints.find({ trekId }).sort({ orderIndex: 1 }).toArray();
    const first = remaining[0];
    const last = remaining[remaining.length - 1];
    const distanceKm = calculatePathDistanceKm(remaining.map((w) => ({ lat: w.lat, lng: w.lng })));
    const maxElevationM = remaining.reduce(
      (max, w) => (w.elevationM !== null && Number.isFinite(w.elevationM) ? Math.max(max, w.elevationM) : max),
      0
    );
    const photoCount = remaining.reduce((acc, w) => acc + (w.photos?.length || 0), 0);
    const deletedHadCover =
      Boolean(trek.coverPhotoDataUrl) && (deletedWp.photos || []).includes(trek.coverPhotoDataUrl);
    const fallbackCover = remaining.find((w) => w.photos?.length > 0)?.photos[0] || '';
    const coverPhotoDataUrl = !trek.coverPhotoDataUrl || deletedHadCover ? fallbackCover : trek.coverPhotoDataUrl;

    await treks.updateOne(
      { id: trekId },
      {
        $set: {
          startLocationName: first ? first.name : trek.startLocationName,
          startLat: first ? first.lat : trek.startLat,
          startLng: first ? first.lng : trek.startLng,
          endLocationName: last ? last.name : trek.startLocationName,
          endLat: last ? last.lat : trek.startLat,
          endLng: last ? last.lng : trek.startLng,
          distanceKm,
          maxElevationM,
          waypointCount: remaining.length,
          photoCount,
          coverPhotoDataUrl,
          updatedAt: new Date(),
        },
      }
    );

    if (trek.status === 'completed') {
      await recalculateOwnerStatsInDb(collections, trek.ownerId);
    }

    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete stop.' });
  }
});

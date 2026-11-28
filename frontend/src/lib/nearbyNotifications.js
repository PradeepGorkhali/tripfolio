import { haversineKm } from './geo.js';

export const MAX_NEARBY_PLACES = 3;
export const DEFAULT_NEARBY_RADIUS_KM = 100;
export const NEARBY_RADIUS_OPTIONS = Object.freeze([25, 50, 100, 250]);

export function formatProximityDistance(km) {
  if (!Number.isFinite(km) || km < 0) return 'Nearby';
  if (km < 0.1) return 'Right nearby';
  if (km < 1) return `${Math.round(km * 1000)} m away`;
  if (km < 10) return `${km.toFixed(1)} km away`;
  return `${Math.round(km).toLocaleString()} km away`;
}

export function formatRelativeActivity(ms) {
  if (!ms || !Number.isFinite(ms)) return 'Recently';
  const diffMs = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 2) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function normalizePlaceLabel(name) {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ');
}

function getTimestampMillis(trek) {
  try {
    if (trek.updatedAt && typeof trek.updatedAt.toMillis === 'function') {
      return trek.updatedAt.toMillis();
    }
    if (trek.completedAt && typeof trek.completedAt.toMillis === 'function') {
      return trek.completedAt.toMillis();
    }
    if (trek.startedAt && typeof trek.startedAt.toMillis === 'function') {
      return trek.startedAt.toMillis();
    }
  } catch {
    // Ignore invalid timestamp objects
  }
  return 0;
}

function isValidCoord(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001)
  );
}

/**
 * Computes nearby traveler notifications grouped by distinct place,
 * strictly capped to a maximum of 3 nearest places within radiusKm.
 */
export function computeNearbyPlaceNotifications({
  referenceCoords,
  publicTreks,
  publicProfiles,
  currentUid,
  radiusKm,
  maxPlaces = MAX_NEARBY_PLACES,
}) {
  if (!referenceCoords || !isValidCoord(referenceCoords.lat, referenceCoords.lng)) {
    return [];
  }

  const profileByUid = new Map();
  for (const profile of publicProfiles) {
    profileByUid.set(profile.uid, profile);
  }

  const matches = [];

  for (const trek of publicTreks) {
    if (currentUid && trek.ownerId === currentUid) continue;

    const candidates = [];
    if (isValidCoord(trek.endLat, trek.endLng)) {
      candidates.push({
        name: (trek.endLocationName || trek.startLocationName || trek.region || 'Trail Stop').trim(),
        lat: trek.endLat,
        lng: trek.endLng,
      });
    }
    if (isValidCoord(trek.startLat, trek.startLng)) {
      candidates.push({
        name: (trek.startLocationName || trek.region || 'Trailhead').trim(),
        lat: trek.startLat,
        lng: trek.startLng,
      });
    }

    if (candidates.length === 0) continue;

    let bestCandidate = null;
    for (const c of candidates) {
      const dist = haversineKm(referenceCoords, { lat: c.lat, lng: c.lng });
      if (dist <= radiusKm && (!bestCandidate || dist < bestCandidate.dist)) {
        bestCandidate = { ...c, dist };
      }
    }

    if (!bestCandidate) continue;

    const profile = profileByUid.get(trek.ownerId);
    const updatedAtMs = getTimestampMillis(trek);
    matches.push({
      placeName: bestCandidate.name,
      region: trek.region,
      lat: bestCandidate.lat,
      lng: bestCandidate.lng,
      distanceKm: bestCandidate.dist,
      traveler: {
        uid: trek.ownerId,
        name: profile?.displayName || trek.ownerName,
        handle: profile?.handle || trek.ownerHandle,
        avatarUrl: profile?.avatarUrl || '',
        trekId: trek.id,
        trekTitle: trek.title,
        trekStatus: trek.status,
        difficulty: trek.difficulty,
        placeName: bestCandidate.name,
        distanceKm: bestCandidate.dist,
        updatedAtMs,
      },
    });
  }

  const buckets = [];
  matches.sort((a, b) => a.distanceKm - b.distanceKm);

  for (const match of matches) {
    const normMatchName = normalizePlaceLabel(match.placeName);
    let targetBucket = null;

    for (const bucket of buckets) {
      const separationKm = haversineKm(
        { lat: bucket.lat, lng: bucket.lng },
        { lat: match.lat, lng: match.lng }
      );
      const sameName =
        normMatchName.length > 0 && normMatchName === normalizePlaceLabel(bucket.placeName);
      if (separationKm <= 1.5 || (sameName && separationKm <= 5)) {
        targetBucket = bucket;
        break;
      }
    }

    if (!targetBucket) {
      const keySlug = (normMatchName || 'place').replace(/\s+/g, '-').slice(0, 32);
      const coordSlug = `${match.lat.toFixed(2)}_${match.lng.toFixed(2)}`;
      targetBucket = {
        placeKey: `${keySlug}_${coordSlug}`,
        placeName: match.placeName,
        region: match.region,
        lat: match.lat,
        lng: match.lng,
        distanceKm: match.distanceKm,
        travelersByUid: new Map(),
      };
      buckets.push(targetBucket);
    }

    if (match.distanceKm < targetBucket.distanceKm) {
      targetBucket.distanceKm = match.distanceKm;
    }

    const existingTraveler = targetBucket.travelersByUid.get(match.traveler.uid);
    if (!existingTraveler) {
      targetBucket.travelersByUid.set(match.traveler.uid, match.traveler);
    } else {
      const replaceExisting =
        (match.traveler.trekStatus === 'active' && existingTraveler.trekStatus !== 'active') ||
        (match.traveler.trekStatus === existingTraveler.trekStatus &&
          match.traveler.updatedAtMs > existingTraveler.updatedAtMs);
      if (replaceExisting) {
        targetBucket.travelersByUid.set(match.traveler.uid, match.traveler);
      }
    }
  }

  const results = buckets.map((bucket) => {
    const travelers = Array.from(bucket.travelersByUid.values()).sort((a, b) => {
      if (a.trekStatus !== b.trekStatus) {
        return a.trekStatus === 'active' ? -1 : 1;
      }
      if (b.updatedAtMs !== a.updatedAtMs) {
        return b.updatedAtMs - a.updatedAtMs;
      }
      return a.distanceKm - b.distanceKm;
    });

    const activeCount = travelers.filter((t) => t.trekStatus === 'active').length;
    const latestActivityMs = travelers.reduce((max, t) => Math.max(max, t.updatedAtMs), 0);

    return {
      placeKey: bucket.placeKey,
      placeName: bucket.placeName,
      region: bucket.region,
      lat: bucket.lat,
      lng: bucket.lng,
      distanceKm: bucket.distanceKm,
      activeCount,
      latestActivityMs,
      travelers,
    };
  });

  results.sort((a, b) => {
    if (Math.abs(a.distanceKm - b.distanceKm) > 0.25) {
      return a.distanceKm - b.distanceKm;
    }
    if (b.activeCount !== a.activeCount) {
      return b.activeCount - a.activeCount;
    }
    return b.latestActivityMs - a.latestActivityMs;
  });

  return results.slice(0, Math.max(1, maxPlaces));
}

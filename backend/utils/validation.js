export const BLUEPRINT_LIMITS = Object.freeze({
  DISPLAY_NAME_MAX: 60,
  HANDLE_MIN: 2,
  HANDLE_MAX: 32,
  HANDLE_REGEX: /^[a-z0-9_-]+$/,
  ID_REGEX: /^[a-zA-Z0-9_-]+$/,
  BIO_MAX: 300,
  HOME_BASE_MAX: 80,
  TREK_TITLE_MAX: 100,
  REGION_MAX: 80,
  SUMMARY_MAX: 1000,
  LOCATION_NAME_MAX: 120,
  WAYPOINT_NAME_MAX: 120,
  NOTE_MAX: 2000,
  PHOTO_MAX_CHARS: 350000,
  PHOTOS_PER_WAYPOINT_MAX: 2,
});

export const DIFFICULTY_LEVELS = Object.freeze(['Easy', 'Moderate', 'Challenging', 'Extreme']);
export const WAYPOINT_CATEGORIES = Object.freeze([
  'trailhead',
  'camp',
  'viewpoint',
  'summit',
  'rest',
  'finish',
]);

export function asCleanString(value, maxLen, fallback = '') {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, maxLen);
}

export function asBoolean(value, fallback = false) {
  return typeof value === 'boolean' ? value : fallback;
}

export function asFiniteNumber(value, fallback = null) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return fallback;
}

export function asCoord(value, min, max) {
  const num = asFiniteNumber(value, null);
  if (num === null || num < min || num > max) return null;
  return Number(num.toFixed(6));
}

export function asValidId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128 || !BLUEPRINT_LIMITS.ID_REGEX.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function slugifyHandle(input, fallbackSuffix = '') {
  const raw = typeof input === 'string' ? input : '';
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const base = cleaned.length >= 2 ? cleaned : `explorer-${fallbackSuffix || 'user'}`;
  return base.slice(0, BLUEPRINT_LIMITS.HANDLE_MAX);
}

export function asDifficulty(value, fallback = 'Moderate') {
  if (typeof value === 'string' && DIFFICULTY_LEVELS.includes(value)) {
    return value;
  }
  return fallback;
}

export function asCategory(value, fallback = 'viewpoint') {
  if (typeof value === 'string' && WAYPOINT_CATEGORIES.includes(value)) {
    return value;
  }
  return fallback;
}

export function asElevation(value, fallback = null) {
  const num = asFiniteNumber(value, null);
  if (num === null || num < -500 || num > 9000) return fallback;
  return Math.round(num);
}

export function asSafeImageUrl(value, maxLen = BLUEPRINT_LIMITS.PHOTO_MAX_CHARS) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (
    /^https?:\/\//i.test(trimmed) ||
    /^data:image\/(jpeg|jpg|png|webp|gif);base64,/i.test(trimmed)
  ) {
    return trimmed.slice(0, maxLen);
  }
  return '';
}

export function asPhotosArray(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => asSafeImageUrl(item, BLUEPRINT_LIMITS.PHOTO_MAX_CHARS))
    .filter(Boolean)
    .slice(0, BLUEPRINT_LIMITS.PHOTOS_PER_WAYPOINT_MAX);
}

export function generateSafeId(prefix) {
  const rand = Math.random().toString(36).slice(2, 8);
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function haversineKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos((a.lat * Math.PI) / 180) *
      Math.cos((b.lat * Math.PI) / 180) *
      sinLng *
      sinLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function calculatePathDistanceKm(points) {
  if (!Array.isArray(points) || points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += haversineKm(points[i - 1], points[i]);
  }
  return Math.round(total * 100) / 100;
}

export function serializeDoc(doc) {
  if (!doc || typeof doc !== 'object') return null;
  const out = {};
  for (const [key, val] of Object.entries(doc)) {
    if (key === '_id') continue;
    if (val instanceof Date) {
      out[key] = val.toISOString();
    } else {
      out[key] = val;
    }
  }
  return out;
}

export async function recalculateOwnerStatsInDb(collections, ownerUid) {
  const completedTreks = await collections.treks
    .find({ ownerId: String(ownerUid), status: 'completed' })
    .project({ distanceKm: 1 })
    .toArray();

  const completedTreksCount = completedTreks.length;
  const totalDistanceKm =
    Math.round(completedTreks.reduce((sum, t) => sum + (Number(t.distanceKm) || 0), 0) * 100) /
    100;

  await collections.publicProfiles.updateOne(
    { uid: String(ownerUid) },
    {
      $set: {
        completedTreksCount,
        totalDistanceKm,
        updatedAt: new Date(),
      },
    }
  );

  return { completedTreksCount, totalDistanceKm };
}

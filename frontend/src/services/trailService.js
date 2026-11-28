import { useEffect, useState } from 'react';
import { BLUEPRINT_LIMITS } from '../lib/constants.js';
import { auth } from '../lib/firebase.js';
import { slugifyHandle } from '../lib/geo.js';
import { apiUrl } from '../lib/api.js';
import { commitWithOfflineQueue } from '../lib/syncState.js';

const POLL_INTERVAL_MS = 15000;
const topicSubscribers = new Map();
const dbStatusListeners = new Set();

let dbStatus = {
  configured: true,
  available: true,
  error: null,
};

function setDbStatus(next) {
  if (
    dbStatus.configured === next.configured &&
    dbStatus.available === next.available &&
    dbStatus.error === next.error
  ) {
    return;
  }
  dbStatus = next;
  dbStatusListeners.forEach((fn) => fn(dbStatus));
}

export function useDatabaseStatus() {
  const [status, setStatus] = useState(() => dbStatus);

  useEffect(() => {
    dbStatusListeners.add(setStatus);
    return () => {
      dbStatusListeners.delete(setStatus);
    };
  }, []);

  return status;
}

function getProfileCacheKey(uid) {
  return `trailfolio_profile_cache_${uid}`;
}

function wrapTimestamp(raw) {
  if (!raw) return null;
  if (typeof raw === 'object' && typeof raw.toDate === 'function') {
    return raw;
  }
  const ms =
    typeof raw === 'number'
      ? raw
      : raw instanceof Date
        ? raw.getTime()
        : Date.parse(String(raw));
  if (!Number.isFinite(ms)) return null;
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1e6,
    toDate: () => new Date(ms),
    toMillis: () => ms,
    toISOString: () => new Date(ms).toISOString(),
  };
}

function normalizeProfile(doc) {
  if (!doc) return null;
  return {
    ...doc,
    createdAt: wrapTimestamp(doc.createdAt),
    updatedAt: wrapTimestamp(doc.updatedAt),
  };
}

function normalizeTrek(doc) {
  if (!doc) return null;
  return {
    ...doc,
    startedAt: wrapTimestamp(doc.startedAt),
    completedAt: wrapTimestamp(doc.completedAt),
    updatedAt: wrapTimestamp(doc.updatedAt),
  };
}

function normalizeWaypoint(doc) {
  if (!doc) return null;
  return {
    ...doc,
    reachedAt: wrapTimestamp(doc.reachedAt),
  };
}

function normalizeUserControl(doc) {
  if (!doc) return null;
  return {
    ...doc,
    createdAt: wrapTimestamp(doc.createdAt),
    updatedAt: wrapTimestamp(doc.updatedAt),
  };
}

function normalizeNotifSettings(doc) {
  if (!doc) return null;
  return {
    ...doc,
    lastReadAt: wrapTimestamp(doc.lastReadAt),
    createdAt: wrapTimestamp(doc.createdAt),
    updatedAt: wrapTimestamp(doc.updatedAt),
  };
}

function saveCachedProfile(profile) {
  try {
    localStorage.setItem(
      getProfileCacheKey(profile.uid),
      JSON.stringify({
        uid: profile.uid,
        displayName: profile.displayName,
        handle: profile.handle,
        bio: profile.bio,
        homeBase: profile.homeBase,
        avatarUrl: profile.avatarUrl,
        completedTreksCount: profile.completedTreksCount,
        totalDistanceKm: profile.totalDistanceKm,
      })
    );
  } catch {
    // Ignore localStorage quota errors
  }
}

function loadCachedProfile(uid) {
  try {
    const raw = localStorage.getItem(getProfileCacheKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed.uid || !parsed.handle) return null;
    const now = wrapTimestamp(Date.now());
    return {
      uid: parsed.uid,
      displayName: parsed.displayName || 'Explorer',
      handle: parsed.handle,
      bio: parsed.bio || '',
      homeBase: parsed.homeBase || '',
      avatarUrl: parsed.avatarUrl || '',
      completedTreksCount: parsed.completedTreksCount || 0,
      totalDistanceKm: parsed.totalDistanceKm || 0,
      createdAt: now,
      updatedAt: now,
    };
  } catch {
    return null;
  }
}

function clampString(value, max) {
  return String(value || '').trim().slice(0, max);
}

async function getAuthHeaders(requireToken = false, forceRefresh = false) {
  const user = auth.currentUser;
  if (!user) {
    if (requireToken) {
      throw new Error('Authentication required. Please sign in.');
    }
    return {};
  }
  const token = await user.getIdToken(forceRefresh);
  return { Authorization: `Bearer ${token}` };
}

async function apiRequest(path, options = {}) {
  const { method = 'GET', body, authRequired = false, attachAuth = true } = options;
  const buildHeaders = async (forceRefresh = false) => {
    const headers = {
      Accept: 'application/json',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (attachAuth || authRequired) {
      Object.assign(headers, await getAuthHeaders(authRequired, forceRefresh));
    }
    return headers;
  };

  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  let response = await fetch(apiUrl(path), {
    method,
    headers: await buildHeaders(false),
    body: payload,
  });

  if (response.status === 401 && (attachAuth || authRequired) && auth.currentUser) {
    response = await fetch(apiUrl(path), {
      method,
      headers: await buildHeaders(true),
      body: payload,
    });
  }

  const rawText = await response.text();
  let data = null;
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = null;
    }
  }

  if (response.status === 503 && data?.code === 'MONGODB_NOT_CONFIGURED') {
    setDbStatus({
      configured: false,
      available: false,
      error: data.error || 'MongoDB is not configured.',
    });
  } else if (response.status === 503 && data?.code === 'MONGODB_UNAVAILABLE') {
    setDbStatus({
      configured: true,
      available: false,
      error: data.error || 'MongoDB is currently unreachable.',
    });
  } else if (response.ok && data && typeof data === 'object') {
    setDbStatus({ configured: true, available: true, error: null });
  }

  if (!response.ok) {
    const err = new Error(data?.error || `Request failed (${response.status})`);
    err.status = response.status;
    err.code = data?.code || null;
    throw err;
  }

  if (!data || typeof data !== 'object') {
    const err = new Error('Unexpected response from API server.');
    err.status = response.status;
    err.code = 'INVALID_API_RESPONSE';
    throw err;
  }

  return data;
}

function registerTopicSubscriber(topic, refreshFn) {
  let set = topicSubscribers.get(topic);
  if (!set) {
    set = new Set();
    topicSubscribers.set(topic, set);
  }
  set.add(refreshFn);
  return () => {
    const current = topicSubscribers.get(topic);
    if (current) {
      current.delete(refreshFn);
      if (current.size === 0) {
        topicSubscribers.delete(topic);
      }
    }
  };
}

function notifyTopics(topics) {
  for (const topic of topics) {
    const set = topicSubscribers.get(topic);
    if (set) {
      set.forEach((fn) => {
        void fn();
      });
    }
  }
}

function createSubscription(topic, fetcher, onData, onError) {
  let active = true;

  const runFetch = async () => {
    if (!active) return;
    try {
      const result = await fetcher();
      if (active) {
        onData(result);
      }
    } catch (err) {
      if (!active) return;
      if (err?.code === 'MONGODB_NOT_CONFIGURED' || err?.code === 'MONGODB_UNAVAILABLE') {
        return;
      }
      if (onError) {
        onError(err);
      } else {
        console.warn(`MongoDB subscription warning (${topic}):`, err?.message || err);
      }
    }
  };

  void runFetch();
  const unregister = registerTopicSubscriber(topic, runFetch);

  const timer = window.setInterval(() => {
    if (
      active &&
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible' &&
      (typeof navigator === 'undefined' || navigator.onLine)
    ) {
      void runFetch();
    }
  }, POLL_INTERVAL_MS);

  const handleOnline = () => {
    if (active) {
      void runFetch();
    }
  };
  window.addEventListener('online', handleOnline);

  return () => {
    active = false;
    unregister();
    window.clearInterval(timer);
    window.removeEventListener('online', handleOnline);
  };
}

export function buildFallbackProfile(user) {
  const cachedFallback = loadCachedProfile(user.uid);
  if (cachedFallback) {
    return cachedFallback;
  }
  const fallbackDisplayName = clampString(
    user.displayName || user.email?.split('@')[0] || 'Explorer',
    BLUEPRINT_LIMITS.DISPLAY_NAME_MAX
  );
  const fallbackHandle = slugifyHandle(
    user.displayName || user.email?.split('@')[0] || 'explorer',
    user.uid.slice(0, 5).toLowerCase()
  );
  const fallbackAvatarUrl =
    user.photoURL && user.photoURL.length <= BLUEPRINT_LIMITS.PHOTO_MAX_CHARS
      ? user.photoURL
      : '';
  const now = wrapTimestamp(Date.now());
  return {
    uid: user.uid,
    displayName: fallbackDisplayName,
    handle: fallbackHandle,
    bio: 'Documenting trails, mountain passes, viewpoints, and travel routes.',
    homeBase: '',
    avatarUrl: fallbackAvatarUrl,
    completedTreksCount: 0,
    totalDistanceKm: 0,
    createdAt: now,
    updatedAt: now,
  };
}

export async function ensurePublicProfile(user) {
  const fallbackProfile = buildFallbackProfile(user);
  const fallbackDisplayName = fallbackProfile.displayName;
  const fallbackAvatarUrl =
    user.photoURL && user.photoURL.length <= BLUEPRINT_LIMITS.PHOTO_MAX_CHARS
      ? user.photoURL
      : '';

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return fallbackProfile;
  }

  try {
    const data = await apiRequest('/api/profiles/ensure', {
      method: 'POST',
      authRequired: true,
      body: {
        displayName: fallbackDisplayName,
        avatarUrl: fallbackAvatarUrl,
      },
    });
    const prof = data?.item ? normalizeProfile(data.item) : null;
    if (prof) {
      saveCachedProfile(prof);
      notifyTopics(['publicProfiles']);
      return prof;
    }
    return fallbackProfile;
  } catch (err) {
    if (
      err?.code === 'MONGODB_NOT_CONFIGURED' ||
      err?.code === 'MONGODB_UNAVAILABLE' ||
      err?.code === 'INVALID_API_RESPONSE'
    ) {
      return fallbackProfile;
    }
    throw err;
  }
}

export async function updatePublicProfile(uid, updates) {
  const cleanHandle = slugifyHandle(updates.handle, uid.slice(0, 4).toLowerCase());
  const cleanDisplayName = clampString(
    updates.displayName || 'Explorer',
    BLUEPRINT_LIMITS.DISPLAY_NAME_MAX
  );
  const cleanBio = clampString(updates.bio, BLUEPRINT_LIMITS.BIO_MAX);
  const cleanHomeBase = clampString(updates.homeBase, BLUEPRINT_LIMITS.HOME_BASE_MAX);
  const cleanAvatar = String(updates.avatarUrl || '').slice(0, BLUEPRINT_LIMITS.PHOTO_MAX_CHARS);

  const existing = loadCachedProfile(uid);
  if (existing) {
    saveCachedProfile({
      ...existing,
      displayName: cleanDisplayName,
      handle: cleanHandle,
      bio: cleanBio,
      homeBase: cleanHomeBase,
      avatarUrl: cleanAvatar,
    });
  }

  const res = await commitWithOfflineQueue(
    apiRequest(`/api/public-profiles/${encodeURIComponent(uid)}`, {
      method: 'PUT',
      authRequired: true,
      body: {
        displayName: cleanDisplayName,
        handle: cleanHandle,
        bio: cleanBio,
        homeBase: cleanHomeBase,
        avatarUrl: cleanAvatar,
      },
    })
  );
  notifyTopics(['publicProfiles', 'publicTreks', 'myTreks', 'adminTreks']);
  return res?.item ? normalizeProfile(res.item) : null;
}

export async function getPublicProfileByHandle(handle) {
  try {
    const data = await apiRequest(
      `/api/public-profiles/by-handle/${encodeURIComponent(handle.toLowerCase())}`
    );
    return data?.item ? normalizeProfile(data.item) : null;
  } catch (err) {
    if (err?.status === 404) return null;
    if (
      err?.code === 'MONGODB_NOT_CONFIGURED' ||
      err?.code === 'MONGODB_UNAVAILABLE' ||
      err?.code === 'INVALID_API_RESPONSE'
    ) {
      return null;
    }
    throw err;
  }
}

export async function getPublicProfileByUid(uid) {
  try {
    const data = await apiRequest(`/api/public-profiles/${encodeURIComponent(uid)}`);
    return data?.item ? normalizeProfile(data.item) : null;
  } catch (err) {
    if (err?.status === 404) return null;
    if (
      err?.code === 'MONGODB_NOT_CONFIGURED' ||
      err?.code === 'MONGODB_UNAVAILABLE' ||
      err?.code === 'INVALID_API_RESPONSE'
    ) {
      return null;
    }
    throw err;
  }
}

export function subscribePublicProfiles(onData) {
  return createSubscription(
    'publicProfiles',
    async () => {
      const data = await apiRequest('/api/public-profiles');
      return (data?.items || []).map(normalizeProfile);
    },
    onData
  );
}

export function subscribePublicTreks(onData) {
  return createSubscription(
    'publicTreks',
    async () => {
      const data = await apiRequest('/api/treks/public');
      return (data?.items || []).map(normalizeTrek);
    },
    onData
  );
}

export function subscribeMyTreks(uid, onData) {
  return createSubscription(
    'myTreks',
    async () => {
      if (!auth.currentUser || auth.currentUser.uid !== uid) return [];
      const data = await apiRequest('/api/treks/mine', { authRequired: true });
      return (data?.items || []).map(normalizeTrek);
    },
    onData
  );
}

export function subscribeTrekWaypoints(
  trekId,
  _isOwnerViewing,
  _ownerUid,
  onData,
  _isSuperAdminViewing = false
) {
  return createSubscription(
    `waypoints:${trekId}`,
    async () => {
      const data = await apiRequest(`/api/treks/${encodeURIComponent(trekId)}/waypoints`);
      return (data?.items || []).map(normalizeWaypoint);
    },
    onData
  );
}

export async function fetchPublicTrekWaypoints(trekId) {
  const data = await apiRequest(`/api/treks/${encodeURIComponent(trekId)}/waypoints`);
  return (data?.items || []).map(normalizeWaypoint);
}

export async function adminFetchTrekWaypoints(trekId) {
  const data = await apiRequest(`/api/admin/treks/${encodeURIComponent(trekId)}/waypoints`, {
    authRequired: true,
  });
  return (data?.items || []).map(normalizeWaypoint);
}

export function subscribeAllTreksForAdmin(onData) {
  return createSubscription(
    'adminTreks',
    async () => {
      const data = await apiRequest('/api/admin/treks', { authRequired: true });
      return (data?.items || []).map(normalizeTrek);
    },
    onData
  );
}

export function subscribeAllUserControlsForAdmin(onData) {
  return createSubscription(
    'adminControls',
    async () => {
      const data = await apiRequest('/api/admin/user-controls', { authRequired: true });
      return (data?.items || []).map(normalizeUserControl);
    },
    onData
  );
}

export function subscribeMyUserControl(uid, onData) {
  return createSubscription(
    'myControl',
    async () => {
      if (!auth.currentUser || auth.currentUser.uid !== uid) return null;
      const data = await apiRequest('/api/user-controls/me', { authRequired: true });
      return data?.item ? normalizeUserControl(data.item) : null;
    },
    onData
  );
}

export async function upsertUserControl({ targetUid, status, role, moderationNote }) {
  await apiRequest(`/api/admin/user-controls/${encodeURIComponent(targetUid)}`, {
    method: 'PUT',
    authRequired: true,
    body: {
      status,
      role,
      moderationNote: clampString(moderationNote, 300),
    },
  });
  notifyTopics(['adminControls', 'myControl']);
}

export function subscribeMyNotificationSettings(uid, onData) {
  return createSubscription(
    'notifSettings',
    async () => {
      if (!auth.currentUser || auth.currentUser.uid !== uid) return null;
      const data = await apiRequest('/api/notification-settings/me', { authRequired: true });
      return data?.item ? normalizeNotifSettings(data.item) : null;
    },
    onData
  );
}

export async function saveMyNotificationSettings(_uid, updates) {
  const clampedRadius = Math.min(500, Math.max(5, Math.round(updates.radiusKm)));
  try {
    await commitWithOfflineQueue(
      apiRequest('/api/notification-settings/me', {
        method: 'PUT',
        authRequired: true,
        body: {
          enabled: Boolean(updates.enabled),
          radiusKm: clampedRadius,
          markRead: Boolean(updates.markRead),
        },
      })
    );
    notifyTopics(['notifSettings']);
  } catch (err) {
    if (err?.code === 'MONGODB_NOT_CONFIGURED' || err?.code === 'MONGODB_UNAVAILABLE') {
      return;
    }
    throw err;
  }
}

export async function startTrek(params) {
  const sanitizedPhotos = (params.photos || [])
    .slice(0, BLUEPRINT_LIMITS.PHOTOS_PER_WAYPOINT_MAX)
    .map((p) => String(p).slice(0, BLUEPRINT_LIMITS.PHOTO_MAX_CHARS));

  const res = await commitWithOfflineQueue(
    apiRequest('/api/treks', {
      method: 'POST',
      authRequired: true,
      body: {
        title: clampString(params.title, BLUEPRINT_LIMITS.TREK_TITLE_MAX),
        region: clampString(params.region, BLUEPRINT_LIMITS.REGION_MAX),
        difficulty: params.difficulty,
        isPublic: Boolean(params.isPublic),
        startLocationName: clampString(params.startLocationName, BLUEPRINT_LIMITS.LOCATION_NAME_MAX),
        startLat: params.startLat,
        startLng: params.startLng,
        elevationM:
          params.elevationM !== null && Number.isFinite(params.elevationM) ? params.elevationM : null,
        note: clampString(params.note, BLUEPRINT_LIMITS.NOTE_MAX),
        photos: sanitizedPhotos,
      },
    })
  );

  if (!res?.id) {
    throw new Error('Server did not return a valid trip ID.');
  }

  notifyTopics(['myTreks', 'publicTreks', 'adminTreks']);
  return res.id;
}

export async function addWaypointToTrek(params) {
  const sanitizedPhotos = (params.photos || [])
    .slice(0, BLUEPRINT_LIMITS.PHOTOS_PER_WAYPOINT_MAX)
    .map((p) => String(p).slice(0, BLUEPRINT_LIMITS.PHOTO_MAX_CHARS));

  await commitWithOfflineQueue(
    apiRequest(`/api/treks/${encodeURIComponent(params.trek.id)}/waypoints`, {
      method: 'POST',
      authRequired: true,
      body: {
        name: clampString(params.name, BLUEPRINT_LIMITS.WAYPOINT_NAME_MAX),
        category: params.category,
        lat: params.lat,
        lng: params.lng,
        elevationM:
          params.elevationM !== null && Number.isFinite(params.elevationM) ? params.elevationM : null,
        note: clampString(params.note, BLUEPRINT_LIMITS.NOTE_MAX),
        photos: sanitizedPhotos,
      },
    })
  );

  notifyTopics([
    `waypoints:${params.trek.id}`,
    'myTreks',
    'publicTreks',
    'publicProfiles',
    'adminTreks',
  ]);
}

export async function updateWaypointDetails(params) {
  const sanitizedPhotos = (params.photos || [])
    .slice(0, BLUEPRINT_LIMITS.PHOTOS_PER_WAYPOINT_MAX)
    .map((p) => String(p).slice(0, BLUEPRINT_LIMITS.PHOTO_MAX_CHARS));

  await commitWithOfflineQueue(
    apiRequest(
      `/api/treks/${encodeURIComponent(params.trek.id)}/waypoints/${encodeURIComponent(params.waypoint.id)}`,
      {
        method: 'PATCH',
        authRequired: true,
        body: {
          name: clampString(params.name, BLUEPRINT_LIMITS.WAYPOINT_NAME_MAX) || params.waypoint.name,
          category: params.category,
          lat: params.lat,
          lng: params.lng,
          elevationM:
            params.elevationM !== null && Number.isFinite(params.elevationM)
              ? params.elevationM
              : null,
          note: clampString(params.note, BLUEPRINT_LIMITS.NOTE_MAX),
          photos: sanitizedPhotos,
        },
      }
    )
  );

  notifyTopics([
    `waypoints:${params.trek.id}`,
    'myTreks',
    'publicTreks',
    'publicProfiles',
    'adminTreks',
  ]);
}

export async function updateTrekDetails(params) {
  await commitWithOfflineQueue(
    apiRequest(`/api/treks/${encodeURIComponent(params.trek.id)}`, {
      method: 'PATCH',
      authRequired: true,
      body: {
        title: clampString(params.title, BLUEPRINT_LIMITS.TREK_TITLE_MAX) || params.trek.title,
        region: clampString(params.region, BLUEPRINT_LIMITS.REGION_MAX) || params.trek.region,
        difficulty: params.difficulty,
        summary: clampString(params.summary, BLUEPRINT_LIMITS.SUMMARY_MAX),
        isPublic: Boolean(params.isPublic),
        coverPhotoDataUrl: String(params.coverPhotoDataUrl || '').slice(
          0,
          BLUEPRINT_LIMITS.PHOTO_MAX_CHARS
        ),
      },
    })
  );

  notifyTopics([
    `waypoints:${params.trek.id}`,
    'myTreks',
    'publicTreks',
    'adminTreks',
  ]);
}

export async function updateTrekDifficulty(trekId, difficulty) {
  await commitWithOfflineQueue(
    apiRequest(`/api/treks/${encodeURIComponent(trekId)}/difficulty`, {
      method: 'PATCH',
      authRequired: true,
      body: { difficulty },
    })
  );
  notifyTopics(['myTreks', 'publicTreks', 'adminTreks']);
}

export async function recalculateOwnerStats(_uid) {
  notifyTopics(['publicProfiles', 'myTreks', 'publicTreks']);
}

export async function finishTrek(params) {
  const cover =
    params.coverPhotoDataUrl !== undefined
      ? String(params.coverPhotoDataUrl).slice(0, BLUEPRINT_LIMITS.PHOTO_MAX_CHARS)
      : params.trek.coverPhotoDataUrl;

  await commitWithOfflineQueue(
    apiRequest(`/api/treks/${encodeURIComponent(params.trek.id)}/finish`, {
      method: 'POST',
      authRequired: true,
      body: {
        summary: clampString(params.summary, BLUEPRINT_LIMITS.SUMMARY_MAX),
        isPublic: Boolean(params.isPublic),
        coverPhotoDataUrl: cover,
      },
    })
  );

  notifyTopics([
    `waypoints:${params.trek.id}`,
    'myTreks',
    'publicTreks',
    'publicProfiles',
    'adminTreks',
  ]);
}

export async function toggleTrekVisibility(trek, _waypoints, nextIsPublic) {
  await commitWithOfflineQueue(
    apiRequest(`/api/treks/${encodeURIComponent(trek.id)}/visibility`, {
      method: 'PATCH',
      authRequired: true,
      body: { isPublic: Boolean(nextIsPublic) },
    })
  );

  notifyTopics([
    `waypoints:${trek.id}`,
    'myTreks',
    'publicTreks',
    'adminTreks',
  ]);
}

export async function deleteTrekAndWaypoints(trekId, _ownerUid) {
  await commitWithOfflineQueue(
    apiRequest(`/api/treks/${encodeURIComponent(trekId)}`, {
      method: 'DELETE',
      authRequired: true,
    })
  );

  notifyTopics(['myTreks', 'publicTreks', 'publicProfiles', 'adminTreks']);
}

export async function fetchTrekById(trekId) {
  try {
    const data = await apiRequest(`/api/treks/${encodeURIComponent(trekId)}`);
    return data?.item ? normalizeTrek(data.item) : null;
  } catch (err) {
    if (err?.status === 404 || err?.status === 403) return null;
    if (
      err?.code === 'MONGODB_NOT_CONFIGURED' ||
      err?.code === 'MONGODB_UNAVAILABLE' ||
      err?.code === 'INVALID_API_RESPONSE'
    ) {
      return null;
    }
    throw err;
  }
}

export async function deleteWaypointFromActiveTrek(trek, _waypoints, waypointId) {
  await commitWithOfflineQueue(
    apiRequest(
      `/api/treks/${encodeURIComponent(trek.id)}/waypoints/${encodeURIComponent(waypointId)}`,
      {
        method: 'DELETE',
        authRequired: true,
      }
    )
  );

  notifyTopics([
    `waypoints:${trek.id}`,
    'myTreks',
    'publicTreks',
    'publicProfiles',
    'adminTreks',
  ]);
}

export async function deleteAllUserData(ownerUid) {
  await apiRequest(`/api/users/${encodeURIComponent(ownerUid)}`, {
    method: 'DELETE',
    authRequired: true,
  });
  try {
    localStorage.removeItem(getProfileCacheKey(ownerUid));
  } catch {
    // Ignore storage removal errors
  }
  notifyTopics(['myTreks', 'publicTreks', 'publicProfiles', 'adminTreks']);
}

export async function adminDeleteUserAndData(targetUid) {
  await apiRequest(`/api/admin/users/${encodeURIComponent(targetUid)}`, {
    method: 'DELETE',
    authRequired: true,
  });
  try {
    localStorage.removeItem(getProfileCacheKey(targetUid));
  } catch {
    // Ignore storage removal errors
  }
  notifyTopics(['myTreks', 'publicTreks', 'publicProfiles', 'adminTreks', 'adminControls']);
}

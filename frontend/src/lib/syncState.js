import { useEffect, useState } from 'react';

const PENDING_STORAGE_KEY = 'trailfolio_pending_sync_ops';

let pendingOpsCount = (() => {
  try {
    const raw = localStorage.getItem(PENDING_STORAGE_KEY);
    const parsed = raw ? Number(raw) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
})();

let snapshotPendingWrites = false;
let recentlySynced = false;
let lastSyncError = null;
let syncedResetTimer = null;
const listeners = new Set();

function persistPendingOps(count) {
  pendingOpsCount = Math.max(0, count);
  try {
    localStorage.setItem(PENDING_STORAGE_KEY, String(pendingOpsCount));
  } catch {
    // Ignore storage quota errors
  }
}

function getIsOnline() {
  return typeof navigator !== 'undefined' ? navigator.onLine : true;
}

function computePhase(isOnline) {
  if (!isOnline) return 'offline';
  if (pendingOpsCount > 0 || snapshotPendingWrites) return 'syncing';
  if (recentlySynced) return 'synced';
  return 'online';
}

function getState() {
  const isOnline = getIsOnline();
  return {
    isOnline,
    pendingOps: pendingOpsCount,
    hasPendingSnapshotWrites: snapshotPendingWrites,
    phase: computePhase(isOnline),
    lastError: lastSyncError,
  };
}

function emit() {
  listeners.forEach((fn) => fn());
}

function markSyncedRecently() {
  recentlySynced = true;
  if (syncedResetTimer !== null) {
    window.clearTimeout(syncedResetTimer);
  }
  syncedResetTimer = window.setTimeout(() => {
    recentlySynced = false;
    emit();
  }, 4500);
}

export function setSnapshotPendingWrites(hasPending) {
  const prev = snapshotPendingWrites;
  snapshotPendingWrites = hasPending;
  if (prev && !hasPending && pendingOpsCount === 0 && getIsOnline()) {
    markSyncedRecently();
  }
  emit();
}

export function clearSyncError() {
  lastSyncError = null;
  emit();
}

export async function commitWithOfflineQueue(commitPromise, onFatalError) {
  if (!getIsOnline()) {
    const offlineErr = new Error(
      'You are currently offline. Reconnect to the internet to save changes.'
    );
    lastSyncError = offlineErr.message;
    emit();
    if (onFatalError) {
      onFatalError(offlineErr);
    }
    throw offlineErr;
  }

  persistPendingOps(pendingOpsCount + 1);
  lastSyncError = null;
  emit();

  try {
    const result = await commitPromise;
    persistPendingOps(pendingOpsCount - 1);
    if (pendingOpsCount === 0 && !snapshotPendingWrites && getIsOnline()) {
      markSyncedRecently();
    }
    emit();
    return result;
  } catch (err) {
    persistPendingOps(pendingOpsCount - 1);
    lastSyncError = err instanceof Error ? err.message : String(err);
    emit();
    if (onFatalError) {
      onFatalError(err);
    }
    throw err;
  }
}

let bridgeInitialized = false;

export function initOfflineSyncBridge() {
  if (bridgeInitialized || typeof window === 'undefined') return;
  bridgeInitialized = true;

  const flushPending = () => {
    if (getIsOnline() && pendingOpsCount > 0) {
      persistPendingOps(0);
      snapshotPendingWrites = false;
      markSyncedRecently();
    }
    emit();
  };

  window.addEventListener('online', flushPending);
  window.addEventListener('offline', () => emit());

  if (getIsOnline() && pendingOpsCount > 0) {
    flushPending();
  }
}

export function useSyncStatus() {
  const [state, setState] = useState(() => getState());

  useEffect(() => {
    initOfflineSyncBridge();
    const update = () => setState(getState());
    listeners.add(update);
    return () => {
      listeners.delete(update);
    };
  }, []);

  return state;
}

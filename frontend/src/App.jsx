import { useEffect, useMemo, useRef, useState } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import {
  deleteUser,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import { Compass, FolderOpen, Navigation, ShieldCheck, Trophy, User as UserIcon, X } from 'lucide-react';
import { ActiveTrekWorkspace } from './components/ActiveTrekWorkspace.jsx';
import { AdminDashboardView } from './components/AdminDashboardView.jsx';
import { ExploreView } from './components/ExploreView.jsx';
import {
  NearbyNotificationToast,
  NotificationBellButton,
  NotificationDrawerPanel,
} from './components/NearbyNotifications.jsx';
import { PrivacyPolicyView } from './components/PrivacyPolicyView.jsx';
import { ProfileView } from './components/ProfileView.jsx';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton.jsx';
import { PublicPortfolioView } from './components/PublicPortfolioView.jsx';
import { RankingView } from './components/RankingView.jsx';
import { StartTrekModal } from './components/StartTrekModal.jsx';
import { TrekDetailView } from './components/TrekDetailView.jsx';
import { isSuperAdminUser } from './lib/constants.js';
import { auth, googleProvider } from './lib/firebase.js';
import {
  computeNearbyPlaceNotifications,
  DEFAULT_NEARBY_RADIUS_KM,
  MAX_NEARBY_PLACES,
} from './lib/nearbyNotifications.js';
import { initOfflineSyncBridge } from './lib/syncState.js';
import {
  buildFallbackProfile,
  deleteAllUserData,
  ensurePublicProfile,
  fetchTrekById,
  getPublicProfileByHandle,
  saveMyNotificationSettings,
  subscribeMyNotificationSettings,
  subscribeMyTreks,
  subscribeMyUserControl,
  subscribePublicProfiles,
  subscribePublicTreks,
  subscribeTrekWaypoints,
  useDatabaseStatus,
} from './services/trailService.js';

const MAPS_LIBRARIES = ['places', 'marker', 'maps'];

function getInitialViewFromUrl() {
  if (typeof window === 'undefined') {
    return { kind: 'explore' };
  }
  const params = new URLSearchParams(window.location.search);
  const trekParam = params.get('trek');
  const trekkerParam = params.get('trekker');
  const viewParam = params.get('view');
  if (trekParam) {
    return { kind: 'trekDetail', trekId: trekParam };
  }
  if (trekkerParam) {
    return { kind: 'publicPortfolio', handle: trekkerParam };
  }
  if (viewParam === 'ranking') {
    return { kind: 'ranking' };
  }
  if (viewParam === 'privacy') {
    return { kind: 'privacy' };
  }
  if (viewParam === 'admin') {
    return { kind: 'admin' };
  }
  return { kind: 'explore' };
}

function readInitialNotifPrefs() {
  try {
    const raw = localStorage.getItem('tripfolio_notif_prefs_v1');
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        enabled: parsed?.enabled !== false,
        radiusKm:
          typeof parsed?.radiusKm === 'number' && parsed.radiusKm >= 5 && parsed.radiusKm <= 500
            ? parsed.radiusKm
            : DEFAULT_NEARBY_RADIUS_KM,
        lastReadAtMs: typeof parsed?.lastReadAtMs === 'number' ? parsed.lastReadAtMs : 0,
      };
    }
  } catch {
    // Ignore localStorage read errors
  }
  return { enabled: true, radiusKm: DEFAULT_NEARBY_RADIUS_KM, lastReadAtMs: 0 };
}

function readInitialDismissedPlaceKeys() {
  try {
    const raw = localStorage.getItem('tripfolio_dismissed_places_v1');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((item) => typeof item === 'string'));
      }
    }
  } catch {
    // Ignore localStorage read errors
  }
  return new Set();
}

function MapsProviderWrapper({ apiKey, children }) {
  if (!apiKey) {
    return <>{children}</>;
  }
  return (
    <APIProvider apiKey={apiKey} libraries={MAPS_LIBRARIES} language="en">
      {children}
    </APIProvider>
  );
}

export default function App() {
  const mapsApiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);
  const dbStatus = useDatabaseStatus();

  const [authUser, setAuthUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [myProfile, setMyProfile] = useState(null);
  const [authError, setAuthError] = useState(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const signInInFlightRef = useRef(false);

  const [publicTreks, setPublicTreks] = useState([]);
  const [publicProfiles, setPublicProfiles] = useState([]);
  const [myTreks, setMyTreks] = useState([]);
  const [myControl, setMyControl] = useState(null);
  const [notifSettings, setNotifSettings] = useState(null);
  const [localNotifPrefs, setLocalNotifPrefs] = useState(readInitialNotifPrefs);
  const [notifPanelOpen, setNotifPanelOpen] = useState(false);
  const [gpsCoords, setGpsCoords] = useState(null);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [gpsError, setGpsError] = useState(null);
  const [dismissedPlaceKeys, setDismissedPlaceKeys] = useState(readInitialDismissedPlaceKeys);
  const [toastDismissedSig, setToastDismissedSig] = useState(() => {
    try {
      return localStorage.getItem('tripfolio_toast_sig_v1') || '';
    } catch {
      return '';
    }
  });

  const isSuperAdmin = Boolean(
    authUser && isSuperAdminUser(authUser.email, authUser.emailVerified)
  );
  const isSuspended = Boolean(!isSuperAdmin && myControl?.status === 'suspended');

  const [view, setView] = useState(getInitialViewFromUrl);
  const [backTarget, setBackTarget] = useState('explore');
  const [showStartModal, setShowStartModal] = useState(false);

  const [directTrekLookup, setDirectTrekLookup] = useState({
    id: null,
    trek: null,
    missing: false,
  });
  const [directProfileLookup, setDirectProfileLookup] = useState({
    handle: null,
    profile: null,
    missing: false,
  });
  const [waypointsLookup, setWaypointsLookup] = useState({
    trekId: null,
    items: [],
  });

  // Tier 2 / App-level Google Maps Demo Key quota banner listener
  useEffect(() => {
    const onQuota = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuota);
  }, []);

  // Sync URL query params for shareable links
  const navigateTo = (nextView, from) => {
    if (from) {
      setBackTarget(from);
    } else if (nextView.kind === 'explore' || nextView.kind === 'ranking') {
      setBackTarget(nextView.kind);
    }
    setView(nextView);
    const url = new URL(window.location.href);
    url.searchParams.delete('trek');
    url.searchParams.delete('trekker');
    url.searchParams.delete('view');
    if (nextView.kind === 'trekDetail') {
      url.searchParams.set('trek', nextView.trekId);
    } else if (nextView.kind === 'publicPortfolio') {
      url.searchParams.set('trekker', nextView.handle);
    } else if (nextView.kind === 'ranking') {
      url.searchParams.set('view', 'ranking');
    } else if (nextView.kind === 'privacy') {
      url.searchParams.set('view', 'privacy');
    } else if (nextView.kind === 'admin') {
      url.searchParams.set('view', 'admin');
    }
    window.history.replaceState({}, '', url.toString());
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Auth state listener & offline sync bridge
  useEffect(() => {
    initOfflineSyncBridge();
    const unsub = onAuthStateChanged(auth, (user) => {
      setAuthUser(user);
      setAuthReady(true);
      if (user) {
        setAuthError(null);
        setMyProfile((prev) => (prev && prev.uid === user.uid ? prev : buildFallbackProfile(user)));
        void ensurePublicProfile(user)
          .then((profile) => {
            setMyProfile(profile);
            setAuthError(null);
          })
          .catch((err) => {
            setAuthError(err instanceof Error ? err.message : 'Profile setup failed.');
          });
      } else {
        setMyProfile(null);
        setMyTreks([]);
        setMyControl(null);
        setNotifSettings(null);
      }
    });
    return () => unsub();
  }, []);

  // Silently acquire live GPS if geolocation permission was already granted
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    let cancelled = false;
    const readCoords = () => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (cancelled) return;
          setGpsCoords({
            lat: Number(pos.coords.latitude.toFixed(6)),
            lng: Number(pos.coords.longitude.toFixed(6)),
          });
        },
        () => {
          // Silent ignore on background check; user can still use active trip or tap Use GPS
        },
        { enableHighAccuracy: false, timeout: 8000, maximumAge: 5 * 60 * 1000 }
      );
    };

    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
      void navigator.permissions
        .query({ name: 'geolocation' })
        .then((status) => {
          if (!cancelled && status.state === 'granted') {
            readCoords();
          }
        })
        .catch(() => {
          // Ignore browsers without Permissions API geolocation support
        });
    }

    return () => {
      cancelled = true;
    };
  }, []);

  // Refresh profile cleanly when internet returns after offline session
  useEffect(() => {
    if (!authUser) return;
    const handleOnline = () => {
      void ensurePublicProfile(authUser)
        .then((profile) => setMyProfile(profile))
        .catch(() => {
          // Keep existing cached profile if transient error occurs
        });
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [authUser]);

  // Subscribe to public treks & profiles (no auth required)
  useEffect(() => {
    const unsubTreks = subscribePublicTreks(setPublicTreks);
    const unsubProfiles = subscribePublicProfiles(setPublicProfiles);
    return () => {
      unsubTreks();
      unsubProfiles();
    };
  }, []);

  // Subscribe to signed-in user's own treks, moderation standing & notification preferences
  useEffect(() => {
    if (!authReady || !authUser) return;
    const unsubTreks = subscribeMyTreks(authUser.uid, setMyTreks);
    const unsubControl = subscribeMyUserControl(authUser.uid, setMyControl);
    const unsubNotif = subscribeMyNotificationSettings(authUser.uid, setNotifSettings);
    return () => {
      unsubTreks();
      unsubControl();
      unsubNotif();
    };
  }, [authReady, authUser]);

  // Resolve selected trek for detail or active workspace
  const selectedTrekId =
    view.kind === 'active' || view.kind === 'trekDetail' ? view.trekId : null;

  const selectedTrek = useMemo(() => {
    if (!selectedTrekId) return null;
    return (
      myTreks.find((t) => t.id === selectedTrekId) ||
      publicTreks.find((t) => t.id === selectedTrekId) ||
      (directTrekLookup.id === selectedTrekId ? directTrekLookup.trek : null)
    );
  }, [selectedTrekId, myTreks, publicTreks, directTrekLookup]);

  const directTrekMissing = Boolean(
    selectedTrekId &&
      !selectedTrek &&
      directTrekLookup.id === selectedTrekId &&
      directTrekLookup.missing
  );

  useEffect(() => {
    if (!selectedTrekId || selectedTrek) {
      return;
    }
    let active = true;
    void fetchTrekById(selectedTrekId)
      .then((fetched) => {
        if (!active) return;
        setDirectTrekLookup({
          id: selectedTrekId,
          trek: fetched || null,
          missing: !fetched,
        });
      })
      .catch(() => {
        if (!active) return;
        setDirectTrekLookup({
          id: selectedTrekId,
          trek: null,
          missing: true,
        });
      });
    return () => {
      active = false;
    };
  }, [selectedTrekId, selectedTrek]);

  // Subscribe to waypoints of currently open trek
  useEffect(() => {
    if (!selectedTrek) {
      return;
    }
    const targetTrekId = selectedTrek.id;
    const isOwnerViewing = Boolean(authUser && authUser.uid === selectedTrek.ownerId);
    const unsub = subscribeTrekWaypoints(
      targetTrekId,
      isOwnerViewing,
      authUser?.uid ?? null,
      (items) => {
        setWaypointsLookup({ trekId: targetTrekId, items });
      },
      isSuperAdmin
    );
    return () => unsub();
  }, [selectedTrek, authUser, isSuperAdmin]);

  const activeWaypoints = useMemo(
    () => (selectedTrek && waypointsLookup.trekId === selectedTrek.id ? waypointsLookup.items : []),
    [selectedTrek, waypointsLookup]
  );

  // Resolve public profile when viewing a trekker handle
  const viewedHandle = view.kind === 'publicPortfolio' ? view.handle : null;
  const normalizedViewedHandle = viewedHandle ? viewedHandle.toLowerCase() : null;

  const viewedProfile = useMemo(() => {
    if (!normalizedViewedHandle) return null;
    return (
      publicProfiles.find((p) => p.handle === normalizedViewedHandle) ||
      (directProfileLookup.handle === normalizedViewedHandle ? directProfileLookup.profile : null)
    );
  }, [normalizedViewedHandle, publicProfiles, directProfileLookup]);

  const directProfileMissing = Boolean(
    normalizedViewedHandle &&
      !viewedProfile &&
      directProfileLookup.handle === normalizedViewedHandle &&
      directProfileLookup.missing
  );

  useEffect(() => {
    if (!viewedHandle || !normalizedViewedHandle || viewedProfile) {
      return;
    }
    let active = true;
    void getPublicProfileByHandle(viewedHandle)
      .then((found) => {
        if (!active) return;
        setDirectProfileLookup({
          handle: normalizedViewedHandle,
          profile: found || null,
          missing: !found,
        });
      })
      .catch(() => {
        if (!active) return;
        setDirectProfileLookup({
          handle: normalizedViewedHandle,
          profile: null,
          missing: true,
        });
      });
    return () => {
      active = false;
    };
  }, [viewedHandle, normalizedViewedHandle, viewedProfile]);

  const latestActiveTrek = useMemo(
    () => myTreks.find((t) => t.status === 'active') || null,
    [myTreks]
  );

  const notifEnabled = notifSettings ? notifSettings.enabled : localNotifPrefs.enabled;
  const notifRadiusKm = notifSettings ? notifSettings.radiusKm : localNotifPrefs.radiusKm;
  const notifLastReadMs = useMemo(() => {
    try {
      if (notifSettings?.lastReadAt && typeof notifSettings.lastReadAt.toMillis === 'function') {
        return Math.max(notifSettings.lastReadAt.toMillis(), localNotifPrefs.lastReadAtMs);
      }
    } catch {
      // Ignore pending timestamp
    }
    return localNotifPrefs.lastReadAtMs;
  }, [notifSettings, localNotifPrefs.lastReadAtMs]);

  const notificationReference = useMemo(() => {
    if (gpsCoords) {
      return { coords: gpsCoords, sourceLabel: 'Live GPS location' };
    }
    if (
      latestActiveTrek &&
      Number.isFinite(latestActiveTrek.endLat) &&
      Number.isFinite(latestActiveTrek.endLng)
    ) {
      return {
        coords: { lat: latestActiveTrek.endLat, lng: latestActiveTrek.endLng },
        sourceLabel: `Active trip · ${latestActiveTrek.endLocationName || latestActiveTrek.title}`,
      };
    }
    const latestPersonalTrek = myTreks[0];
    if (
      latestPersonalTrek &&
      Number.isFinite(latestPersonalTrek.endLat) &&
      Number.isFinite(latestPersonalTrek.endLng)
    ) {
      return {
        coords: { lat: latestPersonalTrek.endLat, lng: latestPersonalTrek.endLng },
        sourceLabel: `Recent trip · ${latestPersonalTrek.endLocationName || latestPersonalTrek.title}`,
      };
    }
    return { coords: null, sourceLabel: 'Location not set' };
  }, [gpsCoords, latestActiveTrek, myTreks]);

  const nearbyPlaces = useMemo(
    () =>
      computeNearbyPlaceNotifications({
        referenceCoords: notificationReference.coords,
        publicTreks,
        publicProfiles,
        currentUid: authUser?.uid ?? null,
        radiusKm: notifRadiusKm,
        maxPlaces: MAX_NEARBY_PLACES,
      }),
    [notificationReference.coords, publicTreks, publicProfiles, authUser?.uid, notifRadiusKm]
  );

  const activeNearbyPlaces = useMemo(
    () =>
      nearbyPlaces.filter((p) => !dismissedPlaceKeys.has(p.placeKey)).slice(0, MAX_NEARBY_PLACES),
    [nearbyPlaces, dismissedPlaceKeys]
  );

  const unreadNearbyPlaces = useMemo(() => {
    if (!notifEnabled) return [];
    return activeNearbyPlaces.filter(
      (p) => p.latestActivityMs === 0 || p.latestActivityMs > notifLastReadMs
    );
  }, [notifEnabled, activeNearbyPlaces, notifLastReadMs]);

  const activeToastSignature = useMemo(() => {
    if (!notifEnabled || unreadNearbyPlaces.length === 0) return '';
    return unreadNearbyPlaces
      .map((p) => `${p.placeKey}:${p.travelers.map((t) => t.trekId).join(',')}`)
      .join('|');
  }, [notifEnabled, unreadNearbyPlaces]);

  const showNearbyToast = Boolean(
    activeToastSignature &&
      activeToastSignature !== toastDismissedSig &&
      !notifPanelOpen &&
      view.kind !== 'admin'
  );

  const persistNotifPrefs = (next) => {
    setLocalNotifPrefs({
      enabled: next.enabled,
      radiusKm: next.radiusKm,
      lastReadAtMs: next.lastReadAtMs,
    });
    try {
      localStorage.setItem(
        'tripfolio_notif_prefs_v1',
        JSON.stringify({
          enabled: next.enabled,
          radiusKm: next.radiusKm,
          lastReadAtMs: next.lastReadAtMs,
        })
      );
    } catch {
      // Ignore localStorage write errors
    }
    if (authUser) {
      void saveMyNotificationSettings(authUser.uid, {
        enabled: next.enabled,
        radiusKm: next.radiusKm,
        markRead: next.markRead,
      }).catch(() => {
        // Keep local preference if offline
      });
    }
  };

  const handleRequestGpsForNotifications = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsError('Geolocation is not supported in this browser.');
      return;
    }
    setGpsLoading(true);
    setGpsError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsCoords({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
        });
        setGpsLoading(false);
      },
      () => {
        setGpsLoading(false);
        setGpsError('Unable to read GPS location. Allow location access and try again.');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const handleMarkAllNotificationsRead = () => {
    const nowMs = Date.now();
    if (activeToastSignature) {
      setToastDismissedSig(activeToastSignature);
      try {
        localStorage.setItem('tripfolio_toast_sig_v1', activeToastSignature);
      } catch {
        // Ignore storage errors
      }
    }
    persistNotifPrefs({
      enabled: notifEnabled,
      radiusKm: notifRadiusKm,
      lastReadAtMs: nowMs,
      markRead: true,
    });
  };

  const handleDismissNearbyPlace = (placeKey) => {
    setDismissedPlaceKeys((prev) => {
      const next = new Set(prev);
      next.add(placeKey);
      try {
        localStorage.setItem('tripfolio_dismissed_places_v1', JSON.stringify(Array.from(next)));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const handleRestoreDismissedPlaces = () => {
    setDismissedPlaceKeys(new Set());
    try {
      localStorage.removeItem('tripfolio_dismissed_places_v1');
    } catch {
      // Ignore storage errors
    }
  };

  const handleDismissToast = () => {
    if (activeToastSignature) {
      setToastDismissedSig(activeToastSignature);
      try {
        localStorage.setItem('tripfolio_toast_sig_v1', activeToastSignature);
      } catch {
        // Ignore storage errors
      }
    }
  };

  const handleSignIn = async () => {
    if (signInInFlightRef.current) return;
    signInInFlightRef.current = true;
    setIsSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
      if (
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/popup-closed-by-user'
      ) {
        return;
      }
      if (code === 'auth/popup-blocked') {
        setAuthError(
          'Your browser blocked the Google sign-in popup. Allow popups for this site and try again.'
        );
      } else if (code === 'auth/unauthorized-domain') {
        setAuthError(
          'This domain is not authorized for Google Sign-In in Firebase Authentication settings.'
        );
      } else {
        setAuthError(
          err instanceof Error ? err.message : 'Unable to complete Google sign-in.'
        );
      }
    } finally {
      signInInFlightRef.current = false;
      setIsSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    navigateTo({ kind: 'explore' });
  };

  const handleDeleteAccount = async () => {
    const current = auth.currentUser;
    if (!current) return;
    const lastSignInMs = current.metadata.lastSignInTime
      ? Date.parse(current.metadata.lastSignInTime)
      : 0;
    if (!lastSignInMs || Date.now() - lastSignInMs > 4 * 60 * 1000) {
      await reauthenticateWithPopup(current, googleProvider);
    }
    await deleteAllUserData(current.uid);
    await deleteUser(current);
    setMyProfile(null);
    setMyTreks([]);
    navigateTo({ kind: 'explore' });
  };

  const handleTryOpenStartModal = () => {
    if (isSuspended) {
      setAuthError(
        myControl?.moderationNote
          ? `Your account is suspended: ${myControl.moderationNote}`
          : 'Your account is currently suspended from creating or modifying trips.'
      );
      return;
    }
    setShowStartModal(true);
  };

  const handleOpenActiveTab = () => {
    if (!authUser) {
      void handleSignIn();
      return;
    }
    if (latestActiveTrek) {
      navigateTo({ kind: 'active', trekId: latestActiveTrek.id });
    } else {
      handleTryOpenStartModal();
    }
  };

  const handleOpenMyPortfolio = (tab) => {
    if (!authUser) {
      void handleSignIn();
      return;
    }
    navigateTo({ kind: 'myPortfolio', tab });
  };

  return (
    <MapsProviderWrapper apiKey={mapsApiKey}>
      <div className="min-h-screen flex flex-col bg-[#F6F7FB] text-[#0F172A] pb-20 md:pb-0">
        {/* Top Bar Contract: 3 zones, single-line */}
        <header className="sticky top-0 z-30 bg-[#F6F7FB]/90 backdrop-blur-md border-b border-[#E2E8F0]">
          {mapsQuotaExceeded && (
            <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2 text-xs md:text-sm text-center">
              <span>
                Google Maps Platform quota reached. If you are the app owner, visit{' '}
                <a
                  href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline font-semibold text-amber-950 hover:text-amber-800"
                >
                  maps developer site
                </a>{' '}
                for instructions to update your account.
              </span>
            </div>
          )}
          <div className="max-w-[1360px] mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-4 md:gap-8">
            {/* Zone 1: Single text element wordmark */}
            <button
              type="button"
              onClick={() => navigateTo({ kind: 'explore' })}
              className="text-lg font-bold tracking-tight text-[#0F172A] hover:text-[#4F46E5] whitespace-nowrap shrink-0 cursor-pointer trail-transition"
            >
              Yatrafolio
            </button>

            {/* Zone 2: Clean single-line navigation links */}
            <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#475569]">
              <button
                type="button"
                onClick={() => navigateTo({ kind: 'explore' })}
                className={`hover:text-[#0F172A] whitespace-nowrap shrink-0 cursor-pointer py-1 border-b-2 trail-transition ${
                  view.kind === 'explore'
                    ? 'text-[#0F172A] border-[#4F46E5]'
                    : 'border-transparent'
                }`}
              >
                Explore
              </button>
              <button
                type="button"
                onClick={() => navigateTo({ kind: 'ranking' })}
                className={`hover:text-[#0F172A] whitespace-nowrap shrink-0 cursor-pointer py-1 border-b-2 trail-transition ${
                  view.kind === 'ranking'
                    ? 'text-[#0F172A] border-[#4F46E5]'
                    : 'border-transparent'
                }`}
              >
                Ranking
              </button>
              <button
                type="button"
                onClick={handleOpenActiveTab}
                className={`hover:text-[#0F172A] whitespace-nowrap shrink-0 cursor-pointer py-1 border-b-2 trail-transition ${
                  view.kind === 'active'
                    ? 'text-[#0F172A] border-[#4F46E5]'
                    : 'border-transparent'
                }`}
              >
                Active Trip
              </button>
              <button
                type="button"
                onClick={() => handleOpenMyPortfolio('portfolio')}
                className={`hover:text-[#0F172A] whitespace-nowrap shrink-0 cursor-pointer py-1 border-b-2 trail-transition ${
                  view.kind === 'myPortfolio' && view.tab === 'portfolio'
                    ? 'text-[#0F172A] border-[#4F46E5]'
                    : 'border-transparent'
                }`}
              >
                My Portfolio
              </button>
              <button
                type="button"
                onClick={() => handleOpenMyPortfolio('settings')}
                className={`hover:text-[#0F172A] whitespace-nowrap shrink-0 cursor-pointer py-1 border-b-2 trail-transition ${
                  view.kind === 'myPortfolio' && view.tab === 'settings'
                    ? 'text-[#0F172A] border-[#4F46E5]'
                    : 'border-transparent'
                }`}
              >
                Profile
              </button>
              {isSuperAdmin && (
                <button
                  type="button"
                  onClick={() => navigateTo({ kind: 'admin' })}
                  className={`hover:text-[#0F172A] whitespace-nowrap shrink-0 cursor-pointer py-1 border-b-2 trail-transition ${
                    view.kind === 'admin'
                      ? 'text-[#4F46E5] border-[#4F46E5]'
                      : 'border-transparent'
                  }`}
                >
                  Admin
                </button>
              )}
            </nav>

            {/* Zone 3: Nearby Notifications + Install App + 1 primary action */}
            <div className="flex items-center gap-2 shrink-0">
              <NotificationBellButton
                unreadCount={unreadNearbyPlaces.length}
                enabled={notifEnabled}
                isOpen={notifPanelOpen}
                onClick={() => setNotifPanelOpen((prev) => !prev)}
              />
              <PWAInstallButton variant="header" />
              {authUser ? (
                <button
                  type="button"
                  onClick={handleTryOpenStartModal}
                  className="px-4 min-h-[40px] py-2 text-xs font-medium text-white bg-gradient-to-r from-[#5B21B6] via-[#4F46E5] to-[#2563EB] hover:from-[#4C1D95] hover:via-[#4338CA] hover:to-[#1D4ED8] rounded-xl shadow-sm shadow-indigo-500/15 whitespace-nowrap shrink-0 cursor-pointer trail-transition"
                >
                  Start Trip
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isSigningIn}
                  onClick={() => void handleSignIn()}
                  className="px-4 min-h-[40px] py-2 text-xs font-medium text-white bg-gradient-to-r from-[#5B21B6] via-[#4F46E5] to-[#2563EB] hover:from-[#4C1D95] hover:via-[#4338CA] hover:to-[#1D4ED8] rounded-xl shadow-sm shadow-indigo-500/15 disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer trail-transition"
                >
                  {isSigningIn ? 'Signing in...' : 'Sign In'}
                </button>
              )}
            </div>
          </div>
        </header>

        {isSuspended && (
          <div className="max-w-[1280px] mx-auto w-full px-4 sm:px-6 pt-4">
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
              <strong className="font-semibold">Account Suspended:</strong> Creating and editing
              trips or stops is currently disabled by an administrator.
              {myControl?.moderationNote ? ` Reason: ${myControl.moderationNote}` : ''}
            </div>
          </div>
        )}

        {authError && (
          <div className="max-w-[1280px] mx-auto w-full px-4 sm:px-6 pt-4">
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-center justify-between gap-3">
              <span>{authError}</span>
              <button
                type="button"
                onClick={() => setAuthError(null)}
                aria-label="Dismiss authentication message"
                className="text-red-700 hover:text-red-900 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {!dbStatus.available && (
          <div className="max-w-[1280px] mx-auto w-full px-4 sm:px-6 pt-4">
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
              <strong className="font-semibold">
                {dbStatus.configured ? 'MongoDB Unavailable:' : 'MongoDB Setup Required:'}
              </strong>{' '}
              {dbStatus.configured
                ? dbStatus.error || 'Unable to connect to MongoDB. Check your MONGODB_URI and network access.'
                : 'Add MONGODB_URI to your server .env file (or AI Studio Secrets) and restart the server to store and load trips in MongoDB.'}
            </div>
          </div>
        )}

        <main className="flex-1">
          {view.kind === 'explore' && (
            <ExploreView
              publicTreks={publicTreks}
              publicProfiles={publicProfiles}
              isSignedIn={Boolean(authUser)}
              isSigningIn={isSigningIn}
              onStartTrek={handleTryOpenStartModal}
              onSignIn={() => void handleSignIn()}
              onOpenTrek={(trek) => navigateTo({ kind: 'trekDetail', trekId: trek.id }, 'explore')}
              onOpenTrekker={(handle) =>
                navigateTo({ kind: 'publicPortfolio', handle }, 'explore')
              }
            />
          )}

          {view.kind === 'ranking' && (
            <RankingView
              publicProfiles={publicProfiles}
              publicTreks={publicTreks}
              onOpenTrek={(trek) => navigateTo({ kind: 'trekDetail', trekId: trek.id }, 'ranking')}
              onOpenTrekker={(handle) =>
                navigateTo({ kind: 'publicPortfolio', handle }, 'ranking')
              }
            />
          )}

          {view.kind === 'privacy' && (
            <PrivacyPolicyView onBack={() => navigateTo({ kind: 'explore' })} />
          )}

          {view.kind === 'admin' && isSuperAdmin && authUser && (
            <AdminDashboardView
              adminUid={authUser.uid}
              adminEmail={authUser.email || ''}
              publicProfiles={publicProfiles}
              onBack={() => navigateTo({ kind: 'explore' })}
              onOpenTrek={(trek) => navigateTo({ kind: 'trekDetail', trekId: trek.id }, 'admin')}
              onOpenTrekker={(handle) =>
                navigateTo({ kind: 'publicPortfolio', handle }, 'admin')
              }
            />
          )}

          {view.kind === 'admin' && !isSuperAdmin && (
            <div className="max-w-lg mx-auto px-6 py-20 text-center space-y-4">
              <h1 className="text-xl font-semibold text-[#0F172A]">Super Admin Access Required</h1>
              <p className="text-sm text-[#475569]">
                {authUser
                  ? 'This console is restricted to the authorized Yatrafolio Super Admin account.'
                  : 'Sign in with the Super Admin Google account to access user and content controls.'}
              </p>
              <div className="flex justify-center gap-3">
                {!authUser && (
                  <button
                    type="button"
                    disabled={isSigningIn}
                    onClick={() => void handleSignIn()}
                    className="px-4 min-h-[40px] py-2 text-xs font-medium text-white bg-[#4F46E5] rounded-xl cursor-pointer"
                  >
                    {isSigningIn ? 'Signing in...' : 'Sign In'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => navigateTo({ kind: 'explore' })}
                  className="px-4 min-h-[40px] py-2 text-xs font-medium text-[#475569] hover:text-[#0F172A] cursor-pointer"
                >
                  Return to Explore
                </button>
              </div>
            </div>
          )}

          {view.kind === 'active' && selectedTrek && (
            <ActiveTrekWorkspace
              trek={selectedTrek}
              waypoints={activeWaypoints}
              onFinished={(trekId) => navigateTo({ kind: 'trekDetail', trekId })}
              onBackToPortfolio={() => handleOpenMyPortfolio('portfolio')}
            />
          )}

          {view.kind === 'active' && !selectedTrek && (
            <div className="max-w-lg mx-auto px-6 py-20 text-center">
              <p className="text-sm text-[#475569] mb-4">
                {directTrekMissing
                  ? 'This active trip could not be found.'
                  : 'Loading active trip...'}
              </p>
              <button
                type="button"
                onClick={() => navigateTo({ kind: 'explore' })}
                className="text-xs font-medium text-[#4F46E5] underline cursor-pointer"
              >
                Return to Explore
              </button>
            </div>
          )}

          {view.kind === 'trekDetail' && selectedTrek && (
            <TrekDetailView
              trek={selectedTrek}
              waypoints={activeWaypoints}
              isOwner={Boolean(authUser && authUser.uid === selectedTrek.ownerId)}
              isSuperAdmin={isSuperAdmin}
              onBack={() => navigateTo({ kind: backTarget })}
              onResumeActive={(trekId) => navigateTo({ kind: 'active', trekId })}
              onOpenTrekker={(handle) => navigateTo({ kind: 'publicPortfolio', handle })}
              onDeleted={() =>
                isSuperAdmin && authUser?.uid !== selectedTrek.ownerId
                  ? navigateTo({ kind: 'admin' })
                  : handleOpenMyPortfolio('portfolio')
              }
            />
          )}

          {view.kind === 'trekDetail' && !selectedTrek && (
            <div className="max-w-lg mx-auto px-6 py-20 text-center">
              <p className="text-sm text-[#475569] mb-4">
                {directTrekMissing
                  ? 'This trip could not be found or is set to private.'
                  : 'Loading trip record...'}
              </p>
              <button
                type="button"
                onClick={() => navigateTo({ kind: backTarget })}
                className="text-xs font-medium text-[#4F46E5] underline cursor-pointer"
              >
                Return to{' '}
                {backTarget === 'ranking'
                  ? 'Ranking'
                  : backTarget === 'admin'
                    ? 'Admin Console'
                    : 'Explore'}
              </button>
            </div>
          )}

          {view.kind === 'publicPortfolio' && viewedProfile && (
            <PublicPortfolioView
              profile={viewedProfile}
              treks={publicTreks}
              backLabel={
                backTarget === 'ranking'
                  ? 'Back to Ranking'
                  : backTarget === 'admin'
                    ? 'Back to Admin Console'
                    : 'Back to Explore'
              }
              onBack={() => navigateTo({ kind: backTarget })}
              onOpenTrek={(trek) => navigateTo({ kind: 'trekDetail', trekId: trek.id })}
            />
          )}

          {view.kind === 'publicPortfolio' && !viewedProfile && (
            <div className="max-w-lg mx-auto px-6 py-20 text-center">
              <p className="text-sm text-[#475569] mb-4">
                {directProfileMissing
                  ? 'This explorer portfolio could not be found.'
                  : 'Loading explorer portfolio...'}
              </p>
              <button
                type="button"
                onClick={() => navigateTo({ kind: backTarget })}
                className="text-xs font-medium text-[#4F46E5] underline cursor-pointer"
              >
                Return to{' '}
                {backTarget === 'ranking'
                  ? 'Ranking'
                  : backTarget === 'admin'
                    ? 'Admin Console'
                    : 'Explore'}
              </button>
            </div>
          )}

          {view.kind === 'myPortfolio' && authUser && (
            <ProfileView
              profile={myProfile || buildFallbackProfile(authUser)}
              myTreks={myTreks}
              initialTab={view.tab}
              onStartTrek={handleTryOpenStartModal}
              onOpenTrek={(trek) => navigateTo({ kind: 'trekDetail', trekId: trek.id })}
              onResumeActive={(trekId) => navigateTo({ kind: 'active', trekId })}
              onPreviewPublic={(handle) => navigateTo({ kind: 'publicPortfolio', handle })}
              onProfileUpdated={setMyProfile}
              onSignOut={() => void handleSignOut()}
              onDeleteAccount={handleDeleteAccount}
            />
          )}

          {view.kind === 'myPortfolio' && !authUser && (
            <div className="max-w-lg mx-auto px-6 py-20 text-center space-y-4">
              <p className="text-sm text-[#475569]">
                Sign in with Google to view and manage your portfolio.
              </p>
              <div className="flex items-center justify-center gap-3">
                <button
                  type="button"
                  disabled={isSigningIn}
                  onClick={() => void handleSignIn()}
                  className="px-4 min-h-[40px] py-2 text-xs font-medium text-white bg-[#4F46E5] rounded-xl cursor-pointer disabled:opacity-60"
                >
                  {isSigningIn ? 'Signing in...' : 'Sign In'}
                </button>
                <button
                  type="button"
                  onClick={() => navigateTo({ kind: 'explore' })}
                  className="text-xs font-medium text-[#4F46E5] underline cursor-pointer"
                >
                  Return to Explore
                </button>
              </div>
            </div>
          )}
        </main>

        <footer className="border-t border-[#E2E8F0] mt-16">
          <div className="max-w-[1360px] mx-auto px-4 sm:px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#475569]">
            <span>Yatrafolio · Trip Portfolios for Trekkers, Hikers &amp; Travelers</span>
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => navigateTo({ kind: 'explore' })}
                className="hover:text-[#0F172A] cursor-pointer"
              >
                Explore
              </button>
              <button
                type="button"
                onClick={() => navigateTo({ kind: 'ranking' })}
                className="hover:text-[#0F172A] cursor-pointer"
              >
                Ranking
              </button>
              <PWAInstallButton variant="footer" />
              <button
                type="button"
                onClick={() => navigateTo({ kind: 'privacy' })}
                className="hover:text-[#0F172A] cursor-pointer"
              >
                Privacy Policy
              </button>
              <a
                href="https://cloud.google.com/maps-platform/terms?utm_campaign=gmp_mcp_codeassist_v1_aistudio"
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-[#0F172A]"
              >
                Google Maps Terms
              </a>
            </div>
          </div>
        </footer>

        {/* Mobile Bottom Tab Bar — Thumb-zone navigation */}
        <nav
          aria-label="Mobile Navigation"
          className={`md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-[#E2E8F0] grid ${
            isSuperAdmin ? 'grid-cols-6' : 'grid-cols-5'
          }`}
        >
          <button
            type="button"
            onClick={() => navigateTo({ kind: 'explore' })}
            className={`flex flex-col items-center justify-center gap-0.5 min-h-[54px] py-1.5 text-[11px] font-medium cursor-pointer trail-transition ${
              view.kind === 'explore' ? 'text-[#4F46E5]' : 'text-[#475569]'
            }`}
          >
            <Compass className="w-4 h-4" />
            <span>Explore</span>
          </button>
          <button
            type="button"
            onClick={() => navigateTo({ kind: 'ranking' })}
            className={`flex flex-col items-center justify-center gap-0.5 min-h-[54px] py-1.5 text-[11px] font-medium cursor-pointer trail-transition ${
              view.kind === 'ranking' ? 'text-[#4F46E5]' : 'text-[#475569]'
            }`}
          >
            <Trophy className="w-4 h-4" />
            <span>Ranking</span>
          </button>
          <button
            type="button"
            onClick={handleOpenActiveTab}
            className={`flex flex-col items-center justify-center gap-0.5 min-h-[54px] py-1.5 text-[11px] font-medium cursor-pointer trail-transition ${
              view.kind === 'active' ? 'text-[#4F46E5]' : 'text-[#475569]'
            }`}
          >
            <Navigation className="w-4 h-4" />
            <span>Active</span>
          </button>
          <button
            type="button"
            onClick={() => handleOpenMyPortfolio('portfolio')}
            className={`flex flex-col items-center justify-center gap-0.5 min-h-[54px] py-1.5 text-[11px] font-medium cursor-pointer trail-transition ${
              view.kind === 'myPortfolio' && view.tab === 'portfolio'
                ? 'text-[#4F46E5]'
                : 'text-[#475569]'
            }`}
          >
            <FolderOpen className="w-4 h-4" />
            <span>Portfolio</span>
          </button>
          <button
            type="button"
            onClick={() => handleOpenMyPortfolio('settings')}
            className={`flex flex-col items-center justify-center gap-0.5 min-h-[54px] py-1.5 text-[11px] font-medium cursor-pointer trail-transition ${
              view.kind === 'myPortfolio' && view.tab === 'settings'
                ? 'text-[#4F46E5]'
                : 'text-[#475569]'
            }`}
          >
            <UserIcon className="w-4 h-4" />
            <span>Profile</span>
          </button>
          {isSuperAdmin && (
            <button
              type="button"
              onClick={() => navigateTo({ kind: 'admin' })}
              className={`flex flex-col items-center justify-center gap-0.5 min-h-[54px] py-1.5 text-[11px] font-medium cursor-pointer trail-transition ${
                view.kind === 'admin' ? 'text-[#4F46E5]' : 'text-[#475569]'
              }`}
            >
              <ShieldCheck className="w-4 h-4" />
              <span>Admin</span>
            </button>
          )}
        </nav>

        {showStartModal && authUser && (
          <StartTrekModal
            profile={myProfile || buildFallbackProfile(authUser)}
            onClose={() => setShowStartModal(false)}
            onCreated={(trekId) => {
              setShowStartModal(false);
              navigateTo({ kind: 'active', trekId });
            }}
          />
        )}

        {showStartModal && !authUser && (
          <div className="fixed inset-0 z-50 bg-[#090D16]/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
            <div className="bg-white border border-[#E2E8F0] rounded-t-3xl sm:rounded-2xl max-w-sm w-full p-6 space-y-4 shadow-2xl">
              <h2 className="text-lg font-semibold text-[#0F172A]">Sign In Required</h2>
              <p className="text-sm text-[#475569]">
                Sign in with Google to start logging a new trip.
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowStartModal(false)}
                  className="px-4 min-h-[40px] py-2 text-xs font-medium text-[#0F172A] bg-[#EEF1FA] rounded-xl hover:bg-[#E2E8F0] cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={isSigningIn}
                  onClick={() => {
                    setShowStartModal(false);
                    void handleSignIn();
                  }}
                  className="px-4 min-h-[40px] py-2 text-xs font-medium text-white bg-[#4F46E5] hover:bg-[#4338CA] rounded-xl cursor-pointer disabled:opacity-60"
                >
                  {isSigningIn ? 'Signing in...' : 'Sign In'}
                </button>
              </div>
            </div>
          </div>
        )}

        <NotificationDrawerPanel
          isOpen={notifPanelOpen}
          places={nearbyPlaces}
          dismissedKeys={dismissedPlaceKeys}
          unreadCount={unreadNearbyPlaces.length}
          enabled={notifEnabled}
          radiusKm={notifRadiusKm}
          reference={notificationReference}
          gpsLoading={gpsLoading}
          gpsError={gpsError}
          onClose={() => setNotifPanelOpen(false)}
          onRequestGps={handleRequestGpsForNotifications}
          onChangeRadius={(km) =>
            persistNotifPrefs({
              enabled: notifEnabled,
              radiusKm: km,
              lastReadAtMs: notifLastReadMs,
            })
          }
          onToggleEnabled={() =>
            persistNotifPrefs({
              enabled: !notifEnabled,
              radiusKm: notifRadiusKm,
              lastReadAtMs: notifLastReadMs,
            })
          }
          onMarkAllRead={handleMarkAllNotificationsRead}
          onDismissPlace={handleDismissNearbyPlace}
          onRestoreDismissed={handleRestoreDismissedPlaces}
          onOpenTrekById={(trekId) => navigateTo({ kind: 'trekDetail', trekId })}
          onOpenTrekker={(handle) => navigateTo({ kind: 'publicPortfolio', handle })}
        />

        {showNearbyToast && (
          <NearbyNotificationToast
            places={unreadNearbyPlaces}
            onOpenPanel={() => setNotifPanelOpen(true)}
            onOpenTrekById={(trekId) => navigateTo({ kind: 'trekDetail', trekId })}
            onDismiss={handleDismissToast}
          />
        )}

        <OfflineIndicator />
      </div>
    </MapsProviderWrapper>
  );
}

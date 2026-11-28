import { useEffect } from 'react';
import {
  Bell,
  BellOff,
  ChevronRight,
  LocateFixed,
  MapPin,
  Navigation,
  User as UserIcon,
  X,
} from 'lucide-react';
import {
  formatProximityDistance,
  formatRelativeActivity,
  MAX_NEARBY_PLACES,
  NEARBY_RADIUS_OPTIONS,
} from '../lib/nearbyNotifications.js';
import { formatCoords } from '../lib/geo.js';

export function NotificationBellButton({
  unreadCount,
  enabled,
  isOpen,
  onClick,
}) {
  const displayCount = Math.min(MAX_NEARBY_PLACES, Math.max(0, unreadCount));

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={
        displayCount > 0 && enabled
          ? `Nearby traveler notifications (${displayCount} unread)`
          : 'Nearby traveler notifications'
      }
      aria-expanded={isOpen}
      className={`relative min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl border cursor-pointer shrink-0 trail-transition ${
        isOpen
          ? 'bg-[#EEF2FF] border-[#C7D2FE] text-[#4F46E5]'
          : 'bg-white border-[#E2E8F0] text-[#475569] hover:text-[#0F172A] hover:border-[#C7D2FE]'
      }`}
    >
      {enabled ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4 text-[#94A3B8]" />}
      {enabled && displayCount > 0 && (
        <span
          aria-hidden="true"
          className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#4F46E5] text-white text-[10px] font-mono font-semibold tabular-nums flex items-center justify-center shadow-xs"
        >
          {displayCount}
        </span>
      )}
    </button>
  );
}

export function NotificationDrawerPanel({
  isOpen,
  places,
  dismissedKeys,
  unreadCount,
  enabled,
  radiusKm,
  reference,
  gpsLoading,
  gpsError,
  onClose,
  onRequestGps,
  onChangeRadius,
  onToggleEnabled,
  onMarkAllRead,
  onDismissPlace,
  onRestoreDismissed,
  onOpenTrekById,
  onOpenTrekker,
}) {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const visiblePlaces = places.filter((p) => !dismissedKeys.has(p.placeKey)).slice(0, MAX_NEARBY_PLACES);
  const hiddenCount = places.length - visiblePlaces.length;

  return (
    <div className="fixed inset-0 z-50 md:z-40">
      <button
        type="button"
        aria-label="Close notifications"
        onClick={onClose}
        className="fixed inset-0 bg-[#090D16]/40 md:bg-transparent cursor-default"
      />

      <section
        role="dialog"
        aria-label="Nearby travelers notifications"
        className="fixed bottom-0 left-0 right-0 md:bottom-auto md:left-auto md:top-[64px] md:right-6 w-full md:w-[430px] max-h-[82vh] md:max-h-[calc(100vh-88px)] flex flex-col bg-white border-t md:border border-[#E2E8F0] rounded-t-3xl md:rounded-2xl shadow-2xl overflow-hidden z-50"
      >
        <div className="md:hidden w-10 h-1.5 bg-[#CBD5E1] rounded-full mx-auto mt-3 mb-1 shrink-0" />

        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-[#0F172A]">Nearby Travelers</h2>
            <p className="text-xs text-[#475569] mt-0.5">
              Up to {MAX_NEARBY_PLACES} closest places within{' '}
              <span className="font-mono tabular-nums font-medium text-[#0F172A]">{radiusKm} km</span>
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onToggleEnabled}
              className={`min-h-[36px] px-2.5 py-1 text-xs font-medium rounded-lg border whitespace-nowrap shrink-0 cursor-pointer trail-transition ${
                enabled
                  ? 'bg-[#EEF2FF] border-[#C7D2FE] text-[#4F46E5]'
                  : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#475569]'
              }`}
            >
              {enabled ? 'Alerts On' : 'Paused'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close notification panel"
              className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1FA] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="px-5 py-3 bg-[#F8FAFC] border-b border-[#E2E8F0] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex items-center gap-2 text-xs text-[#475569]">
              <Navigation className="w-3.5 h-3.5 text-[#4F46E5] shrink-0" />
              <div className="min-w-0">
                <p className="font-medium text-[#0F172A] truncate">{reference.sourceLabel}</p>
                {reference.coords && (
                  <p className="text-[11px] font-mono tabular-nums text-[#64748B] truncate">
                    {formatCoords(reference.coords.lat, reference.coords.lng)}
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              disabled={gpsLoading}
              onClick={onRequestGps}
              className="min-h-[36px] px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-medium text-[#4F46E5] bg-white hover:bg-[#EEF2FF] border border-[#C7D2FE] rounded-lg whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer trail-transition"
            >
              <LocateFixed className="w-3.5 h-3.5" />
              <span>{gpsLoading ? 'Locating...' : 'Use GPS'}</span>
            </button>
          </div>

          {gpsError && (
            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
              {gpsError}
            </p>
          )}

          <div className="flex items-center justify-between gap-2">
            <div
              className="flex items-center gap-1 p-1 bg-[#EEF1FA] rounded-lg"
              role="group"
              aria-label="Notification proximity radius"
            >
              {NEARBY_RADIUS_OPTIONS.map((km) => (
                <button
                  key={km}
                  type="button"
                  onClick={() => onChangeRadius(km)}
                  className={`min-h-[30px] px-2.5 py-1 text-[11px] font-mono tabular-nums font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer trail-transition ${
                    radiusKm === km
                      ? 'bg-white text-[#4F46E5] shadow-xs'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  {km} km
                </button>
              ))}
            </div>

            {unreadCount > 0 && enabled && (
              <button
                type="button"
                onClick={onMarkAllRead}
                className="text-xs font-medium text-[#4F46E5] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                Mark read
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0]">
          {!enabled ? (
            <div className="p-6 text-center space-y-3">
              <BellOff className="w-7 h-7 text-[#94A3B8] mx-auto" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-[#0F172A]">Nearby alerts are paused</p>
                <p className="text-xs text-[#475569]">
                  Turn alerts back on to be notified when travelers are active or logged nearby.
                </p>
              </div>
              <button
                type="button"
                onClick={onToggleEnabled}
                className="min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-[#4F46E5] hover:bg-[#4338CA] rounded-xl cursor-pointer"
              >
                Enable Nearby Alerts
              </button>
            </div>
          ) : !reference.coords ? (
            <div className="p-6 text-center space-y-3">
              <LocateFixed className="w-7 h-7 text-[#4F46E5] mx-auto" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-[#0F172A]">Location needed</p>
                <p className="text-xs text-[#475569]">
                  Allow GPS access or start a trip so Yatrafolio can notify you about travelers at up
                  to {MAX_NEARBY_PLACES} nearby places.
                </p>
              </div>
              <button
                type="button"
                disabled={gpsLoading}
                onClick={onRequestGps}
                className="min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-[#4F46E5] hover:bg-[#4338CA] rounded-xl disabled:opacity-60 cursor-pointer"
              >
                {gpsLoading ? 'Detecting GPS...' : 'Detect My GPS Location'}
              </button>
            </div>
          ) : visiblePlaces.length === 0 ? (
            <div className="p-6 text-center space-y-3">
              <MapPin className="w-7 h-7 text-[#94A3B8] mx-auto" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-[#0F172A]">
                  {hiddenCount > 0
                    ? 'All nearby place alerts dismissed'
                    : `No travelers within ${radiusKm} km`}
                </p>
                <p className="text-xs text-[#475569]">
                  {hiddenCount > 0
                    ? 'Restore dismissed alerts or refresh your GPS coordinates.'
                    : 'No other public travelers have logged stops inside this radius yet.'}
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {hiddenCount > 0 && (
                  <button
                    type="button"
                    onClick={onRestoreDismissed}
                    className="min-h-[40px] px-4 py-2 text-xs font-medium text-[#4F46E5] bg-[#EEF2FF] border border-[#C7D2FE] rounded-xl cursor-pointer"
                  >
                    Show Dismissed ({hiddenCount})
                  </button>
                )}
                {radiusKm < 250 && (
                  <button
                    type="button"
                    onClick={() => onChangeRadius(250)}
                    className="min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-[#4F46E5] hover:bg-[#4338CA] rounded-xl cursor-pointer"
                  >
                    Expand to 250 km
                  </button>
                )}
              </div>
            </div>
          ) : (
            visiblePlaces.map((place, index) => (
              <div key={place.placeKey} className="p-4 sm:px-5 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs text-[#475569]">
                      <span className="font-mono tabular-nums font-semibold text-[#4F46E5]">
                        0{index + 1}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {formatProximityDistance(place.distanceKm)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {place.travelers.length}{' '}
                        {place.travelers.length === 1 ? 'traveler' : 'travelers'}
                      </span>
                    </div>
                    <h3 className="text-sm font-semibold text-[#0F172A] truncate mt-0.5">
                      {place.placeName}
                    </h3>
                    {place.region && (
                      <p className="text-xs text-[#64748B] truncate">{place.region}</p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => onDismissPlace(place.placeKey)}
                    aria-label={`Dismiss notification for ${place.placeName}`}
                    className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1FA] shrink-0 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="space-y-1.5">
                  {place.travelers.slice(0, 4).map((traveler) => (
                    <div
                      key={`${place.placeKey}_${traveler.uid}`}
                      className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-[#F8FAFC] hover:bg-[#EEF2FF]/60 border border-[#E2E8F0] trail-transition"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onOpenTrekById(traveler.trekId);
                          onClose();
                        }}
                        className="min-w-0 flex-1 flex items-center gap-2.5 text-left cursor-pointer"
                      >
                        <div className="w-9 h-9 rounded-lg overflow-hidden bg-[#EEF1FA] border border-[#E2E8F0] shrink-0 flex items-center justify-center">
                          {traveler.avatarUrl ? (
                            <img
                              src={traveler.avatarUrl}
                              alt={traveler.name}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <UserIcon className="w-4 h-4 text-[#4F46E5]" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-[#0F172A] truncate">
                            {traveler.name}
                          </p>
                          <p className="text-[11px] text-[#475569] truncate">
                            {traveler.trekTitle}
                          </p>
                          <p className="text-[11px] text-[#64748B] truncate">
                            <span
                              className={
                                traveler.trekStatus === 'active'
                                  ? 'font-medium text-[#4F46E5]'
                                  : ''
                              }
                            >
                              {traveler.trekStatus === 'active' ? 'Active trip' : 'Recent trip'}
                            </span>
                            {' · '}
                            <span>{traveler.difficulty}</span>
                            {' · '}
                            <span>{formatRelativeActivity(traveler.updatedAtMs)}</span>
                          </p>
                        </div>
                        <ChevronRight className="w-4 h-4 text-[#94A3B8] shrink-0" />
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          onOpenTrekker(traveler.handle);
                          onClose();
                        }}
                        className="text-[11px] font-medium text-[#4F46E5] hover:underline whitespace-nowrap shrink-0 px-1.5 py-1 cursor-pointer"
                      >
                        @{traveler.handle}
                      </button>
                    </div>
                  ))}
                  {place.travelers.length > 4 && (
                    <p className="text-[11px] text-[#64748B] pl-1">
                      +{place.travelers.length - 4} more nearby travelers at this location
                    </p>
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        {hiddenCount > 0 && visiblePlaces.length > 0 && (
          <div className="px-5 py-2.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between text-xs">
            <span className="text-[#64748B]">
              {hiddenCount} dismissed {hiddenCount === 1 ? 'place' : 'places'} hidden
            </span>
            <button
              type="button"
              onClick={onRestoreDismissed}
              className="font-medium text-[#4F46E5] hover:underline cursor-pointer"
            >
              Restore
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

export function NearbyNotificationToast({
  places,
  onOpenPanel,
  onOpenTrekById,
  onDismiss,
}) {
  const capped = places.slice(0, MAX_NEARBY_PLACES);
  if (capped.length === 0) return null;

  const totalTravelers = capped.reduce((sum, p) => sum + p.travelers.length, 0);

  return (
    <aside
      role="status"
      aria-live="polite"
      aria-label="Nearby travelers notification"
      className="fixed bottom-[64px] md:bottom-5 left-3 right-3 md:left-auto md:right-5 md:w-[376px] z-40 bg-white border border-[#C7D2FE] rounded-2xl shadow-xl overflow-hidden"
    >
      <div className="px-4 py-3 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-center justify-between gap-2">
        <div className="min-w-0 flex items-center gap-2">
          <Bell className="w-4 h-4 text-[#4F46E5] shrink-0" />
          <p className="text-xs font-semibold text-[#0F172A] truncate">
            {totalTravelers} {totalTravelers === 1 ? 'Traveler' : 'Travelers'} Near{' '}
            {capped.length} {capped.length === 1 ? 'Place' : 'Places'}
          </p>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss nearby traveler notification"
          className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1FA] shrink-0 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="divide-y divide-[#E2E8F0]">
        {capped.map((place) => {
          const lead = place.travelers[0];
          const extra = place.travelers.length - 1;
          return (
            <button
              key={place.placeKey}
              type="button"
              onClick={() => {
                if (lead) {
                  onOpenTrekById(lead.trekId);
                } else {
                  onOpenPanel();
                }
                onDismiss();
              }}
              className="w-full px-4 py-2.5 text-left hover:bg-[#EEF2FF]/60 flex items-center justify-between gap-3 cursor-pointer trail-transition"
            >
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-[#0F172A] truncate">
                  {place.placeName}
                </p>
                <p className="text-[11px] text-[#475569] truncate">
                  <span className="font-mono tabular-nums text-[#4F46E5]">
                    {formatProximityDistance(place.distanceKm)}
                  </span>
                  {lead && (
                    <>
                      {' · '}
                      <span>
                        {lead.name}
                        {extra > 0 ? ` +${extra} more` : ''}
                      </span>
                    </>
                  )}
                </p>
              </div>
              <ChevronRight className="w-4 h-4 text-[#94A3B8] shrink-0" />
            </button>
          );
        })}
      </div>

      <div className="px-4 py-2 bg-[#F8FAFC] border-t border-[#E2E8F0] flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            onOpenPanel();
            onDismiss();
          }}
          className="text-xs font-medium text-[#4F46E5] hover:underline cursor-pointer"
        >
          View details
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="text-xs text-[#64748B] hover:text-[#0F172A] cursor-pointer"
        >
          Dismiss
        </button>
      </div>
    </aside>
  );
}

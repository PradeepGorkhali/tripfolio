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

export const SUPER_ADMIN_EMAIL = 'itpradeepadhikari@gmail.com';

export function isSuperAdminUser(email, emailVerified) {
  return Boolean(email && email.toLowerCase() === SUPER_ADMIN_EMAIL && emailVerified !== false);
}

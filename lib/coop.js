/**
 * Cooperative path reservation protocol.
 *
 * Chrome ignores `downloads.download({ filename })` from one extension while
 * another extension has an `onDeterminingFilename` listener. A cooperating
 * extension can therefore notify LocationDL of the exact relative path it is
 * about to use. LocationDL stores that path for a short time and suggests it
 * unchanged, so rules are bypassed for that download.
 *
 * This module is pure JavaScript (no chrome.* calls) so it can be unit-tested
 * in Node.js. The same URL-key and filename validation rules are mirrored in
 * the small sender helpers inside troninfo and sharepointmap.
 */

/** Message type accepted by LocationDL's runtime.onMessageExternal listener. */
export const COOP_MESSAGE_TYPE = 'locationdl:reserve-path';

/** How long a reservation stays valid before it is discarded. */
export const COOP_ENTRY_TTL_MS = 60_000;

/** URLs longer than this are represented by a hash instead of the full text. */
export const COOP_MAX_INLINE_URL_LENGTH = 4096;

/** Extensions allowed to reserve an exact path. Keep in sync with the manifest. */
export const COOP_EXTENSION_IDS = Object.freeze([
  'dkibcbailnnigdehoiknkogbigjeafph', // troninfo (TRON Study Exporter)
  'lpoadklapakmjamheidlopjchondfccb', // sharepointmap (SharePoint 快速访问 Map)
]);

export const COOP_EXTENSION_LABELS = Object.freeze({
  dkibcbailnnigdehoiknkogbigjeafph: 'troninfo',
  lpoadklapakmjamheidlopjchondfccb: 'sharepointmap',
});

const HASHED_URL_KEY = /^h:[0-9a-f]{16}:\d+$/;
const INVALID_SEGMENT_CHARS = /[<>:"|?*\u0000-\u001f\u007f]/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** True when `id` is one of the extensions documented in COOP_EXTENSION_IDS. */
export function isTrustedCoopSender(id) {
  return COOP_EXTENSION_IDS.includes(String(id ?? '').trim());
}

/**
 * Build a stable key for a download URL. Short URLs are stored verbatim:
 * blob URLs are short and uniquely identify one generated export. Very long
 * URLs (data: exports produced in a service worker) only store a hash.
 */
export function coopUrlKey(value) {
  const url = String(value ?? '').trim();
  if (!url) return '';
  if (url.length <= COOP_MAX_INLINE_URL_LENGTH) return `s:${url}`;
  return `h:${hashLongUrl(url)}:${url.length}`;
}

/**
 * Two independent 32-bit FNV-1a-style hashes rendered as 16 hex characters.
 * Senders mirror this function; the length is part of the key as an extra
 * guard against accidental collisions.
 */
function hashLongUrl(value) {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x85ebca6b) >>> 0;
  }
  return `${first.toString(16).padStart(8, '0')}${second
    .toString(16)
    .padStart(8, '0')}`;
}

/**
 * Validate and normalize a path relative to Chrome's Downloads folder.
 * Returns "" when the path is absolute, contains "..", or cannot be used
 * unchanged by Chrome. Backslashes are converted to forward slashes because
 * that is the separator accepted by FilenameSuggestion.
 */
export function normalizeCoopFilename(value) {
  const path = String(value ?? '').trim().replace(/\\/g, '/');
  if (!path) return '';
  if (path.startsWith('/') || /^[a-zA-Z]:/.test(path)) return '';
  if (CONTROL_CHARS.test(path)) return '';

  const segments = [];
  for (const rawSegment of path.split('/')) {
    if (!rawSegment || rawSegment === '.') continue;
    if (rawSegment === '..') return '';
    if (INVALID_SEGMENT_CHARS.test(rawSegment)) return '';
    if (/[. ]$/.test(rawSegment)) return '';
    if (rawSegment.length > 120) return '';
    segments.push(rawSegment);
  }

  if (!segments.length) return '';
  const normalized = segments.join('/');
  return normalized.length <= 900 ? normalized : '';
}

/** Normalize a FilenameSuggestion.conflictAction value. "" means "default". */
export function normalizeCoopConflictAction(value) {
  const action = String(value ?? '').trim().toLowerCase();
  return action === 'uniquify' || action === 'overwrite' || action === 'prompt'
    ? action
    : '';
}

/**
 * Validate a message from a trusted extension and build a reservation entry.
 * Returns null when the message cannot be used.
 */
export function createCoopEntry({
  filename,
  url,
  urlKey,
  conflictAction,
  senderId,
  now = Date.now(),
} = {}) {
  const safeFilename = normalizeCoopFilename(filename);
  if (!safeFilename) return null;

  const rawUrl = String(url ?? '').trim();
  let key = coopUrlKey(rawUrl);
  let longUrl = rawUrl.length > COOP_MAX_INLINE_URL_LENGTH;

  if (!key) {
    const suppliedKey = String(urlKey ?? '').trim();
    if (!HASHED_URL_KEY.test(suppliedKey)) return null;
    key = suppliedKey;
    longUrl = true;
  }

  return {
    filename: safeFilename,
    conflictAction: normalizeCoopConflictAction(conflictAction),
    urlKey: key,
    longUrl,
    senderId: String(senderId ?? '').trim(),
    createdAt: now,
    expiresAt: now + COOP_ENTRY_TTL_MS,
  };
}

/** True when an entry is missing, malformed or past its expiry time. */
export function isCoopEntryExpired(entry, now = Date.now()) {
  return (
    !entry ||
    typeof entry !== 'object' ||
    typeof entry.filename !== 'string' ||
    !entry.filename ||
    !Number.isFinite(entry.expiresAt) ||
    entry.expiresAt <= now
  );
}

/** Drop expired or malformed entries (returns a new array). */
export function pruneCoopEntries(entries, now = Date.now()) {
  if (!Array.isArray(entries)) return [];
  return entries.filter((entry) => !isCoopEntryExpired(entry, now));
}

/**
 * Find the reservation that belongs to a DownloadItem.
 *
 * Only an exact URL match is accepted. Chrome's GURL keeps the path of a
 * data: URL verbatim (it only escapes C0 controls), so hashing the long URL
 * is reliable and avoids matching an unrelated download by filename or time.
 *
 * @returns {{entry:object, remaining:object[]}|null}
 */
export function matchCoopEntry(entries, { url, finalUrl } = {}, now = Date.now()) {
  const valid = pruneCoopEntries(entries, now);
  if (!valid.length) return null;

  const keys = new Set([coopUrlKey(url), coopUrlKey(finalUrl)].filter(Boolean));
  for (const entry of valid) {
    if (keys.has(entry.urlKey)) {
      return {
        entry,
        remaining: valid.filter((candidate) => candidate !== entry),
      };
    }
  }

  return null;
}

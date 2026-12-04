/**
 * Detect downloads that belong to a browser extension.
 *
 * LocationDL must not rewrite downloads initiated by other extensions
 * (export buttons, "save as" actions, generated archives, etc.). Chrome
 * exposes the initiating extension on DownloadItem. For older/edge cases we
 * also inspect the URL, final URL and referrer for extension schemes.
 */

const EXTENSION_URL = /^(?:chrome-extension|moz-extension|safari-web-extension|ms-browser-extension):\/\//i;
const NESTED_EXTENSION_URL =
  /^(?:blob|filesystem):(?:chrome-extension|moz-extension|safari-web-extension|ms-browser-extension):/i;

/** True for chrome-extension://, moz-extension://, blob:chrome-extension://, etc. */
export function isExtensionUrl(value) {
  const url = String(value ?? '').trim();
  if (!url) return false;
  return EXTENSION_URL.test(url) || NESTED_EXTENSION_URL.test(url);
}

/**
 * True when a DownloadItem was initiated by any extension, including this one.
 * Such downloads must keep Chrome's original filename and location.
 *
 * @param {Partial<chrome.downloads.DownloadItem>|null|undefined} item
 * @returns {boolean}
 */
export function isExtensionInitiatedDownload(item) {
  if (!item || typeof item !== 'object') return false;

  if (item.byExtensionId || item.byExtensionName) return true;

  return (
    isExtensionUrl(item.url) ||
    isExtensionUrl(item.finalUrl) ||
    isExtensionUrl(item.referrer)
  );
}

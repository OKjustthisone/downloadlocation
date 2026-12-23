/**
 * Reveal a download in Chrome's file manager.
 *
 * `chrome.downloads.show(id)` accepts only the download id. Passing a callback
 * as a second argument throws "No matching signature", and the API has no
 * success callback, so verify the download record first and then call show()
 * with a single argument.
 */

/**
 * @param {Partial<typeof chrome.downloads>|null|undefined} downloads
 * @param {number} downloadId
 * @returns {Promise<void>}
 */
export async function revealDownload(downloads, downloadId) {
  if (!downloads || typeof downloads.show !== 'function') {
    throw new Error('Downloads API unavailable');
  }

  if (typeof downloads.search === 'function') {
    const items = await downloads.search({ id: downloadId });
    const item = Array.isArray(items) ? items[0] : null;
    if (!item || item.exists === false) {
      throw new Error('Download record not found or file is missing');
    }
  }

  downloads.show(downloadId);
}

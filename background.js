/**
 * LocationDL service worker.
 *
 * Chrome only allows an extension to suggest a path relative to the user's
 * default Downloads folder. The rule engine therefore produces subfolders,
 * never absolute paths.
 */

import {
  COOP_EXTENSION_LABELS,
  COOP_MESSAGE_TYPE,
  createCoopEntry,
  isTrustedCoopSender,
  matchCoopEntry,
  pruneCoopEntries,
} from './lib/coop.js';
import { isExtensionInitiatedDownload } from './lib/download-origin.js';
import {
  buildMatchInfo,
  buildSuggestedFilename,
  isRoutingActive,
  localDateKey,
  matchRules,
} from './lib/rules.js';
import {
  getSettings,
  seedStorage,
  STORAGE_KEYS,
} from './lib/store.js';

const HISTORY_LIMIT = 200;
const SUGGEST_TIMEOUT_MS = 3000;
const COOP_STORAGE_KEY = 'coopPending';
const COOP_MAX_ENTRIES = 50;

let settingsPromise = null;
let writeQueue = Promise.resolve();
let coopQueue = Promise.resolve();
let routingListenerActive = false;
let routingRefreshId = 0;

function getCachedSettings() {
  if (!settingsPromise) {
    settingsPromise = getSettings().catch((error) => {
      settingsPromise = null;
      throw error;
    });
  }
  return settingsPromise;
}

/**
 * Serialize pending-path read/modify/write operations. The service worker is
 * single-threaded, but storage.session access is asynchronous and a reserve
 * message can overlap with a filename event.
 */
function queueCoop(task) {
  const run = coopQueue.then(task, task);
  coopQueue = run.catch(() => {});
  return run;
}

async function readCoopEntries() {
  try {
    const data = await chrome.storage.session.get(COOP_STORAGE_KEY);
    return pruneCoopEntries(data[COOP_STORAGE_KEY], Date.now());
  } catch (error) {
    console.warn('[LocationDL] Could not read cooperative reservations', error);
    return [];
  }
}

async function writeCoopEntries(entries) {
  await chrome.storage.session.set({ [COOP_STORAGE_KEY]: entries });
}

/**
 * Store the exact relative path a cooperating extension is about to use.
 * The path is kept in storage.session so it survives a service-worker
 * restart between the acknowledgement and downloads.download().
 */
async function reserveCoopPath(message, senderId) {
  const settings = await getCachedSettings();
  if (!isRoutingActive(settings)) {
    // Close the (small) startup/settings-change window in which the listener
    // may still be registered after the user paused LocationDL.
    setRoutingListener(false);
    return { ok: false, reason: 'inactive' };
  }

  // Ensure the listener is registered before the sender calls
  // downloads.download(); otherwise the path would not be replayed.
  setRoutingListener(true);

  const entry = createCoopEntry({
    filename: message?.filename,
    url: message?.url,
    urlKey: message?.urlKey,
    conflictAction: message?.conflictAction,
    senderId,
  });
  if (!entry) return { ok: false, reason: 'invalid' };

  await queueCoop(async () => {
    const entries = await readCoopEntries();
    const next = entries.filter((existing) => existing.urlKey !== entry.urlKey);
    next.push(entry);
    await writeCoopEntries(next.slice(-COOP_MAX_ENTRIES));
  });

  return { ok: true, filename: entry.filename };
}

/** Consume the reservation that matches this DownloadItem, if any. */
async function takeCoopEntry(item) {
  return queueCoop(async () => {
    const entries = await readCoopEntries();
    const match = matchCoopEntry(
      entries,
      {
        url: item.url || '',
        finalUrl: item.finalUrl || '',
      },
      Date.now(),
    );
    if (!match) return null;

    try {
      await writeCoopEntries(match.remaining);
    } catch (error) {
      console.warn('[LocationDL] Could not clear cooperative reservation', error);
    }
    return match.entry;
  });
}

/** Record a cooperative download in the recent-history list. */
function recordCoopEntry(item, entry) {
  const info = buildMatchInfo({
    url: item.finalUrl || item.url || '',
    filename: entry.filename,
  });
  const sender = COOP_EXTENSION_LABELS[entry.senderId] || '协作扩展';

  queueRecord({
    id: item.id,
    ts: Date.now(),
    base: info.base,
    path: entry.filename,
    url: info.url,
    host: info.hostname,
    ruleId: '__coop',
    ruleName: `${sender} · 原路径`,
    folder: info.relativeDir,
    source: 'coop',
  });
}

/**
 * Keep the downloads listener registered only while LocationDL can actually
 * route something. When the extension is paused, or when there are no enabled
 * rules and no fallback folder, removing the listener lets other extensions
 * use downloads.download({ filename }) without Chrome's filename arbitration.
 */
function setRoutingListener(active) {
  if (active === routingListenerActive) return;

  if (active) {
    chrome.downloads.onDeterminingFilename.addListener(handleDeterminingFilename);
  } else {
    chrome.downloads.onDeterminingFilename.removeListener(handleDeterminingFilename);
  }
  routingListenerActive = active;
}

async function refreshRoutingListener() {
  const refreshId = ++routingRefreshId;
  try {
    const settings = await getCachedSettings();
    // A newer settings change may have started another refresh while this one
    // was reading storage. Only the latest result may change the listener.
    if (refreshId !== routingRefreshId) return;
    setRoutingListener(isRoutingActive(settings));
  } catch (error) {
    if (refreshId !== routingRefreshId) return;
    console.error('[LocationDL] Failed to update routing listener', error);
  }
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes[STORAGE_KEYS.settings]) {
    settingsPromise = null;
    void refreshRoutingListener();
  }
});

chrome.runtime.onInstalled.addListener((details) => {
  seedStorage()
    .then(async () => {
      settingsPromise = null;
      await refreshRoutingListener();

      if (details.reason === 'install') {
        try {
          await chrome.runtime.openOptionsPage();
        } catch (error) {
          console.warn('[LocationDL] Could not open options page', error);
        }
      }
    })
    .catch((error) => console.error('[LocationDL] Failed to initialize storage', error));
});

chrome.runtime.onStartup.addListener(() => {
  settingsPromise = null;
  void refreshRoutingListener();
});

/**
 * Decide where a download should go and build the history entry.
 * Returns { suggestion: null, entry: null } when Chrome's default is kept.
 */
async function routeDownload(item) {
  const settings = await getCachedSettings();
  const info = buildMatchInfo({
    url: item.finalUrl || item.url || '',
    referrer: item.referrer || '',
    filename: item.filename || '',
  });

  const result = matchRules(settings, info);
  if (result.source === 'disabled' || !result.folder) {
    return { suggestion: null, entry: null };
  }

  const suggestedPath = buildSuggestedFilename({
    filename: info.base,
    folder: result.folder,
    relativeDir: info.relativeDir,
    preserveSubdirs: settings.preserveSubdirs,
  });

  if (!suggestedPath || suggestedPath === info.base) {
    return { suggestion: null, entry: null };
  }

  return {
    suggestion: {
      filename: suggestedPath,
      conflictAction: 'uniquify',
    },
    entry: {
      id: item.id,
      ts: Date.now(),
      base: info.base,
      path: suggestedPath,
      url: info.url,
      host: info.hostname,
      ruleId: result.ruleId,
      ruleName: result.ruleName,
      folder: result.folder,
      source: result.source,
    },
  };
}

async function recordEntry(entry) {
  const data = await chrome.storage.local.get([
    STORAGE_KEYS.history,
    STORAGE_KEYS.stats,
  ]);

  const history = Array.isArray(data[STORAGE_KEYS.history])
    ? data[STORAGE_KEYS.history]
    : [];
  if (history.some((existing) => existing && existing.id === entry.id)) {
    return;
  }

  history.unshift(entry);
  const stats = data[STORAGE_KEYS.stats] && typeof data[STORAGE_KEYS.stats] === 'object'
    ? data[STORAGE_KEYS.stats]
    : {};
  const byRule = stats.byRule && typeof stats.byRule === 'object'
    ? { ...stats.byRule }
    : {};
  const statKey = entry.ruleId || '__fallback';
  byRule[statKey] = (Number(byRule[statKey]) || 0) + 1;
  const todayKey = localDateKey();
  const sameDay = stats.todayDate === todayKey;

  await chrome.storage.local.set({
    [STORAGE_KEYS.history]: history.slice(0, HISTORY_LIMIT),
    [STORAGE_KEYS.stats]: {
      total: (Number(stats.total) || 0) + 1,
      byRule,
      lastAt: entry.ts,
      today: sameDay ? (Number(stats.today) || 0) + 1 : 1,
      todayDate: todayKey,
    },
  });
}

function queueRecord(entry) {
  writeQueue = writeQueue
    .then(() => recordEntry(entry))
    .catch((error) => console.error('[LocationDL] Failed to record download', error));
}

function handleDeterminingFilename(item, suggest) {
  let settled = false;
  let timedOut = false;

  const finish = (suggestion) => {
    if (settled) return;
    settled = true;
    try {
      if (suggestion && suggestion.filename) {
        suggest(suggestion);
      } else {
        suggest();
      }
    } catch (error) {
      console.warn('[LocationDL] suggest() failed', error);
    }
  };

  const timer = setTimeout(() => {
    timedOut = true;
    finish();
  }, SUGGEST_TIMEOUT_MS);

  takeCoopEntry(item)
    .then((pending) => {
      if (timedOut) return;

      // A cooperating extension asked us to preserve this exact relative
      // path. Rules are bypassed so the export keeps its original location.
      if (pending) {
        clearTimeout(timer);
        finish({
          filename: pending.filename,
          ...(pending.conflictAction
            ? { conflictAction: pending.conflictAction }
            : {}),
        });
        recordCoopEntry(item, pending);
        return;
      }

      // Other extensions' export/download buttons must keep their own
      // filename and location. This also covers our own generated exports.
      // Calling suggest() without a suggestion abstains from filename
      // arbitration.
      if (isExtensionInitiatedDownload(item)) {
        clearTimeout(timer);
        finish();
        return;
      }

      return routeDownload(item).then(({ suggestion, entry }) => {
        clearTimeout(timer);
        if (timedOut) return;
        finish(suggestion);
        if (entry) queueRecord(entry);
      });
    })
    .catch((error) => {
      clearTimeout(timer);
      console.error('[LocationDL] Routing failed', error);
      finish();
    });

  // Required because suggest() is called asynchronously.
  return true;
}

/**
 * Cooperative path reservations from the two extensions that generate their
 * own export paths. The manifest's externally_connectable list restricts who
 * can reach this handler; the sender id is checked again here.
 */
chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== COOP_MESSAGE_TYPE) return false;

  const senderId = String(sender?.id || '');
  if (!isTrustedCoopSender(senderId)) {
    sendResponse({ ok: false, reason: 'untrusted' });
    return false;
  }

  reserveCoopPath(message, senderId)
    .then((result) => sendResponse(result))
    .catch((error) => {
      console.error('[LocationDL] Could not reserve cooperative path', error);
      sendResponse({ ok: false, reason: 'error' });
    });

  // Keep the message channel open for the asynchronous acknowledgement.
  return true;
});

// Register synchronously so a download that wakes the service worker can still
// be routed. refreshRoutingListener() removes the listener again as soon as it
// learns that LocationDL is paused or has no active rules.
setRoutingListener(true);
void refreshRoutingListener();

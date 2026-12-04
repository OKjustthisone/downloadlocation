import test from 'node:test';
import assert from 'node:assert/strict';

import { COOP_EXTENSION_IDS, COOP_MESSAGE_TYPE } from '../lib/coop.js';

const TRONINFO_ID = COOP_EXTENSION_IDS[0];

function createEvent() {
  const listeners = [];
  return {
    listeners,
    addListener(listener) {
      if (!listeners.includes(listener)) listeners.push(listener);
    },
    removeListener(listener) {
      const index = listeners.indexOf(listener);
      if (index >= 0) listeners.splice(index, 1);
    },
    hasListener(listener) {
      return listeners.includes(listener);
    },
  };
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function createStorageArea(initial = {}) {
  const data = clone(initial) || {};
  return {
    data,
    async get(keys) {
      if (keys === null || keys === undefined) return clone(data);
      const list = Array.isArray(keys) ? keys : [keys];
      const result = {};
      for (const key of list) {
        if (Object.prototype.hasOwnProperty.call(data, key)) {
          result[key] = clone(data[key]);
        }
      }
      return result;
    },
    async set(patch) {
      Object.assign(data, clone(patch) || {});
    },
  };
}

const localArea = createStorageArea({
  settings: {
    version: 1,
    enabled: true,
    fallbackFolder: '',
    preserveSubdirs: true,
    rules: [
      {
        id: 'pdf-rule',
        name: 'PDF 文件',
        type: 'extension',
        enabled: true,
        patterns: ['pdf'],
        target: 'PDF',
        matchMode: '',
        subdomains: false,
        includeReferrer: false,
        caseSensitive: false,
      },
    ],
  },
});
const sessionArea = createStorageArea();

const downloadsFilenameEvent = createEvent();
const messageExternalEvent = createEvent();

globalThis.chrome = {
  downloads: {
    onDeterminingFilename: downloadsFilenameEvent,
  },
  runtime: {
    id: 'pjjhobkbmpfpkialelbjnpjngfcpnnfm',
    onMessageExternal: messageExternalEvent,
    onInstalled: createEvent(),
    onStartup: createEvent(),
    async openOptionsPage() {},
  },
  storage: {
    local: localArea,
    session: sessionArea,
    onChanged: createEvent(),
  },
};

await import('../background.js');
await new Promise((resolve) => setTimeout(resolve, 0));

function reserve(message, senderId = TRONINFO_ID) {
  return new Promise((resolve) => {
    const listener = messageExternalEvent.listeners[0];
    assert.ok(listener, 'external message listener should be registered');
    const handled = listener(message, { id: senderId }, resolve);
    if (!handled) resolve(undefined);
  });
}

function fireFilename(item) {
  return new Promise((resolve) => {
    const listener = downloadsFilenameEvent.listeners[0];
    assert.ok(listener, 'filename listener should be registered');
    const suggest = (suggestion) => resolve(suggestion ?? null);
    const handled = listener(item, suggest);
    if (!handled) resolve(null);
  });
}

test('a reserved path is suggested unchanged and then consumed', async () => {
  const url = 'blob:chrome-extension://abcdef/1111';
  const filename = 'my app/invivotracker/TRON_STUDY.JSON';

  const response = await reserve({
    type: COOP_MESSAGE_TYPE,
    filename,
    url,
    conflictAction: 'overwrite',
  });
  assert.deepEqual(response, { ok: true, filename });

  const suggestion = await fireFilename({ id: 11, url, filename: '' });
  assert.deepEqual(suggestion, { filename, conflictAction: 'overwrite' });

  const second = await fireFilename({ id: 12, url, filename: '' });
  assert.equal(second, null, 'reservation must only be used once');
});

test('invalid paths and untrusted senders are rejected', async () => {
  const invalid = await reserve({
    type: COOP_MESSAGE_TYPE,
    filename: '../outside.json',
    url: 'blob:chrome-extension://abcdef/2222',
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.reason, 'invalid');

  const untrusted = await reserve(
    {
      type: COOP_MESSAGE_TYPE,
      filename: 'safe.json',
      url: 'blob:chrome-extension://abcdef/3333',
    },
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  );
  assert.equal(untrusted.ok, false);
  assert.equal(untrusted.reason, 'untrusted');
});

test('a normal download still follows its rule', async () => {
  const suggestion = await fireFilename({
    id: 21,
    url: 'https://example.com/report.pdf',
    filename: 'report.pdf',
  });
  assert.deepEqual(suggestion, {
    filename: 'PDF/report.pdf',
    conflictAction: 'uniquify',
  });
});

test('an extension-initiated export keeps its original filename and path', async () => {
  const suggestion = await fireFilename({
    id: 22,
    byExtensionId: TRONINFO_ID,
    url: 'blob:chrome-extension://abcdef/export',
    filename: 'report.pdf',
  });
  assert.equal(suggestion, null);
});

test('cooperative history is recorded separately from rules', async () => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  const history = localArea.data.history || [];
  const coop = history.find((entry) => entry && entry.source === 'coop');
  assert.ok(coop, 'coop download should be in history');
  assert.equal(coop.path, 'my app/invivotracker/TRON_STUDY.JSON');
  assert.equal(coop.ruleId, '__coop');
});

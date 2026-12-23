import test from 'node:test';
import assert from 'node:assert/strict';

import { revealDownload } from '../lib/download-reveal.js';

test('revealDownload rejects when the downloads API is unavailable', async () => {
  await assert.rejects(() => revealDownload(null, 1), /Downloads API unavailable/);
});

test('revealDownload rejects when the download record is missing', async () => {
  const showCalls = [];
  const downloads = {
    search: async () => [],
    show: (...args) => showCalls.push(args),
  };

  await assert.rejects(() => revealDownload(downloads, 42), /not found/);
  assert.deepEqual(showCalls, []);
});

test('revealDownload rejects when the file no longer exists', async () => {
  const showCalls = [];
  const downloads = {
    search: async () => [{ id: 7, exists: false }],
    show: (...args) => showCalls.push(args),
  };

  await assert.rejects(() => revealDownload(downloads, 7), /missing/);
  assert.deepEqual(showCalls, []);
});

test('revealDownload calls chrome.downloads.show with only the download id', async () => {
  const showCalls = [];
  const downloads = {
    // Chrome throws "No matching signature" when a second callback argument
    // is passed to downloads.show(), so mimic its one-argument signature.
    show(...args) {
      if (args.length !== 1) {
        throw new TypeError('Error in invocation of downloads.show(integer downloadId): No matching signature.');
      }
      showCalls.push(args);
    },
    search: async ({ id }) => [{ id, exists: true, state: 'complete' }],
  };

  await revealDownload(downloads, 7);
  assert.deepEqual(showCalls, [[7]]);
});

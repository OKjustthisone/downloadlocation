import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COOP_ENTRY_TTL_MS,
  COOP_EXTENSION_IDS,
  COOP_MAX_INLINE_URL_LENGTH,
  createCoopEntry,
  coopUrlKey,
  isTrustedCoopSender,
  matchCoopEntry,
  normalizeCoopConflictAction,
  normalizeCoopFilename,
  pruneCoopEntries,
} from '../lib/coop.js';

const TRONINFO_ID = 'dkibcbailnnigdehoiknkogbigjeafph';

test('coopUrlKey keeps short URLs verbatim', () => {
  const url = 'blob:chrome-extension://abcdef/7b9c8f20-0000-4000-8000-000000000000';
  assert.equal(coopUrlKey(url), `s:${url}`);
  assert.equal(coopUrlKey(''), '');
  assert.equal(coopUrlKey(undefined), '');
});

test('coopUrlKey hashes long URLs deterministically', () => {
  const url = `data:application/json;charset=utf-8,${'x'.repeat(COOP_MAX_INLINE_URL_LENGTH)}`;
  const key = coopUrlKey(url);
  assert.match(key, /^h:[0-9a-f]{16}:\d+$/);
  assert.equal(key, coopUrlKey(url));
  assert.equal(key.endsWith(`:${url.length}`), true);
  assert.notEqual(key, coopUrlKey(`${url}y`));
});

test('normalizeCoopFilename converts backslashes and preserves case/spaces', () => {
  assert.equal(
    normalizeCoopFilename('my app\\sharepointmap\\exported_cache.json'),
    'my app/sharepointmap/exported_cache.json',
  );
  assert.equal(
    normalizeCoopFilename('my app/invivotracker/TRON_STUDY.JSON'),
    'my app/invivotracker/TRON_STUDY.JSON',
  );
  assert.equal(normalizeCoopFilename('./my app//file name.PDF'), 'my app/file name.PDF');
  assert.equal(normalizeCoopFilename('报告/2026 年 12 月.pdf'), '报告/2026 年 12 月.pdf');
});

test('normalizeCoopFilename rejects absolute paths and traversal', () => {
  assert.equal(normalizeCoopFilename(''), '');
  assert.equal(normalizeCoopFilename('/tmp/file.txt'), '');
  assert.equal(normalizeCoopFilename('\\tmp\\file.txt'), '');
  assert.equal(normalizeCoopFilename('C:\\Users\\file.txt'), '');
  assert.equal(normalizeCoopFilename('C:/Users/file.txt'), '');
  assert.equal(normalizeCoopFilename('../file.txt'), '');
  assert.equal(normalizeCoopFilename('folder/../../file.txt'), '');
  assert.equal(normalizeCoopFilename('folder/.. /file.txt'), '');
});

test('normalizeCoopFilename rejects characters Chrome cannot preserve', () => {
  assert.equal(normalizeCoopFilename('folder/file?.txt'), '');
  assert.equal(normalizeCoopFilename('folder/file*.txt'), '');
  assert.equal(normalizeCoopFilename('folder/file:name.txt'), '');
  assert.equal(normalizeCoopFilename('folder/file\u0000.txt'), '');
  assert.equal(normalizeCoopFilename('folder/trailing.'), '');
  // Outer whitespace is trimmed; a trailing space inside the path is removed
  // with it, which matches what Chrome would keep on disk.
  assert.equal(normalizeCoopFilename('folder/trailing '), 'folder/trailing');
  assert.equal(normalizeCoopFilename('folder/trail ing.txt'), 'folder/trail ing.txt');
});

test('normalizeCoopConflictAction accepts only Chrome values', () => {
  assert.equal(normalizeCoopConflictAction('overwrite'), 'overwrite');
  assert.equal(normalizeCoopConflictAction('UNIQUIFY'), 'uniquify');
  assert.equal(normalizeCoopConflictAction('prompt'), 'prompt');
  assert.equal(normalizeCoopConflictAction(''), '');
  assert.equal(normalizeCoopConflictAction('replace'), '');
  assert.equal(normalizeCoopConflictAction(undefined), '');
});

test('createCoopEntry builds a short-lived reservation', () => {
  const now = 1_000_000;
  const entry = createCoopEntry({
    filename: 'my app/invivotracker/TRON_STUDY.JSON',
    url: 'blob:chrome-extension://abcdef/1234',
    conflictAction: 'overwrite',
    senderId: TRONINFO_ID,
    now,
  });

  assert.ok(entry);
  assert.equal(entry.filename, 'my app/invivotracker/TRON_STUDY.JSON');
  assert.equal(entry.conflictAction, 'overwrite');
  assert.equal(entry.urlKey, 's:blob:chrome-extension://abcdef/1234');
  assert.equal(entry.longUrl, false);
  assert.equal(entry.senderId, TRONINFO_ID);
  assert.equal(entry.createdAt, now);
  assert.equal(entry.expiresAt, now + COOP_ENTRY_TTL_MS);
});

test('createCoopEntry accepts a hashed key when the URL is too long to send', () => {
  const url = `data:application/json,${'y'.repeat(5000)}`;
  const entry = createCoopEntry({
    filename: 'my app/sharepointmap/exported_cache.json',
    urlKey: coopUrlKey(url),
    conflictAction: 'overwrite',
    senderId: COOP_EXTENSION_IDS[1],
  });

  assert.ok(entry);
  assert.equal(entry.urlKey, coopUrlKey(url));
  assert.equal(entry.longUrl, true);
});

test('createCoopEntry rejects invalid paths and keys', () => {
  assert.equal(createCoopEntry({ filename: '../file.txt', url: 'https://example.com/a' }), null);
  assert.equal(createCoopEntry({ filename: 'file.txt' }), null);
  assert.equal(
    createCoopEntry({ filename: 'file.txt', urlKey: 's:not-a-hashed-key' }),
    null,
  );
});

test('isTrustedCoopSender only accepts known extension IDs', () => {
  for (const id of COOP_EXTENSION_IDS) assert.equal(isTrustedCoopSender(id), true);
  assert.equal(isTrustedCoopSender(''), false);
  assert.equal(isTrustedCoopSender('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), false);
  assert.equal(isTrustedCoopSender(undefined), false);
});

test('pruneCoopEntries removes expired and malformed entries', () => {
  const now = 10_000;
  const valid = {
    filename: 'file.txt',
    urlKey: 's:https://example.com/file.txt',
    createdAt: now - 1,
    expiresAt: now + 1,
  };
  const expired = { ...valid, expiresAt: now };
  assert.deepEqual(pruneCoopEntries([valid, expired], now), [valid]);
  assert.deepEqual(pruneCoopEntries([null, {}, 'x', valid], now), [valid]);
  assert.deepEqual(pruneCoopEntries(null, now), []);
});

test('matchCoopEntry prefers an exact URL match', () => {
  const now = 20_000;
  const url = 'blob:chrome-extension://abcdef/1234';
  const entry = createCoopEntry({
    filename: 'my app/invivotracker/TRON_STUDY.JSON',
    url,
    conflictAction: 'overwrite',
    senderId: TRONINFO_ID,
    now,
  });
  const other = createCoopEntry({
    filename: 'other.json',
    url: 'blob:chrome-extension://abcdef/9999',
    senderId: TRONINFO_ID,
    now,
  });

  const match = matchCoopEntry([other, entry], { url }, now + 1);
  assert.ok(match);
  assert.equal(match.entry, entry);
  assert.deepEqual(match.remaining, [other]);
});

test('matchCoopEntry also checks finalUrl', () => {
  const now = 30_000;
  const entry = createCoopEntry({
    filename: 'folder/report.pdf',
    url: 'https://example.com/report.pdf',
    senderId: TRONINFO_ID,
    now,
  });
  const match = matchCoopEntry(
    [entry],
    { url: 'https://example.com/start', finalUrl: 'https://example.com/report.pdf' },
    now,
  );
  assert.ok(match);
  assert.equal(match.entry, entry);
});

test('matchCoopEntry ignores expired reservations', () => {
  const now = 40_000;
  const entry = createCoopEntry({
    filename: 'folder/report.pdf',
    url: 'https://example.com/report.pdf',
    senderId: TRONINFO_ID,
    now,
  });
  assert.equal(
    matchCoopEntry([entry], { url: 'https://example.com/report.pdf' }, now + COOP_ENTRY_TTL_MS),
    null,
  );
});

test('matchCoopEntry matches a hashed long URL exactly', () => {
  const now = 50_000;
  const dataUrl = `data:application/json;charset=utf-8,${'z'.repeat(5000)}`;
  const entry = createCoopEntry({
    filename: 'my app/sharepointmap/exported_cache.json',
    urlKey: coopUrlKey(dataUrl),
    conflictAction: 'overwrite',
    senderId: COOP_EXTENSION_IDS[1],
    now,
  });

  const match = matchCoopEntry([entry], { url: dataUrl }, now + 1000);
  assert.ok(match);
  assert.equal(match.entry, entry);
});

test('matchCoopEntry does not match a different long URL', () => {
  const now = 60_000;
  const dataUrl = `data:application/json,${'z'.repeat(5000)}`;
  const entry = createCoopEntry({
    filename: 'folder/report.pdf',
    urlKey: coopUrlKey(dataUrl),
    senderId: COOP_EXTENSION_IDS[1],
    now,
  });
  assert.equal(
    matchCoopEntry([entry], { url: `${dataUrl}y` }, now + 1000),
    null,
  );
});

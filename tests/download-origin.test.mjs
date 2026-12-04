import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isExtensionInitiatedDownload,
  isExtensionUrl,
} from '../lib/download-origin.js';

test('isExtensionUrl recognizes extension pages and nested URLs', () => {
  assert.equal(isExtensionUrl('chrome-extension://abcdef/options.html'), true);
  assert.equal(isExtensionUrl('moz-extension://abcdef/popup.html'), true);
  assert.equal(isExtensionUrl('safari-web-extension://abcdef/page.html'), true);
  assert.equal(isExtensionUrl('ms-browser-extension://abcdef/page.html'), true);
  assert.equal(
    isExtensionUrl('blob:chrome-extension://abcdef/7b9c8f20-0000-4000-8000-000000000000'),
    true,
  );
  assert.equal(
    isExtensionUrl('filesystem:chrome-extension://abcdef/temporary/file.txt'),
    true,
  );
  assert.equal(isExtensionUrl('blob:https://example.com/7b9c8f20-0000-4000-8000-000000000000'), false);
  assert.equal(isExtensionUrl('https://example.com/chrome-extension://fake'), false);
  assert.equal(isExtensionUrl('data:text/plain,hello'), false);
  assert.equal(isExtensionUrl(''), false);
});

test('downloads initiated by an extension are detected by id or name', () => {
  assert.equal(isExtensionInitiatedDownload({ byExtensionId: 'abcdef' }), true);
  assert.equal(isExtensionInitiatedDownload({ byExtensionName: 'Some Exporter' }), true);
  assert.equal(
    isExtensionInitiatedDownload({
      byExtensionId: 'abcdef',
      url: 'https://example.com/report.csv',
      referrer: 'https://example.com/',
    }),
    true,
  );
});

test('extension URLs and extension-page referrers are detected', () => {
  assert.equal(
    isExtensionInitiatedDownload({ url: 'chrome-extension://abcdef/export.html' }),
    true,
  );
  assert.equal(
    isExtensionInitiatedDownload({ finalUrl: 'chrome-extension://abcdef/export.html' }),
    true,
  );
  assert.equal(
    isExtensionInitiatedDownload({ referrer: 'chrome-extension://abcdef/options.html' }),
    true,
  );
  assert.equal(
    isExtensionInitiatedDownload({
      url: 'blob:chrome-extension://abcdef/7b9c8f20-0000-4000-8000-000000000000',
    }),
    true,
  );
});

test('normal browser downloads are not treated as extension downloads', () => {
  assert.equal(
    isExtensionInitiatedDownload({
      id: 1,
      url: 'https://example.com/report.pdf',
      finalUrl: 'https://cdn.example.com/report.pdf',
      referrer: 'https://example.com/page',
    }),
    false,
  );
  assert.equal(
    isExtensionInitiatedDownload({
      url: 'blob:https://example.com/7b9c8f20-0000-4000-8000-000000000000',
      referrer: 'https://example.com/page',
    }),
    false,
  );
  assert.equal(
    isExtensionInitiatedDownload({
      url: 'data:text/csv,a,b',
    }),
    false,
  );
  assert.equal(isExtensionInitiatedDownload({}), false);
  assert.equal(isExtensionInitiatedDownload(null), false);
  assert.equal(isExtensionInitiatedDownload(undefined), false);
});

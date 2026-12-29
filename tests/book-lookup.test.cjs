const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { normalizeIsbn } = require('../assets/js/isbn.js');

function loadLookup({ fetch, apiKey = '' }) {
  const timers = [];
  const context = vm.createContext({
    window: { LIBRARY_CONFIG: { apiKey } },
    normalizeIsbn,
    fetch,
    AbortController: class { abort() { this.aborted = true; } },
    setTimeout: (fn, delay) => { timers.push({ fn, delay }); return timers.length; },
    clearTimeout: () => {},
    console
  });
  const source = fs.readFileSync(path.join(__dirname, '../assets/js/book-lookup.js'), 'utf8');
  const bookLookup = vm.runInContext(source + '\nbookLookup;', context);
  return { bookLookup, timers };
}

test('a lookup timeout is reported as unavailable rather than no match', async () => {
  const { bookLookup, timers } = loadLookup({
    fetch: () => new Promise(() => {}),
    // The AbortController in the loader does not expose the signal, so track the
    // race timer instead: it must abort and reject with the unavailable message.
  });
  const pending = bookLookup.lookupBookMetadata('9780306406157');
  await new Promise(resolve => setImmediate(resolve));
  const timeout = timers.find(timer => timer.delay === 5000);
  assert.ok(timeout, 'the lookup has a five second timer');
  timeout.fn();
  await assert.rejects(pending, /Book lookup unavailable\. Enter details manually\./);
});

test('a Google failure with no Open Library match is unavailable, not no match', async () => {
  const { bookLookup } = loadLookup({
    apiKey: 'key',
    fetch: async url => {
      if (url.includes('googleapis.com/books')) throw new Error('offline');
      return { ok: true, json: async () => ({}) };
    }
  });
  await assert.rejects(bookLookup.lookupBookMetadata('9780306406157'), /Book lookup unavailable/);
});

test('two successful providers with no match return no metadata', async () => {
  const { bookLookup } = loadLookup({
    apiKey: 'key',
    fetch: async () => ({ ok: true, json: async () => ({ items: [] }) })
  });
  const result = await bookLookup.lookupBookMetadata('9780306406157');
  assert.equal(result.metadata, null);
});

test('Open Library details resolve before the lookup result is returned', async () => {
  const { bookLookup } = loadLookup({
    apiKey: 'key',
    fetch: async url => {
      if (url.includes('googleapis.com/books')) return { ok: true, json: async () => ({ items: [] }) };
      if (url.includes('/books/OL123M')) return { ok: true, json: async () => ({ series: ['A series'], works: [{ key: '/works/OL12W' }] }) };
      if (url.includes('/works/OL12W')) return { ok: true, json: async () => ({ description: 'A description' }) };
      return { ok: true, json: async () => ({ 'ISBN:9780306406157': { title: 'Title', authors: [{ name: 'Author' }], url: 'https://openlibrary.org/books/OL123M/Title' } }) };
    }
  });
  const result = await bookLookup.lookupBookMetadata('9780306406157');
  assert.equal(result.metadata.series_name, 'A series');
  assert.equal(result.metadata.description, 'A description');
});

test('lookup extracts only explicitly credited illustrators from the matching edition', async () => {
  const { bookLookup } = loadLookup({
    apiKey: 'key',
    fetch: async url => ({
      ok: true,
      json: async () => url.includes('googleapis.com/books') ? {
        items: [{ volumeInfo: { title: 'Title', authors: ['Author'], industryIdentifiers: [{ identifier: '9780306406157' }] } }]
      } : url.includes('/books/OL123M') ? {
        contributors: [
          { role: 'Illustrator', name: 'Artist One' },
          { role: ' illustrator ', name: ' Artist Two ' },
          { role: 'Illustrator', name: 'Artist One' },
          { role: 'Translator', name: 'Translator' },
          { role: 'Illustrator', name: '' }
        ]
      } : { 'ISBN:9780306406157': { title: 'Title', url: 'https://openlibrary.org/books/OL123M/Title' } }
    })
  });
  const result = await bookLookup.lookupBookMetadata('9780306406157');
  assert.equal(result.metadata.illustrator, 'Artist One, Artist Two');
  assert.equal(result.fieldSources.illustrator, 'Open Library');
  assert.equal(result.metadata.author, 'Author');
});

test('lookup does not guess the illustrator from unlabelled names', async () => {
  const { bookLookup } = loadLookup({
    apiKey: 'key',
    fetch: async url => ({
      ok: true,
      json: async () => url.includes('googleapis.com/books') ? {
        items: [{ volumeInfo: { title: 'Title', authors: ['Author', 'Another name'], industryIdentifiers: [{ identifier: '9780306406157' }] } }]
      } : {}
    })
  });
  const result = await bookLookup.lookupBookMetadata('9780306406157');
  assert.equal(result.metadata.illustrator || '', '');
  assert.equal(result.fieldSources.illustrator, undefined);
});

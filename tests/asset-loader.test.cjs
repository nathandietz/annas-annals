const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const vm = require('node:vm');

const html = readFileSync(join(__dirname, '../index.html'), 'utf8');
const loader = html.match(/<script id="asset-loader">([\s\S]*?)<\/script>/)[1];
const template = html.match(/<template id="app-assets">([\s\S]*?)<\/template>/)[1];
const key = 'annas-annals-asset-version';
const assets = [...template.matchAll(/<(script|link)\b([^>]+)>/g)].map(([, tag, attributes]) => ({
  tag,
  path: attributes.match(/(?:href|src)="([^"]+)"/)[1],
  async: /\basync\b/.test(attributes),
  defer: /\bdefer\b/.test(attributes)
}));

function loadPage(href, storage, now) {
  const inserted = [];
  const rootAttributes = new Set(['data-app-loading', 'data-css-loading']);
  const events = () => ({ handlers: {}, addEventListener(name, fn) { this.handlers[name] = fn; } });
  let ready;
  const source = (asset) => ({
    cloneNode: () => ({ tag: asset.tag, rel: 'stylesheet', setAttribute() {}, ...events() }),
    getAttribute: () => asset.path,
    hasAttribute: name => Boolean(asset[name])
  });
  const document = {
    baseURI: href,
    documentElement: { setAttribute: name => rootAttributes.add(name), removeAttribute: name => rootAttributes.delete(name) },
    getElementById: () => ({ content: {
      querySelectorAll: selector => assets.filter(asset => selector === 'link' ? asset.tag === 'link' : asset.tag === 'script' && asset[selector.includes('async') ? 'async' : 'defer']).map(source)
    } }),
    head: { append: element => inserted.push(element) },
    createElement: tag => ({ tag, ...events() }),
    addEventListener: (event, callback) => {
      assert.equal(event, 'DOMContentLoaded');
      ready = callback;
    }
  };
  vm.runInNewContext(loader, { URL, location: { href }, document, localStorage: storage, Date: { now: () => now } });
  assert.deepEqual(inserted.map(asset => asset.tag), ['link', 'script'], 'stylesheet and async scanner start immediately');
  ready();
  return { inserted, rootAttributes };
}

function assertVersion({ inserted }, version) {
  assert.equal(inserted.length, assets.length);
  for (let index = 0; index < assets.length; index++) {
    const asset = assets[index];
    const element = inserted[index];
    const url = new URL(element.href || element.src);
    assert.equal(url.pathname, '/annals/' + asset.path);
    assert.equal(url.searchParams.get('v'), version);
    if (asset.tag === 'script') assert.equal(element.async, asset.async);
  }
}

test('Update app loads all local JS and CSS with its fresh timestamp, preserving order and the version across reloads', () => {
  const data = new Map();
  const storage = { getItem: name => data.get(name), setItem: (name, value) => data.set(name, value) };
  const base = 'https://example.com/annals/';
  assertVersion(loadPage(base, storage, 100), '100');
  assertVersion(loadPage(base + '?_update=200', storage, 201), '200');
  assert.equal(data.get(key), '200');
  assertVersion(loadPage(base, storage, 300), '200');
  assertVersion(loadPage(base + '?_update=400', storage, 401), '400');
  assertVersion(loadPage(base, storage, 500), '400');
});

test('asset loader still refreshes when browser storage is unavailable', () => {
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assertVersion(loadPage('https://example.com/annals/?_update=900', blocked, 901), '900');
  assertVersion(loadPage('https://example.com/annals/', blocked, 902), '902');
});

test('startup stays hidden until CSS has loaded and reports a required asset failure', () => {
  const storage = { getItem() {}, setItem() {} };
  const { inserted, rootAttributes } = loadPage('https://example.com/annals/?_update=100', storage, 100);
  assert.ok(rootAttributes.has('data-css-loading'));
  assert.ok(rootAttributes.has('data-app-loading'));
  inserted[0].handlers.load();
  assert.equal(rootAttributes.has('data-css-loading'), false);
  assert.equal(rootAttributes.has('data-app-loading'), true, 'stylesheet readiness alone must not reveal unfinished app');
  inserted.at(-1).handlers.error();
  assert.ok(rootAttributes.has('data-app-load-error'));
  assert.match(html, /html\[data-app-loading\] #app-page,[\s\S]*?visibility: hidden/);
});

test('the asset loader is explicitly permitted by CSP without allowing arbitrary inline scripts', () => {
  const hash = createHash('sha256').update(loader).digest('base64');
  const csp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)[1];
  const scriptPolicy = csp.split(';').find(part => part.trim().startsWith('script-src '));
  assert.ok(scriptPolicy.includes(`'sha256-${hash}'`));
  assert.equal(scriptPolicy.includes("'unsafe-inline'"), false);
});

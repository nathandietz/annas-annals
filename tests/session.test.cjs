const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { hasPageElement, installTemplates } = require('./helpers/templates.cjs');
const headers = ['id','isbn','title','author','language','notes','created_at','publisher','publication_year','shelf_location','category','description','series_name','volume_number','pages','updated_at','illustrator'];
function storage(initial = {}) { const data = new Map(Object.entries(initial)); return { getItem: k => data.get(k) ?? null, setItem: (k,v) => data.set(k,String(v)), removeItem: k => data.delete(k) }; }
async function openWindow(shared, responseStatus = 200, mobile = false, editable = true, { tabStorage = storage(), permissionReady, now = Date.now, refreshDelay = queueMicrotask, standalone = false, navigatorStandalone = false, userAgent = '', cameraPermissions, accountEmail, google, gapi, bookRows = [], invalidSheet, visualViewport, catalogHeaders = headers, createdSheet = 'created-sheet', createdTitle = 'New library', catalogGate, assetGate, loanSheetFor = () => false, displaySheet, locationHref = 'https://example.com/annals/?view=library' } = {}) {
  const elements = {}, handlers = {}, requests = [], scanners = [], timers = [], created = [], blobs = [], historyCalls = [];
  const document = { getElementById: id => el(id), createElement: tag => { const link = { tagName: tag, textContent: '', href: '', download: '', setAttribute() {}, addEventListener() {}, append() {}, click() { link.clicked = true; } }; created.push(link); return link; }, addEventListener: (type, fn) => { handlers['document:' + type] = fn; } };
  const el = id => elements[id] ||= { hidden: false, value: '', textContent: '', children: [], classList: { values: new Set(), toggle(name, force) { if (force) this.values.add(name); else this.values.delete(name); }, remove(name) { this.values.delete(name); }, add(name) { this.values.add(name); }, contains(name) { return this.values.has(name); } }, addEventListener(type, fn) { handlers[id + ':' + type] = type === 'click'
    ? (event = { button: 0, preventDefault() {} }) => fn(event)
    : fn; }, style: { setProperty(name, value) { this[name] = value; } }, attributes: {}, setAttribute(name, value) { this.attributes[name] = value; }, removeAttribute(name) { delete this.attributes[name]; }, append(...children) { for (const child of children) child.parent = this; this.children.push(...children); }, replaceChildren(...children) { this.children = []; this.append(...children); } };
  installTemplates(el);
  document.documentElement = el('html');
  document.documentElement.setAttribute('data-app-loading', '');
  el('check-result').hidden = true;
  let navigatedTo;
  const location = { href: locationHref, replace: value => { navigatedTo = value; } };
  const history = {
    pushState: (_state, _title, href) => { location.href = href; },
    replaceState: (...args) => { historyCalls.push(args); location.href = args[2]; }
  };
  const window = { removeEventListener() {}, LIBRARY_CONFIG: {}, innerHeight: 874, location, history, navigator: {}, matchMedia: query => ({ matches: query === '(display-mode: standalone)' ? standalone : mobile }), addEventListener: (type, fn) => { handlers['window:' + type] = fn; } };
  window.visualViewport = visualViewport;
  window.navigator.standalone = navigatorStandalone;
  window.navigator.userAgent = userAgent;
  window.navigator.permissions = cameraPermissions;
  const TestURL = class extends URL { static createObjectURL(value) { blobs.push(value); return URL.createObjectURL(value); } static revokeObjectURL(value) { URL.revokeObjectURL(value); } };
  let generatedId = 0;
  const context = vm.createContext({ URL: TestURL, Blob, crypto: { randomUUID: () => 'generated-' + (++generatedId) }, Date: class extends Date { static now() { return now(); } }, document, window, localStorage: shared, sessionStorage: tabStorage, findDuplicateGroups: () => [], normalizeIsbn: require('../assets/js/isbn.js').normalizeIsbn, matchBook: () => ({kind:'exact', books:[]}), createLibraryScanner: () => { const scanner = { stops: 0, start: async (callback, onStatus) => { scanner.decoded = callback; onStatus?.('Starting camera…'); onStatus?.('Keep the entire barcode in view, including blank space at both ends. Hold steady in good light.'); }, scanFile: async () => null, hold: duration => { scanner.holdDuration = duration; }, stop: async () => { scanner.stops++; } }; scanners.push(scanner); return scanner; }, setTimeout: (fn, delay) => delay === 1000 ? refreshDelay(fn) : timers.push(Object.assign(fn, { delay })) - 1, clearTimeout: id => { if (id !== undefined) timers[id] = () => {}; }, fetch: async (url, options) => { requests.push({url, options}); if (displaySheet) {
    if (url.includes("Settings") && url.includes("valueRenderOption=FORMULA")) {
      await displaySheet.readGate;
      return { ok: true, status: 200, json: async () => ({ values: [[displaySheet.value]] }) };
    }
    if (url.endsWith(":batchUpdate") && options?.method === "POST") {
      const { requests: changes } = JSON.parse(options.body);
      const add = changes.find(change => change.addSheet);
      const write = changes.find(change => change.updateCells).updateCells;
      if (add) {
        assert.equal(add.addSheet.properties.title, 'Settings');
        assert.equal(displaySheet.value, undefined, 'only create a Settings tab once');
        displaySheet.id = add.addSheet.properties.sheetId;
      }
      assert.equal(write.start.sheetId, displaySheet.id);
      displaySheet.value = write.rows[0].values[0].userEnteredValue.stringValue;
      return { ok: true, status: 200, json: async () => ({}) };
    }
  } if (assetGate && (url.includes('_update=') || url.includes('?v='))) await assetGate; if (url.includes('capabilities(canEdit)') && permissionReady) await permissionReady; if (catalogGate && url.includes('/spreadsheets/' + createdSheet + '/values/')) await catalogGate; const status = typeof responseStatus === 'function' ? responseStatus(url, options) : responseStatus; const creating = options?.method === 'POST' && url.endsWith('/v4/spreadsheets'); return { ok: status === 200, status, arrayBuffer: async () => new ArrayBuffer(0), json: async () => creating ? { spreadsheetId: createdSheet, properties: { title: createdTitle } } : url.includes('/drive/v3/about?') ? { user: { emailAddress: accountEmail } } : url.includes('capabilities(canEdit)') ? { capabilities: { canEdit: editable } } : (url.includes('fields=properties') || url.includes('fields=sheets(properties(sheetId,title))')) ? { properties: {title: url.includes('/spreadsheets/' + createdSheet + '/') ? createdTitle : 'My library'}, sheets: [{properties: {title:'Books', gridProperties:{frozenRowCount:1},sheetId:0}}, ...(displaySheet?.value === undefined ? [] : [{properties:{title:'Settings',sheetId:displaySheet.id}}]), ...(loanSheetFor(url) ? [{properties:{title:'Loans',sheetId:0}}] : [])] } : { values: invalidSheet && url.includes('/spreadsheets/' + invalidSheet + '/') ? [['Title']] : [catalogHeaders, ...bookRows] } }; }, console });
  const lending = { states: [], state: null, actions: null, reads: [], resets: 0 };
  Object.assign(context, {
    createLoanView: actions => {
      lending.actions = actions;
      return { render: state => { lending.state = state; lending.states.push(state); }, reset: () => { lending.resets++; } };
    },
    loanSheet: {
      definition: () => ({ properties: { title: 'Loans' } }),
      read: async (_api, metadata) => {
        lending.reads.push(metadata);
        if (lending.readGate) await lending.readGate;
        return { exists: metadata.sheetId !== null, loans: [], byBook: new Map(), issues: [], timeZone: metadata.timeZone };
      },
      enable: async () => {
        lending.enabled = true;
        return { sheetId: 42, timeZone: 'UTC' };
      },
      checkout: async (_api, metadata, loan) => { lending.checkout = { metadata, loan }; },
      returnLoan: async (_api, metadata, loan) => { lending.returned = { metadata, loan }; }
    }
  });
  if (google) {
    Object.assign(window, { google, gapi, LIBRARY_CONFIG: { clientId: 'client', apiKey: 'key', appId: 'app' } });
    Object.assign(context, { google, gapi });
  }
  for (const script of ['csv.js', 'book-lookup.js', 'table-controls.js', 'app.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../assets/js', script), 'utf8'), context);
  }
  await new Promise(resolve => setImmediate(resolve));
  return { el, handlers, requests, scanners, timers, window, document, navigatedTo: () => navigatedTo, created, blobs, historyCalls, lending };
}
const sheetKey = 'annas-annals-sheet-id', sessionKey = 'annas-annals-google-session';

test('a Books-only library opens Loans without making a sheet write', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared);
  assert.equal(view.lending.reads.length, 0, 'catalog browsing does not load loans');
  assert.equal(typeof view.handlers['mode-loans:click'], 'function');
  view.handlers['mode-loans:click']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.el('loans-view').hidden, false);
  assert.equal(view.el('library').hidden, true);
  assert.equal(view.lending.state.data.exists, false);
  assert.equal(view.lending.state.canEdit, true);
  assert.equal(view.requests.some(request => request.options?.method === 'POST'), false);
  await view.lending.actions.enable();
  assert.equal(view.lending.enabled, true);
  assert.equal(view.lending.state.data.exists, true);
  await view.lending.actions.checkout({ bookId: 'copy-1', loanId: 'checkout-1', borrower: 'Sam', dueOn: '' });
  assert.equal(view.lending.checkout.metadata.sheetId, 42);
  assert.equal(view.lending.checkout.loan.bookId, 'copy-1');
  await view.lending.actions.returnLoan({ id: 'checkout-1', bookId: 'copy-1' });
  assert.equal(view.lending.returned.loan.id, 'checkout-1');
});

test('Loans restores its tab snapshot before the fresh catalog finishes loading', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const tabStorage = storage();
  await openWindow(shared, 200, false, true, { tabStorage });
  const savedLoan = { id: 'loan-1', bookId: 'copy-1', borrower: 'Reader', checkedOutAt: '2026-12-01T12:00:00Z', dueOn: '', returnedAt: '', titleAtCheckout: 'Book', overdue: false };
  tabStorage.setItem('annas-annals-loans-snapshot', JSON.stringify({
    sheetId: 'sheet', metadata: { sheetId: 42, timeZone: 'UTC' },
    data: { exists: true, loans: [savedLoan], issues: [], blockedBookIds: [], timeZone: 'UTC' }
  }));
  const view = await openWindow(shared, 200, false, true, { tabStorage, locationHref: 'https://example.com/annals/loans', refreshDelay() {} });
  const firstConnected = view.lending.states.find(state => state.connected);
  assert.equal(firstConnected.data.loans[0].borrower, 'Reader');
  assert.equal(firstConnected.data.byBook.get('copy-1')[0].id, 'loan-1');
  view.handlers['expire-session:click']();
  assert.equal(tabStorage.getItem('annas-annals-loans-snapshot'), null);
});

test('the Loans setting hides lending, persists across reloads, and never writes to Sheets', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared);
  view.handlers['settings-open:click']();
  const before = view.requests.length;
  view.el('show-loans').checked = false;
  view.handlers['show-loans:change']();
  assert.equal(view.requests.length, before);
  assert.equal(view.el('mode-loans').hidden, true);
  assert.equal(view.el('mode-toggle').classList.contains('loans-disabled'), true);
  assert.equal(view.lending.state.book, null);
  view.handlers['mode-loans:click']();
  assert.equal(view.el('loans-view').hidden, true);
  assert.equal(view.el('library').hidden, false);
  assert.equal(view.lending.reads.length, 0);
  const reloaded = await openWindow(shared, 200, false, true, {
    locationHref: 'https://example.com/annals/loans'
  });
  assert.equal(reloaded.window.location.href, 'https://example.com/annals/library');
  assert.equal(reloaded.el('show-loans').checked, false);
  assert.equal(reloaded.el('mode-loans').hidden, true);
  const reloadRequests = reloaded.requests.length;
  reloaded.el('show-loans').checked = true;
  reloaded.handlers['show-loans:change']();
  assert.equal(reloaded.el('mode-loans').hidden, false);
  assert.equal(reloaded.requests.length, reloadRequests);
});

test('viewers can open Loans and cannot send lending writes', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, 200, false, false);
  await view.handlers['mode-loans:click']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.lending.state.connected, true);
  assert.equal(view.lending.state.canEdit, false);
  await view.lending.actions.enable();
  await assert.rejects(view.lending.actions.checkout({ bookId: 'copy-1', loanId: 'checkout-1' }), /unavailable/);
  await view.lending.actions.returnLoan({ id: 'checkout-1', bookId: 'copy-1' });
  assert.equal(view.lending.enabled, undefined);
  assert.equal(view.lending.checkout, undefined);
  assert.equal(view.lending.returned, undefined);
});

test('a late lending read is discarded when the library disconnects', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared);
  let completeRead;
  view.lending.readGate = new Promise(resolve => { completeRead = resolve; });
  assert.equal(typeof view.handlers['mode-loans:click'], 'function');
  view.handlers['mode-loans:click']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.lending.state.loading, true);
  view.handlers['expire-session:click']();
  completeRead();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.lending.state.connected, false);
  assert.equal(view.lending.state.data, null);
  assert.equal(view.el('loans-view').hidden, false);
});
test('the iPhone Scan tab shows camera help according to the current permission', async () => {
  assert.ok(hasPageElement('#check-stage > #camera-permission-panel[hidden] + #camera-permission-close[hidden]'));
  assert.ok(hasPageElement('#camera-permission-toggle[aria-controls="camera-permission-panel"]'));
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, 200, false, true, { userAgent: 'iPhone' });
  let state = 'denied';
  view.window.navigator.permissions = { async query(descriptor) {
    assert.equal(descriptor.name, 'camera');
    return { state };
  } };
  const toggle = view.el('camera-permission-toggle');
  const panel = view.el('camera-permission-panel');
  const title = view.el('camera-permission-title');
  const close = view.el('camera-permission-close');
  view.handlers['mode-scan:click']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(panel.hidden, false);
  assert.equal(title.textContent, 'Camera access denied');
  assert.equal(panel.classList.contains('is-denied'), true);
  assert.equal(close.hidden, false);
  assert.equal(toggle.hidden, true);
  assert.equal(view.scanners[1].decoded, undefined);

  state = 'prompt';
  view.handlers['document:visibilitychange']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(toggle.hidden, false);
  assert.equal(panel.hidden, true);
  assert.equal(close.hidden, true);
  assert.equal(view.scanners[1].decoded, undefined);
  view.handlers['camera-permission-toggle:click']();
  assert.equal(panel.hidden, false);
  assert.equal(title.textContent, 'Repeated camera prompts');
  assert.equal(panel.classList.contains('is-denied'), false);
  assert.equal(close.hidden, false);
  assert.equal(toggle.attributes['aria-expanded'], 'true');
  view.handlers['camera-permission-toggle:click']();
  assert.equal(panel.hidden, true);
  assert.equal(close.hidden, true);
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  view.handlers['camera-permission-toggle:click']();
  assert.equal(panel.hidden, false);
  view.handlers['camera-permission-close:click']();
  assert.equal(panel.hidden, true);
  assert.equal(close.hidden, true);
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  view.handlers['camera-permission-toggle:click']();

  state = 'denied';
  view.handlers['document:visibilitychange']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(toggle.hidden, true);
  assert.equal(panel.hidden, false);
  assert.equal(title.textContent, 'Camera access denied');
  assert.equal(view.el('check-photo-open').disabled, false);

  state = 'granted';
  view.handlers['window:focus']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(toggle.hidden, true);
  assert.equal(panel.hidden, true);

  state = 'denied';
  view.handlers['window:pageshow']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(panel.hidden, false);
  assert.equal(title.textContent, 'Camera access denied');
});

test('desktop and Android use the shared camera panels with device-specific instructions', async () => {
  const cases = [
    { userAgent: 'Windows Chrome', copy: 'browser' },
    { userAgent: 'Macintosh Version/26.1 Safari/605.1.15', copy: 'mac-safari' },
    { userAgent: 'Android Chrome', copy: 'android', standalone: true },
  ];
  for (const { userAgent, copy, standalone } of cases) {
    const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
    let state = 'prompt';
    const cameraPermissions = { async query() { return { state }; } };
    const view = await openWindow(shared, 200, false, true, { userAgent, standalone, cameraPermissions });
    const panel = view.el('camera-permission-panel');
    const toggle = view.el('camera-permission-toggle');
    view.handlers['mode-scan:click']();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(toggle.hidden, false, userAgent);
    view.handlers['camera-permission-toggle:click']();
    assert.equal(panel.hidden, false);
    assert.equal(panel.classList.contains('is-denied'), false);
    for (const variant of ['browser', 'mac-safari', 'android', 'ios']) {
      assert.equal(view.el('camera-permission-copy-' + variant).hidden, variant !== copy);
    }

    state = 'denied';
    view.handlers['window:focus']();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(toggle.hidden, true);
    assert.equal(panel.classList.contains('is-denied'), true);

    view.handlers['camera-permission-close:click']();
    view.scanners[1].start = async () => { throw new DOMException('Camera access was denied.', 'NotAllowedError'); };
    await view.handlers['scan-start:click']();
    assert.equal(panel.hidden, false);
    assert.equal(panel.classList.contains('is-denied'), true);
    assert.equal(view.el('check-status').textContent, '');
  }
});

test('the iPhone Home Screen app waits for a scan before accessing camera permission', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  let queries = 0;
  const cameraPermissions = { async query() { queries++; return { state: 'prompt' }; } };
  const view = await openWindow(shared, 200, true, true, { standalone: true, userAgent: 'iPhone', cameraPermissions });
  assert.equal(view.el('scan-view').hidden, false);
  assert.equal(queries, 0);
  for (const event of ['window:pageshow', 'window:focus', 'document:visibilitychange']) view.handlers[event]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(queries, 0);
  assert.equal(view.scanners[1].decoded, undefined);

  view.scanners[1].start = async () => { throw Object.assign(new Error('Camera access was denied.'), { name: 'NotAllowedError' }); };
  await view.handlers['scan-start:click']();
  assert.equal(view.el('camera-permission-panel').hidden, false);
  assert.equal(view.el('camera-permission-title').textContent, 'Camera access denied');
  assert.equal(view.el('camera-permission-toggle').hidden, true);
  assert.equal(queries, 0);
});

test('an iPhone camera denial reveals the steps when checking permission is unavailable', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, 200, false, true, { userAgent: 'iPhone' });
  view.window.navigator.permissions = { async query() { throw new TypeError('Unsupported permission'); } };
  view.handlers['mode-scan:click']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.el('camera-permission-toggle').hidden, true);
  assert.equal(view.el('camera-permission-panel').hidden, true);
  const start = view.scanners[1].start;
  view.scanners[1].start = async () => { throw Object.assign(new Error('Camera access was denied.'), { name: 'NotAllowedError' }); };
  await view.handlers['scan-start:click']();
  assert.equal(view.el('camera-permission-panel').hidden, false);
  assert.equal(view.el('camera-permission-title').textContent, 'Camera access denied');
  assert.equal(view.el('check-status').textContent, '');
  assert.equal(view.el('scan-start-title').textContent, 'Scan book');
  assert.equal(view.el('check-photo-open').disabled, false);

  view.handlers['camera-permission-close:click']();
  view.handlers['document:visibilitychange']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.el('camera-permission-panel').hidden, true);
  assert.equal(view.el('camera-permission-toggle').hidden, true);
  await view.handlers['scan-start:click']();
  assert.equal(view.el('camera-permission-panel').hidden, false);

  view.scanners[1].start = start;
  await view.handlers['scan-start:click']();
  assert.equal(view.el('camera-permission-panel').hidden, true);
});

test('a foreground permission query cannot restore repeat-prompt help after a camera denial', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, 200, false, true, { userAgent: 'iPhone' });
  view.window.navigator.permissions = { async query() { return { state: 'prompt' }; } };
  view.handlers['mode-scan:click']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.el('camera-permission-toggle').hidden, false);

  await view.handlers['scan-start:click']();
  view.scanners[1].decoded('9780306406157');
  assert.equal(view.el('check-preview-isbn').hidden, false);
  view.scanners[1].start = async () => { throw Object.assign(new Error('Camera access was denied.'), { name: 'NotAllowedError' }); };
  await view.handlers['scan-start:click']();
  view.handlers['document:visibilitychange']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.el('camera-permission-toggle').hidden, true);
  assert.equal(view.el('camera-permission-panel').hidden, false);
  assert.equal(view.el('camera-permission-title').textContent, 'Camera access denied');
  assert.equal(view.el('check-preview-isbn').hidden, true);
  assert.equal(view.el('check-result').hidden, true);
});

test('a new window restores a valid session without reconnecting', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const first = await openWindow(shared), second = await openWindow(shared);
  for (const view of [first, second]) { assert.equal(view.el('library').hidden, false); assert.equal(view.el('connect').hidden, true); assert.equal(view.requests.length, 4); assert.equal(view.requests.filter(({ url }) => url.includes('/drive/v3/about?')).length, 1); assert.equal(view.el('add').hidden, false); }
});
test('both connection buttons remember the last opened Sheet name across visits', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const connected = await openWindow(shared);
  assert.equal(connected.el('scan-start-subtitle').hidden, true);

  shared.removeItem(sessionKey);
  const disconnected = await openWindow(shared);
  for (const id of ['signin', 'scan-start']) {
    assert.equal(disconnected.el(id + '-title').textContent, 'Reconnect to My library');
    assert.equal(disconnected.el(id + '-subtitle').textContent, 'Sign in to reopen your library.');
  }

  shared.setItem(sheetKey, 'another-sheet');
  const legacy = await openWindow(shared);
  assert.equal(legacy.el('signin-title').textContent, 'Reconnect to Google Sheet');
  assert.equal(legacy.el('scan-start-subtitle').textContent, 'Sign in to reopen your last library.');

  connected.handlers['disconnect:click']();
  const fresh = await openWindow(shared);
  for (const id of ['signin', 'scan-start']) {
    assert.equal(fresh.el(id + '-title').textContent, 'Connect Google Sheet');
    assert.equal(fresh.el(id + '-subtitle').textContent, 'Choose a spreadsheet from Google Drive.');
  }
});
function googlePickerFixture() {
  let authorize, authorizationError, pickSheet, pickerToken, authorizationPrompt, loginHint;
  let authorizationRequests = 0;
  const google = {
    accounts: { oauth2: { initTokenClient: ({ callback, error_callback }) => ({ requestAccessToken(options) { authorizationRequests++; authorize = callback; authorizationError = error_callback; authorizationPrompt = options?.prompt; loginHint = options?.login_hint; } }) } },
    picker: {
      ViewId: { SPREADSHEETS: 'spreadsheets' }, Action: { PICKED: 'picked' },
      DocsView: class { setOwnedByMe() { return this; } },
      PickerBuilder: class {
        addView() { return this; }
        setOAuthToken(token) { this.token = token; return this; }
        setDeveloperKey() { return this; }
        setAppId() { return this; }
        setCallback(callback) { pickSheet = callback; return this; }
        build() { return { setVisible: visible => { if (visible) pickerToken = this.token; } }; }
      }
    }
  };
  const gapi = { load: (_name, { callback }) => callback() };
  return {
    google, gapi,
    authorize: response => authorize(response),
    pickSheet: result => pickSheet(result),
    authorizationRequests: () => authorizationRequests,
    authorizationPrompt: () => authorizationPrompt,
    loginHint: () => loginHint,
    authorizationError: error => authorizationError(error),
    pickerToken: () => pickerToken
  };
}
test('a first connection and reconnect open the selected Sheet without an indicator delay', async () => {
  const { google, gapi, authorize, pickSheet, authorizationPrompt } = googlePickerFixture();
  for (const remembered of [false, true]) {
    const shared = storage(remembered ? { [sheetKey]: 'sheet' } : {});
    const view = await openWindow(shared, 200, false, true, { google, gapi, refreshDelay() {} });
    if (remembered) {
      view.handlers['mode-scan:click']();
      view.handlers['scan-start:click']();
    } else {
      view.handlers['signin:click']();
    }
    assert.equal(authorizationPrompt(), remembered ? '' : 'select_account');
    const connection = authorize({ access_token: 'token', expires_in: 120 });
    if (!remembered) pickSheet({ action: 'picked', docs: [{ id: 'sheet' }] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(view.el('connect').hidden, true, remembered ? 'reconnect' : 'first connection');
    assert.match(view.el('status').textContent, /^Updated at \d{1,2}:\d{2} [ap]m$/);
    if (remembered) {
      assert.equal(view.el('scan-view').hidden, false);
      assert.equal(view.el('scan-start-title').textContent, 'Scan book');
      assert.equal(view.el('disconnect').disabled, false);
    }
    await connection;
  }
});
test('reconnect offers account selection on retry when the current account cannot open the saved Sheet', async () => {
  const shared = storage({ [sheetKey]: 'sheet' });
  const { google, gapi, authorize, authorizationPrompt } = googlePickerFixture();
  const view = await openWindow(shared, (_url, options) => options.headers.Authorization === 'Bearer wrong-account' ? 403 : 200, false, true, { google, gapi });
  view.handlers['signin:click']();
  assert.equal(authorizationPrompt(), '');
  await authorize({ access_token: 'wrong-account', expires_in: 120 });
  assert.match(view.el('connect-status').textContent, /choose another Google account/);
  view.handlers['signin:click']();
  assert.equal(authorizationPrompt(), 'select_account');
  await authorize({ access_token: 'right-account', expires_in: 120 });
  assert.equal(view.el('connect').hidden, true);
});
test('remembering the Google account defaults to on, and turning it off persists', async () => {
  const preferenceKey = 'annas-annals-remember-google-account';
  const accountKey = 'annas-annals-google-reconnect-account';
  const accountEmail = 'reader@example.test';
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'first', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, 200, false, true, { accountEmail });
  assert.ok(hasPageElement('#remember-google-account[checked]'));
  assert.equal(view.el('remember-google-account').checked, true);
  assert.deepEqual(JSON.parse(shared.getItem(accountKey)), { id: 'sheet', email: accountEmail });
  view.el('remember-google-account').checked = false;
  await view.handlers['remember-google-account:change']();
  assert.equal(shared.getItem(preferenceKey), 'false');
  assert.equal(shared.getItem(accountKey), null);
  const reopened = await openWindow(shared, 200, false, true, { accountEmail });
  assert.equal(reopened.el('remember-google-account').checked, false);
  assert.equal(reopened.requests.some(({ url }) => url.includes('/drive/v3/about?')), false);
});

test('reconnect can re-enable remembering the active Google account and recover from a closed popup', async () => {
  const preferenceKey = 'annas-annals-remember-google-account';
  const accountKey = 'annas-annals-google-reconnect-account';
  const accountEmail = 'reader@example.test';
  const shared = storage({ [preferenceKey]: 'false', [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'first', expiresAt: Date.now() + 120000 }) });
  const auth = googlePickerFixture();
  const options = { google: auth.google, gapi: auth.gapi, accountEmail };
  const connected = await openWindow(shared, 200, false, true, options);
  assert.equal(connected.requests.some(({ url }) => url.includes('/drive/v3/about?')), false);
  connected.el('remember-google-account').checked = true;
  await connected.handlers['remember-google-account:change']();
  assert.equal(shared.getItem(preferenceKey), 'true');
  assert.deepEqual(JSON.parse(shared.getItem(accountKey)), { id: 'sheet', email: accountEmail });

  shared.removeItem(sessionKey);
  const disconnected = await openWindow(shared, 200, false, true, options);
  disconnected.handlers['signin:click']();
  assert.equal(auth.loginHint(), accountEmail);
  assert.equal(auth.authorizationPrompt(), '');
  assert.equal(disconnected.el('signin').attributes['aria-busy'], 'true');
  disconnected.handlers['signin:click']();
  assert.equal(auth.authorizationRequests(), 1);
  auth.authorizationError({ type: 'popup_closed' });
  assert.equal(disconnected.el('signin').attributes['aria-busy'], 'false');
  assert.match(disconnected.el('connect-status').textContent, /closed/);
  disconnected.handlers['signin:click']();
  await auth.authorize({ error: 'account_selection_required' });
  disconnected.handlers['signin:click']();
  assert.equal(auth.authorizationPrompt(), 'select_account');
  assert.equal(auth.loginHint(), undefined);
  await auth.authorize({ access_token: 'second', expires_in: 120 });
  assert.equal(disconnected.el('connect').hidden, true);
  assert.equal(disconnected.el('signin').attributes['aria-busy'], 'false');
  disconnected.el('remember-google-account').checked = false;
  await disconnected.handlers['remember-google-account:change']();
  assert.equal(shared.getItem(accountKey), null);
  assert.equal(shared.getItem(preferenceKey), 'false');
});

test('reconnect reuses a valid session saved by another tab without opening Google auth', async () => {
  const shared = storage({ [sheetKey]: 'sheet' });
  const auth = googlePickerFixture();
  const view = await openWindow(shared, 200, false, true, auth);
  shared.setItem(sessionKey, JSON.stringify({ token: 'other-tab', expiresAt: Date.now() + 120000 }));
  const connected = view.handlers['signin:click']();
  assert.equal(view.el('signin').attributes['aria-busy'], 'true');
  await connected;
  assert.equal(auth.authorizationRequests(), 0);
  assert.equal(view.el('connect').hidden, true);
  assert.equal(view.el('signin').attributes['aria-busy'], 'false');
});

test('disconnecting in another tab cancels a pending reconnect', async () => {
  const shared = storage({ [sheetKey]: 'sheet' });
  const auth = googlePickerFixture();
  const view = await openWindow(shared, 200, false, true, auth);
  view.handlers['signin:click']();
  assert.equal(view.el('signin').attributes['aria-busy'], 'true');
  shared.removeItem(sheetKey);
  view.handlers['window:storage']({ key: sheetKey, newValue: null });
  await auth.authorize({ access_token: 'late-response', expires_in: 120 });
  assert.equal(shared.getItem(sessionKey), null);
  assert.equal(view.el('connect').hidden, false);
  assert.equal(view.el('signin').attributes['aria-busy'], 'false');
});

test('choosing a library detects its Loans tab without writing to the Sheet', async () => {
  const shared = storage({ [sheetKey]: 'original', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const auth = googlePickerFixture();
  const view = await openWindow(shared, 200, false, true, {
    ...auth, loanSheetFor: url => url.includes('/spreadsheets/with-loans')
  });
  async function choose(id) {
    view.handlers['choose-sheet:click']();
    await auth.pickSheet({ action: 'picked', docs: [{ id }] });
  }
  await choose('with-loans');
  assert.equal(view.el('show-loans').checked, true);
  assert.equal(view.el('mode-loans').hidden, false);
  view.el('show-loans').checked = false;
  view.handlers['show-loans:change']();
  await choose('with-loans');
  assert.equal(view.el('show-loans').checked, false, 'reopening the same library preserves a manual choice');
  await choose('without-loans');
  assert.equal(view.el('show-loans').checked, false);
  assert.equal(view.el('mode-loans').hidden, true);
  await choose('with-loans');
  assert.equal(view.el('show-loans').checked, true);
  assert.equal(view.requests.some(request => ['POST', 'PUT', 'PATCH'].includes(request.options?.method)), false);
});

test('Settings switches to a different library only after its Sheet can be loaded', async () => {
  const initialSession = JSON.stringify({ token: 'original-token', expiresAt: Date.now() + 120000 });
  const shared = storage({ [sheetKey]: 'original', [sessionKey]: initialSession });
  const tabStorage = storage();
  const { google, gapi, pickSheet, authorizationRequests, pickerToken } = googlePickerFixture();
  const view = await openWindow(shared, 200, false, true, { google, gapi, tabStorage, invalidSheet: 'incompatible' });
  view.handlers['settings-open:click']();
  assert.equal(view.el('choose-sheet').hidden, false);
  assert.equal(view.el('choose-sheet').disabled, false);
  const originalSnapshot = tabStorage.getItem('annas-annals-catalog-snapshot');
  const beginChoice = () => {
    view.handlers['choose-sheet:click']();
    assert.equal(authorizationRequests(), 0);
    assert.equal(pickerToken(), 'original-token');
    assert.equal(shared.getItem(sessionKey), initialSession);
    assert.equal(tabStorage.getItem('annas-annals-catalog-snapshot'), originalSnapshot);
  };

  beginChoice();
  await pickSheet({ action: 'cancel' });
  assert.equal(shared.getItem(sheetKey), 'original');
  beginChoice();
  await pickSheet({ action: 'picked', docs: [{ id: 'incompatible' }] });
  assert.equal(shared.getItem(sheetKey), 'original');
  assert.equal(shared.getItem(sessionKey), initialSession);
  assert.match(view.el('library-link').href, /spreadsheets\/d\/original\/edit$/);
  assert.equal(view.el('disconnect').disabled, false);

  beginChoice();
  await pickSheet({ action: 'picked', docs: [{ id: 'replacement' }] });
  assert.equal(shared.getItem(sheetKey), 'replacement');
  assert.equal(shared.getItem(sessionKey), initialSession);
  assert.equal(JSON.parse(tabStorage.getItem('annas-annals-catalog-snapshot')).sheetId, 'replacement');
  assert.match(view.el('library-link').href, /spreadsheets\/d\/replacement\/edit$/);
  assert.equal(view.el('settings-dialog').hidden, false);
  assert.ok(view.requests.some(({ url, options }) => url.includes('/spreadsheets/replacement/values/') && options.headers.Authorization === 'Bearer original-token'));
});

test('choosing a different library is unavailable when the session has expired', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'expired-token', expiresAt: Date.now() - 1000 }) });
  const { google, gapi, authorizationRequests, pickerToken } = googlePickerFixture();
  const view = await openWindow(shared, 200, false, true, { google, gapi });
  view.handlers['settings-open:click']();
  assert.equal(view.el('choose-sheet').disabled, true);
  view.handlers['choose-sheet:click']();
  assert.equal(authorizationRequests(), 0);
  assert.equal(pickerToken(), undefined);
});

test('restoring a session without a cached catalog opens the Sheet without an indicator delay', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, 200, false, true, { refreshDelay() {} });
  assert.equal(view.el('connect').hidden, true);
  assert.match(view.el('status').textContent, /^Updated at \d{1,2}:\d{2} [ap]m$/);
});
test('a fast refresh of a cached catalog keeps its progress indicator visible for one second', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const tabStorage = storage();
  await openWindow(shared, 200, false, true, { tabStorage });
  let finishDelay;
  const view = await openWindow(shared, 200, false, true, { tabStorage, refreshDelay: fn => { finishDelay = fn; } });
  const status = view.el('status');

  assert.equal(status.textContent, 'Refreshing');
  assert.equal(status.classList.contains('is-refreshing'), true);
  assert.equal(typeof finishDelay, 'function');

  finishDelay();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(status.textContent, /^Updated at \d{1,2}:\d{2} [ap]m$/);
  assert.equal(status.classList.contains('is-refreshing'), false);
});
test('home screen installation guidance only appears in browser tabs that need to connect', async () => {
  assert.ok(hasPageElement('#library #connect > #home-screen-install'));
  const expired = { [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'expired', expiresAt: Date.now() - 1000 }) };
  for (const session of [{}, expired]) {
    for (const mode of [{}, { standalone: true }, { navigatorStandalone: true }]) {
      const view = await openWindow(storage(session), 200, true, true, { userAgent: 'Mozilla/5.0 (iPhone)', ...mode });
      assert.equal(view.el('connect').hidden, false);
      assert.equal(view.el('home-screen-install').hidden, Boolean(mode.standalone || mode.navigatorStandalone));
    }
  }
});

test('home screen installation guidance matches the phone in a browser tab', async () => {
  assert.ok(hasPageElement('#home-screen-install > #home-screen-iphone'));
  assert.ok(hasPageElement('#home-screen-install > #home-screen-android'));
  for (const [userAgent, hideIPhone, hideAndroid] of [
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1', false, true],
    ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36', true, false],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15', false, false]
  ]) {
    const view = await openWindow(storage(), 200, true, true, { userAgent });
    assert.equal(view.el('home-screen-install').hidden, !hideIPhone && !hideAndroid, userAgent);
    assert.equal(view.el('home-screen-iphone').hidden, hideIPhone, userAgent);
    assert.equal(view.el('home-screen-android').hidden, hideAndroid, userAgent);
  }
});

test('only a standalone pull from the top refreshes the catalog', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const browser = await openWindow(shared, 200, true);
  assert.equal(browser.handlers['window:touchmove'], undefined);

  let finishHeader, finishPullExit;
  const app = await openWindow(shared, 200, true, true, {
    standalone: true,
    refreshDelay: done => { finishHeader = done; }
  });
  const indicator = app.el('pull-refresh');
  const pullExit = new Promise(resolve => { finishPullExit = resolve; });
  indicator.getAnimations = () => [{ finished: pullExit }];
  const spokes = app.el('pull-refresh-spokes').children;
  spokes.push(...Array.from({ length: 8 }, () => ({ style: { setProperty(name, value) { this[name] = value; } } })));
  const opacities = () => spokes.map(spoke => Number(spoke.style['--spoke-opacity']));
  const pull = (distance, across = 0, duringPull = () => {}, end = true) => {
    const touch = (x, y) => ({ identifier: 1, clientX: x, clientY: y });
    let prevented = false;
    const target = { closest: () => null };
    app.handlers['window:touchstart']({ target, touches: [touch(100, 160)] });
    app.handlers['window:touchmove']({ touches: [touch(100 + across, 160 + distance)], cancelable: true, preventDefault: () => { prevented = true; } });
    duringPull();
    if (end) app.handlers['window:touchend']({ changedTouches: [touch(100 + across, 160 + distance)] });
    return prevented;
  };

  const initialRequests = app.requests.length;
  app.window.scrollY = 30;
  assert.equal(pull(120), false);
  app.window.scrollY = 0;
  assert.equal(pull(15, 70), false);
  const page = app.el('app-page');
  const displacement = () => parseFloat(page.style['--pull-distance']);
  assert.equal(pull(25, 0, () => {
    assert.ok(displacement() > 0);
    assert.equal(page.classList.contains('is-pulling'), true);
  }), true);
  assert.equal(displacement(), 0);
  assert.equal(page.classList.contains('is-pulling'), false);
  assert.equal(app.el('pull-refresh').hidden, true);
  assert.equal(app.requests.length, initialRequests);
  assert.equal(pull(160, 0, () => {
    const values = opacities();
    assert.equal(values[0], 1);
    assert.equal(values.at(-1), 0);
    assert.ok(values.some(value => value > 0 && value < 1));
  }), true);
  assert.equal(app.requests.length, initialRequests);

  let draggedDistance, longerDistance;
  assert.equal(pull(800, 0, () => { longerDistance = displacement(); }, false), true);
  app.handlers['window:touchcancel']();
  assert.equal(pull(400, 0, () => {
    draggedDistance = displacement();
    assert.equal(app.el('pull-refresh').classList.contains('is-armed'), true);
    assert.equal(app.requests.length, initialRequests);
  }), true);
  assert.ok(longerDistance > draggedDistance);
  assert.ok(longerDistance - draggedDistance < draggedDistance);
  assert.deepEqual(opacities(), Array(8).fill(1));
  assert.equal(displacement(), 0);
  assert.equal(app.el('pull-refresh').hidden, false);
  assert.equal(app.el('status').textContent, 'Refreshing');
  assert.equal(pull(120), false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.requests.length, initialRequests + 2);
  assert.equal(displacement(), 0);
  assert.equal(indicator.hidden, false);
  assert.equal(app.el('status').textContent, 'Refreshing');
  assert.equal(typeof finishHeader, 'function');

  finishPullExit();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(indicator.hidden, true);
  assert.equal(indicator.classList.contains('is-armed'), false);
  assert.equal(app.el('status').textContent, 'Refreshing');
  assert.equal(app.el('status').classList.contains('is-refreshing'), true);
  assert.equal(pull(120), true);
  assert.equal(app.requests.length, initialRequests + 2);

  finishHeader();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.el('status').textContent, /^Updated at \d{1,2}:\d{2} [ap]m$/);
  assert.equal(app.el('status').classList.contains('is-refreshing'), false);
});

test('a standalone pull reloads the app without requesting Sheets when disconnected', async () => {
  const expired = { [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'expired', expiresAt: Date.now() - 1000 }) };
  for (const session of [{}, expired]) {
    const app = await openWindow(storage(session), 200, true, true, { standalone: true });
    let reloads = 0;
    app.window.location.reload = () => { reloads++; };
    const touch = clientY => ({ identifier: 1, clientX: 100, clientY });
    async function pull(distance) {
      app.handlers['window:touchstart']({ target: {}, touches: [touch(100)] });
      app.handlers['window:touchmove']({ touches: [touch(100 + distance)], cancelable: true, preventDefault() {} });
      await app.handlers['window:touchend']({ changedTouches: [touch(100 + distance)] });
    }
    await pull(120);
    assert.equal(reloads, 0);
    await pull(400);
    assert.equal(reloads, 1);
    assert.equal(app.requests.length, 0);
  }
});

test('the pull threshold requests a single haptic pulse per gesture', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const app = await openWindow(shared, 200, true, true, { standalone: true });
  const pulses = [];
  app.window.navigator.vibrate = duration => pulses.push(duration);
  const touch = clientY => ({ identifier: 1, clientX: 100, clientY });
  const start = () => app.handlers['window:touchstart']({ target: {}, touches: [touch(100)] });
  const move = clientY => app.handlers['window:touchmove']({
    touches: [touch(clientY)], cancelable: true, preventDefault() {}
  });

  start();
  move(260);
  assert.deepEqual(pulses, []);
  move(500);
  assert.deepEqual(pulses, [12]);
  move(600);
  move(260);
  move(500);
  assert.deepEqual(pulses, [12]);

  app.handlers['window:touchcancel']();
  start();
  move(500);
  assert.deepEqual(pulses, [12, 12]);
});

test('the header shows the whole library count and the local time of the last update', async () => {
  let now = new Date(2026, 10, 27, 11, 53).getTime();
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: now + 120000 }) });
  const bookRows = [['1', '', 'First book'], ['2', '', 'Second book']];
  const view = await openWindow(shared, 200, true, true, { now: () => now, bookRows });
  const count = view.el('library-count'), status = view.el('status');
  assert.equal(count.hidden, false);
  assert.equal(count.textContent, '2 Books');
  assert.equal(status.textContent, 'Updated at 11:53 am');

  now += 60000;
  view.handlers['mode-library:click']();
  view.el('search').value = 'First book';
  view.handlers['search:input']();
  assert.equal(view.el('books').children.length, 1);
  assert.equal(count.textContent, '2 Books');
  view.handlers['settings-open:click']();
  assert.equal(status.textContent, 'Updated at 11:53 am');

  view.handlers['disconnect:click']();
  assert.equal(view.el('library-count').hidden, true);
  assert.equal(view.el('header-meta').hidden, true);
  assert.equal(view.el('status').textContent, '');
  assert.equal(view.el('library-link').textContent, 'No connected library');
  assert.equal(view.el('add').hidden, false);
  assert.equal(view.el('add').disabled, true);
  assert.equal(view.el('library-sort').disabled, true);
});

test('connection feedback appears beside the connect controls', async () => {
  const view = await openWindow(storage());
  assert.equal(view.el('status').textContent, '');
  view.handlers['signin:click']();
  assert.equal(view.el('status').textContent, '');
  assert.match(view.el('connect-status').textContent, /^Setup needed:/);
});

test('desktop reload keeps editor controls in place while access is verified once', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const tabStorage = storage();
  const first = await openWindow(shared, 200, false, true, { tabStorage });
  first.handlers['settings-open:click']();

  let finishPermission;
  const permissionReady = new Promise(resolve => { finishPermission = resolve; });
  const view = await openWindow(shared, 200, false, true, { tabStorage, permissionReady, locationHref: first.window.location.href });
  assert.equal(view.el('settings-dialog').hidden, false);
  assert.equal(view.el('add').hidden, false);
  assert.equal(view.el('add').disabled, true);
  for (const id of ['import-open', 'upgrade-library']) {
    assert.equal(view.el(id).hidden, false, id);
    assert.equal(view.el(id).disabled, true, id);
  }
  assert.equal(view.el('import-open').classList.contains('awaiting-edit-access'), true);
  assert.equal(view.el('add').classList.contains('awaiting-edit-access'), true);
  assert.equal(view.lending.state.showEditingControls, true);
  assert.equal(view.lending.state.canEdit, false);
  let importOpened = false;
  view.el('import-dialog').showModal = () => { importOpened = true; };
  view.handlers['import-open:click']();
  assert.equal(importOpened, false);
  assert.equal(view.requests.filter(request => request.url.includes('capabilities(canEdit)')).length, 1);

  finishPermission();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.el('add').hidden, false);
  assert.equal(view.el('add').disabled, false);
  for (const id of ['import-open', 'upgrade-library']) {
    assert.equal(view.el(id).hidden, false, id);
    assert.equal(view.el(id).disabled, false, id);
  }
  assert.equal(view.el('import-open').classList.contains('awaiting-edit-access'), false);
  view.handlers['import-open:click']();
  assert.equal(importOpened, true);
});

test('desktop catalog keeps cached edit buttons in place until Drive confirms access', async () => {
  for (const [mode, container] of [['card', 'catalog-rows'], ['list', 'catalog-rows']]) {
    for (const cachedAccess of [true, false]) {
      const editable = mode === 'card';
      const shared = storage({
        [sheetKey]: 'sheet',
        [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }),
        'annas-annals-view': mode
      });
      const tabStorage = storage();
      const bookRows = [['id-1', '9780306406157', 'Original', 'Author']];
      await openWindow(shared, 200, false, cachedAccess, { tabStorage, bookRows });

      let finishPermission;
      const permissionReady = new Promise(resolve => { finishPermission = resolve; });
      const view = await openWindow(shared, 200, false, editable, {
        tabStorage, bookRows, permissionReady, refreshDelay: () => {}
      });
      const currentEdit = () => view.el(container).children[0].querySelector('[data-edit-book]');
      const edit = currentEdit();
      assert.equal(edit.hidden, !cachedAccess, mode);
      assert.equal(edit.disabled, true, mode);
      assert.equal(edit.classList.contains('awaiting-edit-access'), cachedAccess, mode);
      view.el('editor').showModal = () => { assert.fail('Edit opened before access was verified'); };
      edit.onclick({ stopPropagation() {} });

      finishPermission();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(currentEdit(), edit, mode);
      assert.equal(edit.hidden, !editable, mode);
      assert.equal(edit.disabled, !editable, mode);
      assert.equal(edit.classList.contains('awaiting-edit-access'), false, mode);
    }
  }
});

test('an expired session is cleared and requires reconnection', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'expired', expiresAt: Date.now() - 1000 }) });
  const view = await openWindow(shared);
  assert.equal(view.requests.length, 0); assert.equal(shared.getItem(sessionKey), null); assert.equal(view.el('connect').hidden, false);
  assert.equal(view.el('library').hidden, false);
  assert.equal(view.el('search').disabled, true);
  assert.equal(view.el('signin-title').textContent, 'Reconnect to Google Sheet');
  assert.equal(view.el('signin-subtitle').textContent, 'Google authorization expired.');
  assert.equal(view.el('scan-start-subtitle').textContent, view.el('signin-subtitle').textContent);
  assert.equal(view.el('connect-status').hidden, true);
  view.handlers['settings-open:click']();
  assert.equal(view.el('choose-sheet').hidden, false);
  assert.equal(view.el('choose-sheet').disabled, true);
});

test('Settings can expire the current Google session without forgetting the Sheet', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const { google, gapi, authorize, authorizationPrompt } = googlePickerFixture();
  const view = await openWindow(shared, 200, true, true, { google, gapi });
  view.handlers['settings-open:click']();
  assert.equal(view.el('expire-session').disabled, false);
  view.handlers['expire-session:click']();
  assert.equal(shared.getItem(sessionKey), null);
  assert.equal(shared.getItem(sheetKey), 'sheet');
  assert.equal(view.el('connect').hidden, false);
  assert.equal(view.el('signin-title').textContent, 'Reconnect to My library');
  assert.equal(view.el('signin-subtitle').textContent, 'Google authorization expired.');
  assert.equal(view.el('scan-start-subtitle').textContent, view.el('signin-subtitle').textContent);
  assert.equal(view.el('connect-status').hidden, true);
  assert.equal(view.el('expire-session').disabled, true);

  const reloaded = await openWindow(shared, 200, true, true, { google, gapi });
  assert.equal(reloaded.el('signin-subtitle').textContent, view.el('signin-subtitle').textContent);
  assert.equal(reloaded.el('scan-start-subtitle').textContent, view.el('signin-subtitle').textContent);

  reloaded.handlers['signin:click']();
  await authorize({ error: 'access_denied' });
  assert.equal(reloaded.el('signin-subtitle').textContent, view.el('signin-subtitle').textContent);
  reloaded.handlers['signin:click']();
  assert.equal(authorizationPrompt(), '');
  await authorize({ access_token: 'replacement', expires_in: 120 });
  assert.equal(reloaded.el('connect').hidden, true);
  assert.equal(reloaded.el('expire-session').disabled, false);

  shared.removeItem(sessionKey);
  const reopened = await openWindow(shared);
  assert.equal(reopened.el('signin-subtitle').textContent, 'Sign in to reopen your library.');
});

test('Disconnect can forget the Sheet after Google authorization expires', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared);
  view.handlers['settings-open:click']();
  view.handlers['expire-session:click']();
  assert.equal(view.el('signin-title').textContent, 'Reconnect to My library');

  view.handlers['settings-open:click']();
  assert.equal(view.el('disconnect').disabled, false);
  assert.equal(Boolean(view.el('new-library').disabled), false);
  assert.equal(view.el('choose-sheet').disabled, true);
  assert.equal(view.el('expire-session').disabled, true);
  view.handlers['disconnect:click']();
  assert.equal(shared.getItem(sheetKey), null);
  assert.equal(view.el('signin-title').textContent, 'Connect Google Sheet');
  assert.equal(view.el('signin-subtitle').textContent, 'Choose a spreadsheet from Google Drive.');
  assert.equal(Boolean(view.el('new-library').disabled), false);
  for (const id of ['choose-sheet', 'disconnect', 'expire-session']) {
    assert.equal(view.el(id).disabled, true, id);
  }
});

test('token expiry preserves Check and closes the open editor', async () => {
  let now = 1000000;
  const expiresAt = now + 120000;
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt }) });
  const tabStorage = storage();
  const { google, gapi, authorize } = googlePickerFixture();
  const view = await openWindow(shared, 200, true, true, { now: () => now, tabStorage, google, gapi });
  const editor = view.el('editor');
  editor.open = true;
  editor.close = () => { editor.open = false; view.handlers['editor:close'](); };

  const expiry = view.timers.find(timer => timer.delay === 120000);
  assert.equal(typeof expiry, 'function');
  now = expiresAt;
  expiry();
  assert.equal(editor.open, false);
  assert.equal(view.el('scan-view').hidden, false);
  assert.equal(view.el('library').hidden, true);
  assert.equal(view.el('connect').hidden, false);
  assert.equal(view.el('header-meta').hidden, true);
  assert.equal(view.el('signin-title').textContent, 'Reconnect to My library');
  assert.equal(view.el('signin-subtitle').textContent, 'Google authorization expired.');
  assert.equal(view.el('scan-start-subtitle').textContent, view.el('signin-subtitle').textContent);
  assert.equal(view.el('connect-status').hidden, true);
  assert.equal(shared.getItem(sheetKey), 'sheet');
  assert.equal(shared.getItem(sessionKey), null);
  assert.equal(tabStorage.getItem('annas-annals-catalog-snapshot'), null);

  view.handlers['scan-start:click']();
  await authorize({ access_token: 'new-token', expires_in: 120 });
  assert.equal(view.el('connect').hidden, true);
  assert.equal(view.el('connect-status').hidden, true);
  assert.match(view.el('library-link').href, /spreadsheets\/d\/sheet\/edit$/);
});

test('returning to the app checks expiry even if the timer has not run', async () => {
  let now = 1000000;
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: now + 120000 }) });
  const view = await openWindow(shared, 200, true, true, { now: () => now });
  view.handlers['settings-open:click']();
  now += 120001;
  view.handlers['document:visibilitychange']();
  assert.equal(view.el('settings-dialog').hidden, false);
  assert.equal(view.el('connect').hidden, false);
});

test('a Google authorization rejection returns to reconnect during a pull refresh', async () => {
  let responseStatus = 200;
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, () => responseStatus, true, true, { standalone: true, refreshDelay() {} });
  view.handlers['settings-open:click']();
  responseStatus = 401;
  const touch = clientY => ({ identifier: 1, clientX: 100, clientY });
  view.handlers['window:touchstart']({ target: {}, touches: [touch(100)] });
  view.handlers['window:touchmove']({ touches: [touch(500)], cancelable: true, preventDefault() {} });
  await view.handlers['window:touchend']({ changedTouches: [touch(500)] });
  assert.equal(view.el('settings-dialog').hidden, false);
  assert.equal(view.el('connect').hidden, false);
  assert.equal(view.el('status').textContent, '');
  assert.equal(shared.getItem(sheetKey), 'sheet');
});

test('a Google authorization rejection while checking Drive permissions returns to reconnect', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, url => url.includes('capabilities(canEdit)') ? 401 : 200);
  assert.equal(view.el('connect').hidden, false);
  assert.equal(view.el('signin-subtitle').textContent, 'Google authorization expired.');
  assert.equal(view.el('scan-start-subtitle').textContent, view.el('signin-subtitle').textContent);
  assert.equal(view.el('connect-status').hidden, true);
  assert.equal(shared.getItem(sheetKey), 'sheet');
});

test('expiry in another window preserves the remembered Sheet', async () => {
  const session = JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 });
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: session });
  const view = await openWindow(shared);
  shared.removeItem(sessionKey);
  view.handlers['window:storage']({ key: sessionKey, oldValue: session, newValue: null });
  assert.equal(view.el('connect').hidden, false);
  assert.equal(view.el('signin-title').textContent, 'Reconnect to My library');
  assert.equal(shared.getItem(sheetKey), 'sheet');
});

test('disconnect in another window clears the current window', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared);
  const oldValue = shared.getItem(sessionKey);
  shared.removeItem(sheetKey);
  shared.removeItem(sessionKey);
  view.handlers['window:storage']({ key: sessionKey, oldValue, newValue: null });
  assert.equal(view.el('library').hidden, false);
  assert.equal(view.el('connect').hidden, false);
  assert.equal(view.el('mode-toggle').hidden, false);
  assert.equal(view.el('search').disabled, true);
  assert.equal(shared.getItem(sheetKey), null);
});

test('disconnected navigation defaults to Library with a disabled search', async () => {
  const shared = storage({ 'annas-annals-main-view': 'scan' });
  const view = await openWindow(shared, 200, true);
  assert.equal(view.el('mode-toggle').hidden, false);
  assert.equal(view.el('mode-library').attributes['aria-current'], 'page');
  assert.equal(view.el('library').hidden, false);
  assert.equal(view.el('connect').hidden, false);
  assert.equal(view.el('search').disabled, true);
  assert.equal(view.el('add').hidden, false);
  assert.equal(view.el('add').disabled, true);
  assert.equal(view.el('library-sort').disabled, true);
  assert.equal(view.el('catalog-content').hidden, true);

  view.handlers['mode-scan:click']();
  assert.equal(view.el('scan-view').hidden, false);
  assert.equal(view.el('check-home').hidden, false);
  assert.equal(view.el('scan-controls').hidden, false);
  assert.equal(hasPageElement('#check-search'), false);
  assert.equal(hasPageElement('#check-add'), false);
  for (const id of ['check-isbn-open', 'check-photo-open']) {
    assert.equal(view.el(id).disabled, true, id);
  }
  assert.equal(Boolean(view.el('scan-start').disabled), false);
  assert.equal(view.el('scan-start-title').textContent, 'Connect Google Sheet');
  assert.equal(view.el('scan-start').classList.contains('connect-button'), true);
  view.handlers['scan-start:click']();
  assert.match(view.el('check-status').textContent, /^Setup needed:/);
  assert.equal(view.el('check-camera').hidden, true);

  let defaultPrevented = false;
  view.handlers['library-link:click']({ preventDefault() { defaultPrevented = true; } });
  assert.equal(defaultPrevented, true);
  assert.equal(view.el('library').hidden, false);
  assert.equal(view.el('scan-view').hidden, true);
  assert.match(view.el('connect-status').textContent, /^Setup needed:/);

  view.handlers['settings-open:click']();
  assert.equal(view.el('settings-dialog').hidden, false);
  assert.equal(view.el('settings-library-tools').hidden, false);
  assert.equal(view.el('settings-library-connection').hidden, false);
  for (const id of ['duplicates-toggle', 'upgrade-library', 'import-open', 'export-csv', 'new-library', 'choose-sheet', 'disconnect', 'expire-session']) {
    assert.equal(view.el(id).hidden, false, id);
    assert.equal(Boolean(view.el(id).disabled), id !== 'new-library', id);
  }
  assert.equal(view.el('signin-title').textContent, 'Connect Google Sheet');
  assert.ok(hasPageElement('#settings-library-connection #choose-sheet[disabled]'));
  assert.equal(hasPageElement('#choose-sheet[hidden]'), false);
  assert.equal(Boolean(view.el('update-app').disabled), false);
  assert.equal(view.requests.length, 0);
});

test('Update library remains visible and disabled when the Sheet is already up to date', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const catalogHeaders = ['title', 'author', 'illustrator', 'series_name', 'volume_number', 'isbn', 'publisher', 'publication_year', 'category', 'language', 'pages', 'shelf_location', 'description', 'notes', 'id', 'created_at', 'updated_at'];
  const view = await openWindow(shared, 200, false, true, { catalogHeaders });
  assert.equal(view.el('upgrade-library').hidden, false);
  assert.equal(view.el('upgrade-library').disabled, true);
});

test('mobile opens scan view and viewers cannot add books', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, 200, true, false);
  assert.equal(view.el('scan-view').hidden, false);
  assert.equal(view.el('library').hidden, true);
  assert.equal(view.el('add').hidden, true);
  assert.equal(view.el('import-open').hidden, true);
  assert.equal(view.el('import-open').disabled, true);
  assert.equal(view.el('upgrade-library').hidden, false);
  assert.equal(view.el('upgrade-library').disabled, true);
  assert.equal(view.el('library-sort').disabled, false);
  assert.equal(Boolean(view.el('scan-start').disabled), false);
  assert.equal(view.el('scan-start-title').textContent, 'Scan book');
  assert.equal(view.el('scan-start').classList.contains('connect-button'), false);
  assert.equal(view.el('check-isbn-open').disabled, false);
  assert.equal(view.el('check-photo-open').disabled, false);
  assert.match(view.el('library-link').href, /^https:\/\/docs\.google\.com\/spreadsheets\//);
  view.handlers['mode-library:click']();
  assert.equal(view.el('library').hidden, false);
  assert.equal(view.el('scan-view').hidden, true);
});

test('the mobile Library tab bar stays full-size while scrolling in either direction', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, 200, true);
  view.handlers['mode-library:click']();
  for (const y of [0, 110, 400, 170, 0]) {
    view.window.scrollY = y;
    view.handlers['window:scroll']();
    assert.equal(view.el('mode-toggle').classList.contains('is-compact'), false, `tab bar at scroll position ${y}`);
    assert.equal(view.el('scroll-top').hidden, y < 300);
  }
});

test('fallback thumbnails default to visible and the setting persists', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const first = await openWindow(shared);
  assert.equal(first.el('show-fallback-covers').checked, true);
  first.el('show-fallback-covers').checked = false;
  first.handlers['show-fallback-covers:change']();
  const second = await openWindow(shared);
  assert.equal(second.el('show-fallback-covers').checked, false);
});

test('settings is a view and switching back restores the library', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared);
  view.handlers['settings-open:click']();
  assert.equal(view.el('settings-dialog').hidden, false);
  assert.equal(view.el('connect').hidden, true);
  assert.equal(view.el('choose-sheet').hidden, false);
  assert.equal(view.el('scan-view').hidden, true);
  assert.equal(view.el('library').hidden, true);
  view.handlers['mode-library:click']();
  assert.equal(view.el('settings-dialog').hidden, true);
  assert.equal(view.el('library').hidden, false);
});

test('each tab restores its own section when reloaded', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const first = await openWindow(shared, 200, true);
  first.handlers['mode-library:click']();
  const second = await openWindow(shared, 200, true, true, {
    locationHref: 'https://example.com/annals/settings'
  });
  const reload = tab => openWindow(shared, 200, true, true, { locationHref: tab.window.location.href });
  assert.equal(first.window.location.href, 'https://example.com/annals/library');
  assert.equal((await reload(first)).el('library').hidden, false);
  assert.equal((await reload(second)).el('settings-dialog').hidden, false);
});

test('section links preserve native modified clicks and follow browser history', async () => {
  for (const [id, path] of [
    ['mode-scan', 'check'],
    ['mode-library', 'library'],
    ['mode-loans', 'loans'],
    ['settings-open', 'settings']
  ]) {
    assert.ok(hasPageElement(`#mode-toggle a#${id}[href="${path}"]`));
  }
  const view = await openWindow(storage(), 200, false, true, {
    locationHref: 'https://example.com/annals/settings'
  });
  assert.equal(view.el('settings-dialog').hidden, false, 'direct links open without a Google session');
  for (const modifiers of [{ metaKey: true }, { ctrlKey: true }, { button: 1 }]) {
    view.handlers['mode-scan:click']({
      button: 0, ...modifiers,
      preventDefault() { assert.fail('let the browser handle the click'); }
    });
    assert.equal(view.window.location.href, 'https://example.com/annals/settings');
    assert.equal(view.el('settings-dialog').hidden, false);
  }
  let handled = false;
  view.handlers['mode-scan:click']({ button: 0, preventDefault() { handled = true; } });
  assert.equal(handled, true);
  assert.equal(view.window.location.href, 'https://example.com/annals/check');
  assert.equal(view.el('scan-view').hidden, false);
  assert.equal(view.el('mode-scan').attributes['aria-current'], 'page');
  for (const [path, section] of [['settings', 'settings-dialog'], ['check', 'scan-view']]) {
    view.window.location.href = 'https://example.com/annals/' + path;
    view.handlers['window:popstate']();
    assert.equal(view.el(section).hidden, false);
  }
  assert.equal(view.historyCalls.length, 0, 'history traversal keeps canonical URLs');
});

test('the new library dialog tracks the visible viewport while it is open', async () => {
  const visualViewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0 });
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, 200, true, true, { visualViewport });
  const dialog = view.el('new-library-dialog');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  view.el('new-library-name').focus = () => {};
  view.el('new-library-name').select = () => {};

  view.handlers['new-library:click']();
  assert.equal(dialog.style['--new-library-viewport-height'], '844px');
  visualViewport.height = 480;
  visualViewport.dispatchEvent(new Event('resize'));
  assert.equal(dialog.style['--new-library-viewport-height'], '480px');
  visualViewport.offsetTop = 60;
  visualViewport.dispatchEvent(new Event('scroll'));
  assert.equal(dialog.style['--new-library-viewport-top'], '60px');

  view.handlers['cancel-new-library:click']();
  visualViewport.height = 844;
  visualViewport.offsetTop = 0;
  visualViewport.dispatchEvent(new Event('resize'));
  assert.equal(dialog.style['--new-library-viewport-height'], '480px');
  view.handlers['new-library:click']();
  assert.equal(dialog.style['--new-library-viewport-height'], '844px');
  assert.equal(dialog.style['--new-library-viewport-top'], '0px');
});

test('update app removes a legacy service worker and reloads the same URL', async () => {
  assert.ok(hasPageElement('#header-meta > #app-update-feedback'), 'The page provides the update feedback element in the header');
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared);
  view.handlers['settings-open:click']();
  let unregistered = false;
  view.window.navigator.serviceWorker = {
    getRegistrations: async () => [{
      active: { scriptURL: 'https://example.com/annals/service-worker.js' },
      unregister: async () => { unregistered = true; }
    }]
  };
  await view.handlers['update-app:click']();
  assert.equal(unregistered, true, 'the removed worker is unregistered');
  assert.equal(view.el('app-update-feedback').textContent, 'Reloading app…');
  const url = new URL(view.navigatedTo());
  assert.equal(url.pathname, '/annals/settings');
  assert.ok(url.searchParams.has('_update'));
});

test('a failing legacy worker cleanup still reloads the app', async () => {
  const view = await openWindow(storage());
  view.handlers['settings-open:click']();
  view.window.navigator.serviceWorker = {
    getRegistrations: async () => [{
      active: { scriptURL: 'https://example.com/annals/service-worker.js' },
      unregister: async () => { throw new Error('offline'); }
    }]
  };
  await view.handlers['update-app:click']();
  assert.ok(new URL(view.navigatedTo()).searchParams.has('_update'));
  assert.equal(view.el('app-update-feedback').textContent, 'Reloading app…');
  assert.equal(view.el('header-meta').hidden, false);
});

test('update app reloads even without a service worker', async () => {
  const view = await openWindow(storage());
  assert.equal(view.el('connect').hidden, false);
  view.handlers['settings-open:click']();
  await view.handlers['update-app:click']();
  assert.ok(new URL(view.navigatedTo()).searchParams.has('_update'));
  assert.equal(view.el('app-update-feedback').textContent, 'Reloading app…');
  assert.equal(view.el('header-meta').hidden, false);
  assert.equal(view.requests.length, 0);
});

test('Update app warms the new HTML, stylesheet and script URLs before navigation', async () => {
  let release;
  const assetGate = new Promise(resolve => { release = resolve; });
  const view = await openWindow(storage(), 200, false, true, { assetGate, now: () => 123456 });
  view.handlers['settings-open:click']();
  view.el('app-assets').content.querySelectorAll = () => [
    { getAttribute: name => name === 'href' ? 'assets/css/style.css' : null },
    { getAttribute: name => name === 'src' ? 'assets/js/app.js' : null }
  ];
  const update = view.handlers['update-app:click']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.navigatedTo(), undefined, 'current app remains visible while the downloads complete');
  assert.equal(view.el('settings-dialog').hidden, false);
  assert.deepEqual(view.requests.map(request => request.url), [
    'https://example.com/annals/settings?_update=123456',
    'https://example.com/annals/assets/css/style.css?v=123456',
    'https://example.com/annals/assets/js/app.js?v=123456'
  ]);
  release();
  await update;
  assert.equal(view.navigatedTo(), view.requests[0].url);
});

test('the initial app interface is revealed when the initial view is ready', async () => {
  const view = await openWindow(storage());
  assert.equal('data-app-loading' in view.document.documentElement.attributes, false);
  assert.equal(view.el('library').hidden, false);
});

test('the scan button opens and closes the camera in the same control', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, 200, true);
  view.el('check-camera').hidden = true;
  const tips = view.el('check-guidance');
  assert.match(tips.textContent, /Keep the entire barcode in view/);
  await view.handlers['scan-start:click']();
  assert.equal(view.el('check-camera').hidden, false);
  assert.equal(view.el('scan-start').attributes['aria-expanded'], 'true');
  assert.equal(view.el('scan-start-title').textContent, 'Close scanner');
  assert.equal(view.el('check-status').textContent, '');
  assert.match(tips.textContent, /Keep the entire barcode in view/);
  await view.handlers['scan-start:click']();
  assert.equal(view.el('check-camera').hidden, true);
  assert.equal(view.el('scan-start').attributes['aria-expanded'], 'false');
  assert.equal(view.el('scan-start-title').textContent, 'Scan book');
  assert.match(tips.textContent, /Keep the entire barcode in view/);
});

test('entering an ISBN manually closes the camera and opens the ISBN field', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, 200, true);
  await view.handlers['scan-start:click']();
  view.el('check-isbn').focus = () => {};
  await view.handlers['check-isbn-open:click']();
  assert.equal(view.el('check-camera').hidden, true);
  assert.equal(view.el('scan-start-title').textContent, 'Scan book');
  assert.equal(view.el('check-isbn-form').hidden, false);
  assert.equal(view.scanners[1].stops, 1);
});

test('the Scan view previews each selected photo through success or failure', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, 200, true);
  const preview = view.el('check-photo-preview');
  const selectPhoto = file => view.handlers['check-photo:change']({ target: { files: [file] } });
  const scanner = view.scanners[1];
  let finishScan;
  scanner.scanFile = () => new Promise(resolve => { finishScan = resolve; });
  const scanning = selectPhoto(new Blob(['first photo'], { type: 'image/png' }));
  await new Promise(resolve => setImmediate(resolve));
  try {
    assert.equal(preview.hidden, false);
    const firstUrl = preview.src;
    assert.match(firstUrl || '', /^blob:/);
    assert.equal(view.el('check-photo-status').textContent, 'Reading barcode…');
    assert.equal(await (await fetch(firstUrl)).text(), 'first photo');
    finishScan('9780060777104');
    await scanning;
    assert.equal(view.el('check-preview-isbn').value, '9780060777104');
    assert.equal(preview.src, firstUrl);

    scanner.scanFile = async () => { throw new Error('No barcode'); };
    await selectPhoto(new Blob(['second photo'], { type: 'image/png' }));
    const secondUrl = preview.src;
    assert.equal(preview.hidden, false);
    assert.equal(await (await fetch(secondUrl)).text(), 'second photo');
    assert.match(view.el('check-photo-status').textContent, /No barcode found/);
    await assert.rejects(fetch(firstUrl));

    view.handlers['mode-library:click']();
    assert.equal(preview.hidden, true);
    await assert.rejects(fetch(secondUrl));
  } finally {
    finishScan?.();
    if (preview.src) URL.revokeObjectURL(preview.src);
  }
});

test('a decoded ISBN shows the result immediately alongside the scanner', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, 200, true);
  view.el('check-camera').hidden = true;
  const resultFocus = [];
  view.el('check-result-title').focus = options => resultFocus.push(options);
  let scanButtonFocus;
  view.el('scan-start').focus = options => { scanButtonFocus = options; };
  await view.handlers['scan-start:click']();
  view.scanners[1].decoded('9780306406157');
  assert.deepEqual(resultFocus, []);
  assert.equal(scanButtonFocus?.preventScroll, true);
  assert.equal(view.el('check-announcement').textContent, 'Match Found. You own this edition.');
  assert.equal(view.el('check-result').hidden, false);
  assert.equal(view.el('check-result').children[0].textContent, 'Match Found');
  assert.equal(view.el('check-home').hidden, false);
  assert.equal(view.el('scan-controls').hidden, false);
  assert.equal(view.el('scan-start-title').textContent, 'Scan another book');
  await view.handlers['scan-start:click']();
  assert.equal(view.el('check-result').hidden, true);
});

test('a successful scan holds the camera briefly and leaving scan releases it', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, 200, true);
  view.el('check-camera').hidden = true;
  await view.handlers['scan-start:click']();
  view.scanners[1].decoded('9780306406157');
  assert.equal(view.scanners[1].holdDuration, 30000);
  assert.equal(view.scanners[1].stops, 0);
  assert.equal(view.el('check-camera').hidden, false);
  assert.equal(view.el('check-camera').classList.contains('camera-frozen'), true);
  assert.equal(view.el('check-preview').classList.contains('recognized'), true);
  assert.equal(view.el('scan-start').attributes['aria-expanded'], 'false');
  await view.handlers['scan-start:click']();
  assert.equal(view.el('check-camera').classList.contains('camera-frozen'), false);
  assert.equal(view.el('check-preview').classList.contains('recognized'), false);
  assert.equal(view.el('scan-start').attributes['aria-expanded'], 'true');
  view.handlers['mode-library:click']();
  assert.equal(view.scanners[1].stops, 1);
});


function prepareNewLibraryDialog(view) {
  const dialog = view.el('new-library-dialog');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  view.el('new-library-name').focus = () => {};
  view.el('new-library-name').select = () => {};
  return dialog;
}

test('a brand-new user can create a library without an existing Sheet', async () => {
  const shared = storage();
  const { google, gapi, authorize } = googlePickerFixture();
  const view = await openWindow(shared, 200, false, true, { google, gapi });
  const dialog = prepareNewLibraryDialog(view);
  assert.equal(Boolean(view.el('new-library').disabled), false);

  view.handlers['new-library:click']();
  assert.equal(dialog.open, true);
  view.el('new-library-name').value = 'Fresh library';
  view.handlers['new-library-form:submit']({ preventDefault() {} });
  await authorize({ access_token: 'create-token', expires_in: 120 });

  assert.equal(shared.getItem(sheetKey), 'created-sheet');
  assert.equal(view.el('connect').hidden, true);
  assert.match(view.el('library-link').href, /spreadsheets\/d\/created-sheet\/edit$/);
  assert.equal(view.el('status').textContent, 'New library created.');
  assert.equal(view.el('show-loans').checked, false);
  assert.equal(view.el('mode-loans').hidden, true);
  assert.equal(shared.getItem('annas-annals-show-loans'), 'false');
  const creation = view.requests.find(request => request.options?.method === 'POST' && request.url.endsWith('/v4/spreadsheets'));
  assert.ok(creation, 'the spreadsheet creation request was sent');
  assert.equal(JSON.parse(creation.options.body).properties.title, 'Fresh library');
  assert.deepEqual(JSON.parse(creation.options.body).sheets.map(sheet => sheet.properties.title), ['Books', 'Loans']);
});

test('a new library replaces the old one only after its catalog loads', async () => {
  const shared = storage({ [sheetKey]: 'old-sheet', [sessionKey]: JSON.stringify({ token: 'old-token', expiresAt: Date.now() + 120000 }) });
  let releaseCatalog;
  const catalogGate = new Promise(resolve => { releaseCatalog = resolve; });
  const view = await openWindow(shared, 200, false, true, { catalogGate });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  prepareNewLibraryDialog(view);

  const editor = view.el('editor');
  editor.showModal = () => { editor.open = true; };
  editor.close = () => { editor.open = false; };
  const form = view.el('book-form');
  form.reset = () => { for (const input of Object.values(form.elements)) input.value = ''; };
  form.elements = Object.fromEntries(['isbn', 'title', 'author', 'illustrator', 'language', 'notes', 'publisher', 'publication_year', 'shelf_location', 'category', 'description', 'series_name', 'volume_number', 'pages'].map(key => [key, { value: '' }]));
  view.handlers['add:click']();
  form.elements.title.value = 'Blocked addition';

  view.el('new-library-name').value = 'Fresh library';
  view.handlers['new-library-form:submit']({ preventDefault() {} });
  const creation = request => request.options?.method === 'POST' && request.url.endsWith('/v4/spreadsheets');
  const loading = request => request.url.includes('/spreadsheets/created-sheet/values/');
  for (let index = 0; index < 20 && !(view.requests.some(creation) && view.requests.some(loading)); index++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(view.requests.some(creation));
  assert.ok(view.requests.some(loading));
  assert.equal(shared.getItem(sheetKey), 'old-sheet', 'the old Sheet stays remembered until the catalog is ready');
  assert.match(view.el('library-link').href, /spreadsheets\/d\/old-sheet\/edit$/);

  view.handlers['new-library-form:submit']({ preventDefault() {} });
  assert.equal(view.requests.filter(creation).length, 1, 'a second creation request is ignored');

  view.handlers['book-form:submit']({ preventDefault() {}, currentTarget: form });
  const writes = view.requests.filter(request => ['POST', 'PUT'].includes(request.options?.method) && request.url.includes('/spreadsheets/created-sheet/'));
  assert.equal(writes.length, 0, 'no write targets the new Sheet with the old header order');

  releaseCatalog();
  for (let index = 0; index < 20 && shared.getItem(sheetKey) !== 'created-sheet'; index++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(shared.getItem(sheetKey), 'created-sheet');
  assert.match(view.el('library-link').href, /spreadsheets\/d\/created-sheet\/edit$/);
});

test('a failed new library load leaves the previous library usable', async () => {
  const shared = storage({ [sheetKey]: 'old-sheet', [sessionKey]: JSON.stringify({ token: 'old-token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared, (url, options) => {
    if (options?.method === 'POST' && url.endsWith('/v4/spreadsheets')) return 200;
    return url.includes('/spreadsheets/created-sheet/') ? 500 : 200;
  });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  prepareNewLibraryDialog(view);
  view.el('new-library-name').value = 'Fresh library';
  view.handlers['new-library-form:submit']({ preventDefault() {} });
  for (let index = 0; index < 20 && !/could not be opened/.test(view.el('status').textContent); index++) {
    await new Promise(resolve => setImmediate(resolve));
  }

  assert.equal(shared.getItem(sheetKey), 'old-sheet');
  assert.match(view.el('library-link').href, /spreadsheets\/d\/old-sheet\/edit$/);
  assert.match(view.el('status').textContent, /The new spreadsheet was created, but could not be opened/);
});

test('CSV import keeps distinct editions and skips only true duplicates', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const bookRows = [
    ['id-1', '9780306406157', 'Edition One', 'Shared Author'],
    ['id-2', '', 'No ISBN Book', 'Solo Author']
  ];
  const view = await openWindow(shared, 200, false, true, { bookRows });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  view.el('import-dialog').showModal = () => { view.el('import-dialog').open = true; };
  view.handlers['import-open:click']();
  const csv = [
    'title,author,isbn',
    'Edition One,Shared Author,9780140328721',
    'Edition One,Shared Author,9780306406157',
    'Edition One,Shared Author,978-0-306-40615-7',
    'no isbn book, solo   author,',
    'No ISBN Book,,',
    'Another Edition,Shared Author,9780140328721'
  ].join('\n');
  await view.handlers['import-file:change']({ target: { files: [{ size: csv.length, text: async () => csv }] } });
  assert.equal(view.el('import-confirm').disabled, false);
  assert.match(view.el('import-status').textContent, /^6 books ready to check/);

  await view.handlers['import-confirm:click']();
  const append = view.requests.find(request => request.url.includes(':append'));
  const values = JSON.parse(append.options.body).values;
  assert.equal(values.length, 2);
  assert.equal(values[0][1], '9780140328721');
  assert.equal(values[0][2], 'Edition One');
  assert.equal(values[1][1], '');
  assert.equal(values[1][2], 'No ISBN Book');
  assert.equal(values[1][3], '');
});

test('CSV export includes custom columns and neutralizes formulas', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const catalogHeaders = [...headers, 'shelf_mark'];
  const bookRows = [['id-1', '9780306406157', '=1+1', 'Author', '', '', '2026-01-01', '', '', '', '', '', '', '', '', '2026-01-02', 'Quentin Blake', 'MARK']];
  const view = await openWindow(shared, 200, false, true, { catalogHeaders, bookRows });
  view.handlers['export-csv:click']();
  const csv = await view.blobs.at(-1).text();
  assert.match(csv.split('\r\n')[0], /shelf_mark$/);
  assert.match(csv, /'=1\+1/);
  assert.match(csv, /,Quentin Blake,MARK\r\n/);
});

test('CSV import preserves custom Sheet columns', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const catalogHeaders = [...headers, 'shelf_mark'];
  const view = await openWindow(shared, 200, false, true, { catalogHeaders });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  view.el('import-dialog').showModal = () => { view.el('import-dialog').open = true; };
  view.handlers['import-open:click']();
  const csv = 'title,author,isbn,shelf_mark\nNew arrival,An author,9780140328721,MARK-2';
  await view.handlers['import-file:change']({ target: { files: [{ size: csv.length, text: async () => csv }] } });
  await view.handlers['import-confirm:click']();
  const append = view.requests.find(request => request.url.includes(':append'));
  const values = JSON.parse(append.options.body).values;
  assert.equal(values.length, 1);
  assert.equal(values[0][2], 'New arrival');
  assert.equal(values[0].at(-1), 'MARK-2');
});

test('the page ships a CSP and loads the scanner from the same origin', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const csp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
  assert.ok(csp, 'a Content-Security-Policy meta tag exists');
  assert.match(csp[1], /default-src 'self'/);
  assert.match(csp[1], /object-src 'none'/);
  assert.equal(html.includes('cdn.jsdelivr.net'), false);
  assert.match(html, /src="assets\/js\/vendor\/html5-qrcode\.min\.js/);
});

test('the update reload parameter is removed from the address bar', async () => {
  const view = await openWindow(storage(), 200, false, true, {
    locationHref: 'https://example.com/annals/library?view=library&_update=123456'
  });
  assert.equal(view.historyCalls.length, 1);
  assert.equal(view.historyCalls[0][2], 'https://example.com/annals/library?view=library');
});

test('the editor clears the photo input after a selection', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const view = await openWindow(shared);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  const input = view.el('photo');
  input.value = 'C:\\fakepath\\barcode.png';
  input.files = [{ size: 12 }];
  await view.handlers['photo:change']({ target: input });
  assert.equal(input.value, '');
});

test('the page includes the follow-up accessibility and manifest fixes', () => {
  assert.ok(hasPageElement('main #scroll-top'));
  assert.ok(hasPageElement('link[rel="icon"]'));
  assert.ok(hasPageElement('input[name="isbn"][inputmode="text"]'));
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../manifest.webmanifest'), 'utf8'));
  assert.equal(typeof manifest.description, 'string');
  assert.ok(manifest.icons.some(icon => icon.purpose === 'maskable'));
  const css = fs.readFileSync(path.join(__dirname, '../assets/css/style.css'), 'utf8');
  assert.match(css, /textarea:focus-visible/);
});

test('desktop and scan choices persist through Sheets across separate browser sessions', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const options = { displaySheet: {}, catalogHeaders: [...headers, 'rating'], bookRows: [['one', '', 'Book', ...Array(14).fill(''), 'Excellent']] };
  const open = () => openWindow(storage({ [sheetKey]: 'sheet', [sessionKey]: shared.getItem(sessionKey) }), 200, false, true, options);
  let view = await open();
  const has = (section, name) => view.el(section + '-fields').children
    .some(row => row.querySelectorAll('.field-tag').some(tag => tag.querySelector('span').textContent === name));
  const columns = () => view.el('catalog-table').querySelectorAll('th')
    .map(cell => cell.getAttribute('data-sort') || 'actions');
  const defaults = ['title', 'author', 'illustrator', 'category', 'shelf_location', 'actions'];
  assert.deepEqual(columns(), defaults);
  assert.equal(view.el('library-display-save').disabled, false, 'first save is available');
  view.el('field-picker').showModal = () => {};
  view.el('field-picker').close = () => {};
  view.el('desktop-fields').children[0].querySelectorAll('.field-remove').at(-1).onclick();
  for (const [section, name] of [['desktop', 'Rating'], ['scan', 'Location']]) {
    view.el(section + '-fields').children[0].querySelector('.field-add').onclick();
    view.el('field-choices').children.find(button => button.textContent === name).onclick();
  }
  assert.ok(view.requests.every(request => !request.options?.method));
  assert.match(view.el('library-settings-status').textContent, /Unsaved changes/);
  assert.equal(view.el('display-unsaved').hidden, false);
  await view.handlers['library-display-save:click']();
  assert.equal(view.el('library-display-save').disabled, true);
  assert.match(view.el('library-settings-status').textContent, /saved/);
  assert.equal(view.el('display-unsaved').hidden, true);
  view = await open();
  assert.deepEqual(columns(), [...defaults.slice(0, -1), 'rating']);
  assert.equal(view.el('catalog-rows').children[0].children.at(-1).textContent, 'Excellent');
  assert.equal(has('scan', 'Rating'), false);
  assert.equal(has('scan', 'Location'), true);
  assert.equal(view.el('library-display-save').disabled, true);
  view.el('field-picker').showModal = () => {};
  view.el('field-picker').close = () => {};
  view.el('scan-reset').onclick();
  assert.equal(view.el('library-display-save').disabled, false);
  view.el('scan-fields').children[0].querySelector('.field-add').onclick();
  view.el('field-choices').children.find(button => button.textContent === 'Location').onclick();
  assert.equal(view.el('library-display-save').disabled, true, 'returning to the saved layout clears the unsaved state');
  assert.equal(view.el('display-unsaved').hidden, true);
  view.el('desktop-reset').onclick();
  assert.deepEqual(columns(), defaults);
  assert.equal(has('scan', 'Location'), true);
  view.el('scan-reset').onclick();
  assert.equal(has('scan', 'Location'), false);
  assert.ok(view.requests.every(request => !request.options?.method));
});

test('dragging Actions to the front moves cells and persists until reset', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const displaySheet = {};
  const open = () => openWindow(shared, 200, false, true, { displaySheet, bookRows: [['one', '', 'Book']] });
  let view = await open();
  const list = view.el('desktop-fields');
  const row = list.children[0];
  row.getBoundingClientRect = () => ({ bottom: 60 });
  const tags = row.querySelectorAll('.field-tag');
  tags.forEach((tag, i) => {
    tag.style = {};
    tag.getBoundingClientRect = () => ({ top: 0, bottom: 44, width: 80, left: i * 80 });
  });
  view.window.requestAnimationFrame = () => 1;
  view.window.cancelAnimationFrame = () => {};
  const grip = tags[5].querySelector('.field-grip');
  grip.setPointerCapture = () => {};
  grip.onpointerdown({ button: 0, pointerId: 1, clientX: 420, clientY: 22 });
  grip.onpointermove({ pointerId: 1, clientX: 5, clientY: 22 });
  grip.onpointerup({ type: 'pointerup', pointerId: 1 });
  assert.equal(list.children[0].querySelector('.field-tag').textContent.includes('Actions'), true);
  await view.handlers['library-display-save:click']();
  view = await open();
  const cells = () => view.el('catalog-rows').children[0].children;
  assert.ok(cells()[0].querySelector('[data-edit-book]'));
  assert.equal(cells()[1].querySelector('.book-title-button').textContent, 'Book');
  assert.equal(view.el('scan-fields').children[0].querySelector('.field-tag').querySelector('span').textContent, 'Title');
  view.el('desktop-reset').onclick();
  assert.ok(cells().at(-1).querySelector('[data-edit-book]'));
});

test('previous scan preferences seed the first shared save', async () => {
  const displaySheet = {};
  const shared = storage({
    [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }),
    'annas-annals-display-scan': JSON.stringify(['author', 'illustrator', 'title']),
    'annas-annals-display-scan-order': JSON.stringify(['illustrator', 'author', 'title'])
  });
  let view = await openWindow(shared, 200, false, true, { displaySheet });
  const layout = () => view.el('scan-fields').children.map(row =>
    row.querySelectorAll('.field-tag').map(tag => tag.querySelector('span').textContent));
  assert.deepEqual(layout(), [['Illustrator', 'Author'], ['Title']]);
  view.el('scan-fields').children[0].querySelector('.field-grip').onkeydown({key: 'ArrowDown', preventDefault() {}});
  await view.handlers['library-display-save:click']();
  view = await openWindow(shared, 200, false, true, { displaySheet });
  assert.deepEqual(layout(), [['Author'], ['Illustrator', 'Title']]);
  view.el('scan-reset').onclick();
  assert.deepEqual(layout(), [['Title'], ['Author', 'Illustrator'], ['Category', 'Year']]);
});

test('mobile library layout updates the card and preview independently and survives a reload', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const displaySheet = {};
  const open = () => openWindow(shared, 200, true, true, {
    displaySheet,
    catalogHeaders: [...headers, 'rating'],
    bookRows: [['one', '', 'Book', 'Writer', ...Array(13).fill(''), 'Excellent']]
  });
  let view = await open();
  const text = id => view.el(id).children[0].querySelector('.book-details').children
    .filter(item => !item.hidden).map(item => item.textContent);
  const rows = () => view.el('mobile-fields').children;
  const scan = view.el('scan-preview').children[0].textContent;
  assert.deepEqual(text('books'), ['Book', 'Writer']);
  rows()[1].querySelector('.field-grip').onkeydown({ key: 'ArrowUp', preventDefault() {} });
  view.el('mobile-add-line').onclick();
  view.el('field-picker').showModal = () => {};
  view.el('field-picker').close = () => {};
  rows().at(-1).querySelector('.field-add').onclick();
  view.el('field-choices').children.find(choice => choice.textContent === 'Rating').onclick();
  assert.deepEqual(text('mobile-preview'), ['Writer · Book', 'Rating: Excellent']);
  assert.deepEqual(text('books'), text('mobile-preview'));
  assert.equal(view.el('scan-preview').children[0].textContent, scan);
  assert.equal(shared.getItem('annas-annals-display-desktop-lines'), null);
  await view.handlers['library-display-save:click']();
  view = await open();
  assert.deepEqual(text('books'), ['Writer · Book', 'Rating: Excellent']);
  view.el('mobile-reset').onclick();
  assert.deepEqual(text('mobile-preview'), ['Book', 'Writer']);
  assert.deepEqual(text('books'), text('mobile-preview'));
});

test('shared display settings are available to viewers and preserve unrelated Settings data', async () => {
  const shared = storage({ [sheetKey]: 'sheet', [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 }) });
  const displaySheet = { id: 17, value: JSON.stringify({
    scan: [['title']],
    mobile: [['title']],
    desktop: [['title', 'publication_year']]
  }) };
  const viewer = await openWindow(shared, 200, false, false, { displaySheet });
  assert.ok(hasPageElement('#settings-dialog > .display-group #library-display-save'));
  assert.equal(viewer.el('library-display-save').disabled, true);
  assert.deepEqual(viewer.el('catalog-table').querySelectorAll('th').map(cell => cell.getAttribute('data-sort')), ['title', 'publication_year']);
  await viewer.handlers['library-display-save:click']();
  assert.ok(viewer.requests.every(request => !request.options?.method));

  displaySheet.value = 'Existing spreadsheet content';
  const editor = await openWindow(shared, 200, false, true, { displaySheet });
  assert.equal(editor.el('library-display-save').disabled, true);
  assert.match(editor.el('library-settings-status').textContent, /unrecognized data/);
  await editor.handlers['library-display-save:click']();
  assert.equal(displaySheet.value, 'Existing spreadsheet content');
  assert.ok(editor.requests.every(request => !request.options?.method));
});

test('desktop reload renders the last saved columns while Sheets is still loading', async () => {
  const shared = storage({
    [sheetKey]: 'sheet',
    [sessionKey]: JSON.stringify({ token: 'token', expiresAt: Date.now() + 120000 })
  });
  const tabStorage = storage();
  const displaySheet = {};
  const open = () => openWindow(shared, 200, false, true, { tabStorage, displaySheet, bookRows: [['one', '', 'Book']] });
  const first = await open();
  first.el('desktop-fields').children[0].querySelectorAll('.field-remove').at(-1).onclick();
  await first.handlers['library-display-save:click']();

  // Another device changed the layout after this tab's last save.
  const saved = JSON.parse(displaySheet.value);
  displaySheet.value = JSON.stringify({ ...saved, desktop: [['title', 'publication_year']] });
  let finishRead;
  displaySheet.readGate = new Promise(resolve => { finishRead = resolve; });
  const reloaded = await open();
  const columns = () => reloaded.el('catalog-table').querySelectorAll('th')
    .map(cell => cell.getAttribute('data-sort') || 'actions');
  assert.equal(reloaded.el('catalog-table').hidden, false);
  assert.deepEqual(columns(), ['title', 'author', 'illustrator', 'category', 'shelf_location']);
  finishRead();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(columns(), ['title', 'publication_year']);
});

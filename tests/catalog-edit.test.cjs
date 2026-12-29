const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { hasPageElement, installTemplates } = require('./helpers/templates.cjs');
const { findDuplicateGroups } = require('../assets/js/duplicates.js');
const { normalizeIsbn } = require('../assets/js/isbn.js');
const { matchBook } = require('../assets/js/book-match.js');

async function fixture({ initialRow, additionalRows = [], legacy = false, extraData = false, nine = false, preIllustrator = false, reordered = false, deferLookup = false, deferGoogle = false, appendStatus = 200, deleteStatus = 200, deleteGate, writeGate, afterClear, customHeaders = [], columnCount = 26, bookData = null, editionData = null, workData = null, googleData = null, googleFails = false, mobile = true, clipboard, confirmDiscard = () => true, autoOpen = true, openLoanFor = null } = {}) {
  let graceTimer, copyFeedbackTimer, resolveLookup, resolveGoogle;
  const lookupWait = new Promise(resolve => { resolveLookup = resolve; });
  const googleWait = new Promise(resolve => { resolveGoogle = resolve; });
  const handlers = {}, elements = {}, requests = [];
  const headers = ['id', 'isbn', 'title', 'author', 'language', 'notes', 'created_at', 'publisher', 'publication_year', 'shelf_location', 'category', 'description', 'series_name', 'volume_number', 'pages', 'updated_at', 'illustrator'];
  if (legacy) headers.splice(7);
  if (nine) headers.splice(9);
  if (preIllustrator) headers.pop();
  if (customHeaders.length) headers.push(...customHeaders);
  const addedRows = additionalRows.map(row => row.slice());
  let row = initialRow || ['id-1', '9780306406157', 'Original', 'Author', '', '', '2026-01-01', ...(extraData ? ['occupied'] : [])];
  if (reordered) { [headers[0], headers[2]] = [headers[2], headers[0]]; [row[0], row[2]] = [row[2], row[0]]; }
  function swapHeaders(left, right) {
    [headers[left], headers[right]] = [headers[right], headers[left]];
    [row[left], row[right]] = [row[right], row[left]];
    for (const added of addedRows) [added[left], added[right]] = [added[right], added[left]];
  }
  function element(id) { return elements[id] ||= { hidden: false, value: '', textContent: '', disabled: false, classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } }, children: [], addEventListener(type, fn) { handlers[id + ':' + type] = type === 'click'
    ? (event = { button: 0, preventDefault() {} }) => fn(event)
    : fn; this['on' + type] = fn; }, replaceChildren(...children) { this.children = []; this.append(...children); }, append(...children) { for (const child of children) child.parent = this; this.children.push(...children); }, attributes: {}, setAttribute() {}, toggleAttribute(name, enabled) { if (enabled) this.attributes[name] = ''; else this.removeAttribute(name); }, removeAttribute(name) { delete this.attributes[name]; }, showModal() { this.open = true; }, close() { this.open = false; }, reset() {} }; }
  const form = element('book-form'); form.elements = Object.fromEntries(['isbn','title','author','illustrator','language','notes','publisher','publication_year','shelf_location','category','description','series_name','volume_number','pages'].map(k => [k, { value: '' }]));
  element('editor').style = {};
  element('check-result').hidden = true;
  element('check-isbn').focus = () => {};
  installTemplates(element);
  const localStorage = { getItem: key => key === 'annas-annals-show-covers' ? 'true' : key === 'annas-annals-sheet-id' ? 'sheet-id' : key === 'annas-annals-google-session' ? JSON.stringify({ token: 'token', expiresAt: Date.now() + 60000 }) : null, setItem() {}, removeItem() {} };
  const sessionStorage = { getItem: () => JSON.stringify({ token: 'token', expiresAt: Date.now() + 60000 }), setItem() {}, removeItem() {} };
  const location = { href: 'https://example.com/' };
  const setHistory = (_state, _title, href) => { location.href = href; };
  const context = vm.createContext({ URL, document: { getElementById: element, createElement: tag => element('created-' + tag + '-' + Math.random()) }, window: { location, history: { pushState: setHistory, replaceState: setHistory }, requestAnimationFrame: () => 1, cancelAnimationFrame() {}, LIBRARY_CONFIG: {apiKey:'test-key'}, navigator: { clipboard }, confirm: confirmDiscard, matchMedia: query => ({ matches: mobile && query === '(max-width: 700px)' }), addEventListener() {}, removeEventListener() {} }, localStorage, sessionStorage, createLibraryScanner: () => ({ stop: async () => {} }), normalizeIsbn, matchBook, findDuplicateGroups, setTimeout: (fn, delay) => { if (delay === 250) graceTimer = fn; if (delay === 1500) copyFeedbackTimer = fn; if (delay === 1000) queueMicrotask(fn); return fn; }, clearTimeout: timer => { if (timer === graceTimer) graceTimer = undefined; }, crypto: { randomUUID: () => 'new-id' }, fetch: async (url, options) => { requests.push({ url, options }); if (googleFails && url.includes('googleapis.com/books/')) throw new Error('unavailable'); if (deferGoogle && url.includes('googleapis.com/books/')) return googleWait; if (deferLookup && url.includes('openlibrary.org')) return lookupWait; if (deleteGate && url.includes('batchClear')) await deleteGate; if (writeGate && url.includes('values:batchUpdate')) await writeGate; if (url.includes(':append') && options?.body) { if (appendStatus !== 200) return { ok: false, status: appendStatus, json: async () => ({}) }; addedRows.push(JSON.parse(options.body).values[0]); } if (url.includes('batchClear') && options?.body) { if (deleteStatus !== 200) return { ok: false, status: deleteStatus, json: async () => ({}) }; row = headers.map(() => ''); if (afterClear) row = afterClear(row) || row; } return { ok: true, json: async () => url.includes('googleapis.com/books/') ? {items:googleData ? [{volumeInfo:googleData}] : []} : url.includes('openlibrary.org/api/books') ? { 'ISBN:9780140328721': bookData } : url.includes('openlibrary.org/books/') ? editionData : url.includes('openlibrary.org/works/') ? workData : url.includes('capabilities(canEdit)') ? { capabilities: { canEdit: true } } : url.includes('fields=properties') ? { properties: { title: 'Library' }, sheets: [{ properties: { title: 'Books', gridProperties: { frozenRowCount: 1 } } }] } : url.includes('fields=sheets') ? { sheets: [{ properties: { title: 'Books', sheetId: 0, gridProperties: { columnCount } } }] } : { values: [headers.slice(), row.slice(), ...addedRows.map(added => added.slice())] } }; }, console });
  Object.assign(context, {
    createLoanView: () => ({ render() {}, reset() {} }),
    loanSheet: {
      getMetadata: async () => ({ sheetId: openLoanFor ? 1 : null, timeZone: 'UTC' }),
      read: async () => ({ blockedBookIds: new Set(openLoanFor ? [openLoanFor] : []) }),
      hasOpenLoan: (data, bookId) => data.blockedBookIds.has(bookId)
    }
  });
  for (const script of ['book-lookup.js', 'table-controls.js', 'app.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../assets/js', script), 'utf8'), context);
  }
  await new Promise(resolve => setImmediate(resolve));
  const card = element(mobile ? 'books' : 'catalog-rows').children[0];
  const edit = card.querySelector('[data-edit-book]');
  assert.ok(edit);
  if (autoOpen) edit.onclick({ stopPropagation() {} });
  return { handlers, form, requests, element, edit, runGraceTimer: () => graceTimer?.(), runCopyFeedbackTimer: () => copyFeedbackTimer?.(), resolveLookup, resolveGoogle, changeRow: value => { row = value; }, swapHeaders };
}

test('editing checks the fresh row before writing', async () => {
  const f = await fixture(); f.form.elements.title.value = 'Updated';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  const writes = f.requests.filter(r => r.url.includes('values:batchUpdate'));
  assert.equal(writes.length, 1);
  assert.equal(JSON.parse(writes[0].options.body).data.find(item => item.range.endsWith('C2')).values[0][0], 'Updated');
});

test('deleting a copy with an open loan leaves the Books row intact', async () => {
  const view = await fixture({ openLoanFor: 'id-1' });
  await view.handlers['delete:click']();
  await view.handlers['delete:click']();
  assert.match(view.element('form-status').textContent, /open loan/);
  assert.equal(view.requests.some(request => request.url.includes('batchClear')), false);
});

test('editing and deletion stop when the sheet row has changed', async () => {
  const f = await fixture(); f.changeRow(['id-1', '9780306406157', 'Changed elsewhere', 'Author', '', '', '2026-01-01']);
  f.form.elements.title.value = 'Draft title';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  assert.match(f.element('form-status').textContent, /changed in the Sheet/);
  await f.handlers['delete:click']();
  await f.handlers['delete:click']();
  assert.match(f.element('form-status').textContent, /changed in the Sheet/);
  assert.equal(f.requests.filter(r => ['PUT', 'POST'].includes(r.options?.method)).length, 0);
});


test('older library update writes only the new header cells', async () => {
  const f = await fixture({ legacy: true });
  f.handlers['upgrade-library:click']();
  await f.handlers['confirm-upgrade:click']();
  const writes = f.requests.filter(r => r.url.endsWith(':batchUpdate'));
  assert.equal(writes.length, 1);
  const requests = JSON.parse(writes[0].options.body).requests;
  assert.equal(requests[0].updateCells.start.columnIndex, 7);
  assert.deepEqual(requests[0].updateCells.rows[0].values.map(v => v.userEnteredValue.stringValue), ['publisher', 'publication_year', 'shelf_location', 'category', 'description', 'series_name', 'volume_number', 'pages', 'updated_at', 'illustrator']);
  assert.ok(requests.some(request => request.moveDimension));
});

test('older library update refuses to overwrite occupied columns', async () => {
  const f = await fixture({ legacy: true, extraData: true });
  f.handlers['upgrade-library:click']();
  await f.handlers['confirm-upgrade:click']();
  assert.equal(f.requests.filter(r => r.options?.method === 'PUT').length, 0);
  assert.match(f.element('status').textContent, /data have no header/);
});


test('nine-column library adds all missing columns', async () => {
  const f = await fixture({ nine: true });
  f.handlers['upgrade-library:click']();
  await f.handlers['confirm-upgrade:click']();
  const writes = f.requests.filter(r => r.url.endsWith(':batchUpdate'));
  assert.equal(writes.length, 1);
  const first = JSON.parse(writes[0].options.body).requests[0].updateCells;
  assert.equal(first.start.columnIndex, 9);
  assert.deepEqual(first.rows[0].values.map(v => v.userEnteredValue.stringValue), ['shelf_location', 'category', 'description', 'series_name', 'volume_number', 'pages', 'updated_at', 'illustrator']);
});

test('saving a book includes its shelf location', async () => {
  const f = await fixture();
  f.form.elements.shelf_location.value = 'Living room, top shelf';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  const write = f.requests.find(r => r.url.includes('values:batchUpdate'));
  assert.equal(JSON.parse(write.options.body).data.find(item => item.range.endsWith('J2')).values[0][0], 'Living room, top shelf');
});

test('saving an edit returns to the same book with its saved details', async () => {
  const f = await fixture();
  f.form.elements.title.value = 'Updated title';
  f.form.elements.shelf_location.value = 'Top shelf';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  assert.equal(f.element('editor').open, true);
  assert.equal(f.element('book-editor-fields').hidden, true);
  assert.equal(f.element('book-details-title').textContent, 'Updated title');
  assert.equal(f.element('book-details-copy').children[0].children[1].textContent, 'Top shelf');
  assert.equal(f.element('form-status').textContent, 'Changes saved.');
});

test('cancel returns to the saved details and restores the original draft values', async () => {
  const f = await fixture();
  f.form.elements.title.value = 'Discarded title';
  await f.handlers['cancel-edit:click']();
  assert.equal(f.element('editor').open, true);
  assert.equal(f.element('book-editor-fields').hidden, true);
  assert.equal(f.element('book-details-title').textContent, 'Original');
  f.handlers['edit-from-details:click']();
  assert.equal(f.form.elements.title.value, 'Original');
});

test('editing in place restores the details scroll position and enables Save for changes', async () => {
  const f = await fixture({ mobile: true });
  f.element('books').children[0].onclick();
  const body = f.element('editor-body');
  const save = f.element('save');
  body.scrollTop = 240;
  f.handlers['edit-from-details:click']();
  assert.equal(body.scrollTop, 0);
  assert.equal(f.element('save-icon').hidden, false);
  assert.equal(save.disabled, true);

  f.form.elements.title.value = 'New title';
  f.handlers['book-form:input']();
  assert.equal(save.disabled, false);
  f.form.elements.title.value = 'Original';
  f.handlers['book-form:input']();
  assert.equal(save.disabled, true);
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  assert.equal(f.requests.some(r => r.url.includes('values:batchUpdate')), false);

  await f.handlers['cancel-edit:click']();
  assert.equal(body.scrollTop, 240);
  assert.equal(f.element('book-editor-fields').hidden, true);
  f.handlers['edit-from-details:click']();
  f.form.elements.shelf_location.value = 'Top shelf';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  assert.equal(body.scrollTop, 240);
  assert.equal(f.element('book-details-copy').children[0].children[1].textContent, 'Top shelf');
});

test('Add Book uses the shared Cancel and Save controls and requires a title', async () => {
  const f = await fixture();
  const title = f.element('editor-title');
  let headingFocused = false;
  title.focus = () => { headingFocused = true; };
  f.element('books').children[0].onclick();
  assert.equal(title.autofocus, false);
  f.handlers['edit-from-details:click']();
  assert.equal(title.autofocus, true);
  assert.equal(headingFocused, true);

  await f.handlers['add:click']();
  assert.equal(title.autofocus, true);
  const save = f.element('save');
  assert.equal(f.element('cancel-edit').hidden, false);
  assert.equal(f.element('close-editor').hidden, true);
  assert.equal(save.disabled, true);

  f.form.elements.author.value = 'An author';
  f.form.elements.title.value = '   ';
  f.handlers['book-form:input']();
  assert.equal(save.disabled, true);
  f.form.elements.title.value = 'A title';
  f.handlers['book-form:input']();
  assert.equal(save.disabled, false);
  f.form.elements.title.value = '';
  f.handlers['book-form:input']();
  assert.equal(save.disabled, true);

  await f.handlers['cancel-edit:click']();
  assert.equal(f.element('editor').open, false);
});

test('Add Book closes a blank draft and asks before discarding entered fields', async () => {
  const prompts = [];
  let discard = false;
  const f = await fixture({ confirmDiscard: message => { prompts.push(message); return discard; } });
  await f.handlers['add:click']();
  f.handlers['cancel-edit:click']();
  assert.equal(f.element('editor').open, false);
  assert.equal(prompts.length, 0);

  await f.handlers['add:click']();
  f.form.elements.author.value = 'An author';
  f.handlers['cancel-edit:click']();
  assert.deepEqual(prompts, ['Discard unsaved changes?']);
  assert.equal(f.element('editor').open, true);
  assert.equal(f.form.elements.author.value, 'An author');

  f.handlers['editor:cancel']({ preventDefault() {} });
  assert.equal(f.element('editor').open, true);
  assert.equal(prompts.length, 2);
  discard = true;
  f.handlers['cancel-edit:click']();
  assert.equal(prompts.length, 3);
  assert.equal(f.element('editor').open, false);
  await f.handlers['add:click']();
  assert.equal(f.form.elements.author.value, '');
});

test('a mobile edge swipe goes back from book details and leaves edit drafts open', async () => {
  const f = await fixture({ mobile: true });
  const editor = f.element('editor');
  const touch = (clientX, clientY) => ({ pointerType: 'touch', isPrimary: true, pointerId: 1, clientX, clientY, target: editor });
  const swipe = (startX, startY, endX, endY) => {
    f.handlers['editor:pointerdown'](touch(startX, startY));
    f.handlers['editor:pointerup'](touch(endX, endY));
  };

  f.form.elements.title.value = 'Draft title';
  swipe(20, 140, 135, 145);
  assert.equal(editor.open, true);
  assert.equal(f.form.elements.title.value, 'Draft title');

  f.element('books').children[0].onclick();
  swipe(100, 140, 215, 145);
  swipe(20, 140, 130, 285);
  assert.equal(editor.open, true);
  f.handlers['editor:pointerdown'](touch(20, 140));
  f.handlers['editor:pointercancel'](touch(20, 140));
  f.handlers['editor:pointerup'](touch(135, 145));
  assert.equal(editor.open, true);

  swipe(20, 140, 135, 145);
  assert.equal(editor.open, false);
});

test('book details slide in and use the same slide out for the back button and swipe', async () => {
  const f = await fixture({ mobile: true });
  const editor = f.element('editor');
  editor.close();
  let animation, finish;
  editor.animate = (frames, options) => {
    animation = { transforms: Array.from(frames, frame => frame.transform), duration: options.duration, easing: options.easing };
    return { finished: new Promise(resolve => { finish = resolve; }), cancel() {} };
  };

  f.element('books').children[0].onclick();
  assert.equal(editor.open, true);
  assert.deepEqual(animation.transforms, ['translateX(100%)', 'translateX(0)']);
  assert.ok(animation.duration > 240);
  finish();
  await new Promise(resolve => setImmediate(resolve));

  f.handlers['close-editor:click']();
  const buttonAnimation = animation;
  assert.deepEqual(buttonAnimation.transforms, ['translateX(0)', 'translateX(100%)']);
  assert.equal(editor.open, true);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(editor.open, false);

  f.element('books').children[0].onclick();
  finish();
  await new Promise(resolve => setImmediate(resolve));
  const touch = clientX => ({ pointerType: 'touch', isPrimary: true, pointerId: 1, clientX, clientY: 140, target: editor });
  f.handlers['editor:pointerdown'](touch(20));
  f.handlers['editor:pointermove'](touch(140));
  f.handlers['editor:pointerup'](touch(140));
  assert.deepEqual(animation.transforms, ['translateX(120px)', 'translateX(100%)']);
  assert.equal(animation.duration, buttonAnimation.duration);
  assert.equal(animation.easing, buttonAnimation.easing);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(editor.open, false);
});

test('book details follow an edge swipe and settle back or dismiss on release', async () => {
  const f = await fixture({ mobile: true });
  f.element('books').children[0].onclick();
  const editor = f.element('editor');
  const touch = clientX => ({ pointerType: 'touch', isPrimary: true, pointerId: 1, clientX, clientY: 140, target: editor });
  let keyframes, finish;
  editor.animate = frames => {
    keyframes = Array.from(frames, frame => frame.transform);
    return { finished: new Promise(resolve => { finish = resolve; }), cancel() {} };
  };

  f.handlers['editor:pointerdown'](touch(20));
  f.handlers['editor:pointermove'](touch(65));
  assert.equal(editor.style.transform, 'translateX(45px)');
  f.handlers['editor:pointermove'](touch(50));
  assert.equal(editor.style.transform, 'translateX(30px)');
  f.handlers['editor:pointerup'](touch(50));
  assert.deepEqual(keyframes, ['translateX(30px)', 'translateX(0)']);
  assert.equal(editor.open, true);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(editor.style.transform, '');
  assert.equal(editor.open, true);

  f.handlers['editor:pointerdown'](touch(20));
  f.handlers['editor:pointermove'](touch(140));
  f.handlers['editor:pointerup'](touch(140));
  assert.deepEqual(keyframes, ['translateX(120px)', 'translateX(100%)']);
  assert.equal(editor.open, true);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(editor.style.transform, '');
  assert.equal(editor.open, false);
});

test('mobile cards default to title and author while details retain the other fields', async () => {
  const f = await fixture({
    initialRow: ['id-1','9780306406157','Original','Author','English','Notes','2026-01-01','Publisher','1991','Top shelf','Fiction','Description','Series','2','240','2026-01-01']
  });
  const details = f.element('books').children[0].children[0].children.find(child => child.classList.contains('book-details'));
  assert.deepEqual(details.children.filter(child => !child.hidden).map(child => child.textContent), ['Original','Author']);
  f.element('books').children[0].onclick();
  assert.equal(f.form.elements.publisher.value, 'Publisher');
  assert.equal(f.form.elements.category.value, 'Fiction');
  assert.equal(f.form.elements.pages.value, '240');
});

test('the page contains the fixed catalog, scan result, and book detail controls', () => {
  for (const selector of [
    '#library-search #search',
    '#catalog-table > thead',
    '#check-result > #check-result-title',
    '#check-result #check-add-edition',
    '#book-details-copy [data-detail="shelf_location"]',
    '#book-details-edition [data-detail="language"]'
  ]) assert.ok(hasPageElement(selector), selector);
});

test('catalog list binds HTML template fields, sort controls, and literal titles', async () => {
  const title = '<em>Original</em>';
  const f = await fixture({ mobile: false, initialRow: ['id-1', '9780306406157', title, 'Author'] });

  const table = () => f.element('catalog-table');
  const titleHeader = () => table().querySelector('[data-sort]');
  const row = () => table().querySelector('tbody').children[0];
  assert.equal(row().querySelector('.book-title-button').textContent, title);
  assert.equal(row().querySelector('.book-title-button').children.length, 0);
  assert.equal(row().children[2].textContent, '—');
  titleHeader().querySelector('button').onclick();
  assert.equal(titleHeader().getAttribute('aria-sort'), 'ascending');
  titleHeader().querySelector('button').onclick();
  assert.equal(titleHeader().getAttribute('aria-sort'), 'descending');
  assert.equal(titleHeader().querySelector('.sort-indicator').textContent, 'expand_more');
  const authorHeader = table().querySelectorAll('[data-sort]')[1];
  authorHeader.querySelector('button').onclick();
  assert.equal(titleHeader().getAttribute('aria-sort'), null);
  assert.equal(titleHeader().querySelector('.sort-indicator').textContent, 'unfold_more');
  assert.equal(authorHeader.querySelector('.sort-indicator').textContent, 'expand_less');
  row().querySelector('.book-title-button').onclick({ stopPropagation() {} });
  assert.equal(f.element('book-details-title').textContent, title);
});

test('book details use a Library label and readable language without changing the saved language code', async () => {
  const f = await fixture({ initialRow: ['id-1', '9780306406157', 'Original', 'Author', 'en', '', '2026-01-01'] });
  f.handlers['mode-library:click']();
  f.element('books').children[0].onclick();
  assert.equal(f.element('close-editor-label').textContent, 'Library');
  assert.equal(f.element('close-editor-arrow').hidden, false);
  assert.ok(hasPageElement('#close-editor > .book-navigation-arrow'));
  assert.deepEqual(f.element('book-details-edition').children.filter(row => !row.hidden).map(row => row.children[1].textContent), ['English', '9780306406157']);
  assert.equal(f.form.elements.language.value, 'en');
});

test('a saved download preference does not trigger cover requests in the catalog or editor', async () => {
  const f = await fixture({ googleData: {
    industryIdentifiers: [{ identifier: '9780306406157' }],
    imageLinks: { thumbnail: 'http://books.google.com/books/content?id=edition' }
  } });
  const book = f.element('books').children[0];
  book.onclick();
  f.handlers['edit-from-details:click']();
  await f.handlers['add:click']();
  f.handlers['mode-scan:click']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.requests.filter(({ url }) => url.includes('googleapis.com/books/') || url.includes('covers.openlibrary.org')).length, 0);
});

test('the fallback preference controls mobile list thumbnails and details', async () => {
  const f = await fixture();
  const cardCover = () => f.element('books').children[0].children[0].children[0];
  assert.equal(cardCover().classList.contains('book-cover'), true);
  assert.equal(cardCover().hidden, false);

  f.element('books').children[0].onclick();
  assert.equal(f.element('book-cover-panel').hidden, false);
  assert.equal(f.element('book-options').hidden, true);
  f.handlers['edit-from-details:click']();
  assert.equal(f.element('book-cover-panel').hidden, true);
  assert.equal(f.element('book-options').hidden, false);
  f.handlers['cancel-edit:click']();

  f.element('show-fallback-covers').checked = false;
  f.handlers['show-fallback-covers:change']();
  assert.equal(f.element('book-cover-panel').hidden, true);

  assert.equal(cardCover().hidden, true);
});

test('cancelling a library update does not write to the Sheet', async () => {
  const f = await fixture({ nine: true });
  f.handlers['upgrade-library:click']();
  f.handlers['cancel-upgrade:click']();
  assert.equal(f.requests.filter(r => r.options?.method === 'PUT').length, 0);
});


test('saving book details assigns an updated timestamp', async () => {
  const f = await fixture(); f.form.elements.category.value = 'History'; f.form.elements.pages.value = '240';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  const data = JSON.parse(f.requests.find(r => r.url.includes('values:batchUpdate')).options.body).data;
  assert.equal(data.find(item => item.range.endsWith('K2')).values[0][0], 'History'); assert.equal(data.find(item => item.range.endsWith('O2')).values[0][0], '240'); assert.ok(!Number.isNaN(Date.parse(data.find(item => item.range.endsWith('P2')).values[0][0])));
});


test('editing locates book and writes changed values using reordered headers', async () => {
  const f = await fixture({ reordered: true }); f.form.elements.title.value = 'Reordered title';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  const write = f.requests.find(r => r.url.includes('values:batchUpdate'));
  const cells = JSON.parse(write.options.body).data;
  assert.equal(cells.find(item => item.range.endsWith('A2')).values[0][0], 'Reordered title');
  assert.equal(cells.some(item => item.range.endsWith('C2')), false);
  assert.ok(cells.some(item => item.range.endsWith('P2')));
});


test('cancelling book deletion does not write to the Sheet', async () => {
  const f = await fixture(); await f.handlers['delete:click']();
  assert.equal(f.requests.filter(r => r.url.includes('batchClear')).length, 0);
});


test('library update includes freezing the header row', async () => {
  const f = await fixture({ nine: true });
  f.handlers['upgrade-library:click'](); await f.handlers['confirm-upgrade:click']();
  const write = f.requests.find(r => r.url.endsWith(':batchUpdate'));
  const freeze = JSON.parse(write.options.body).requests.find(r => r.updateSheetProperties);
  assert.equal(freeze.updateSheetProperties.properties.gridProperties.frozenRowCount, 1);
});

test('adding a book clears the scan result and shows the new book first', async () => {
  const f = await fixture();
  f.element('check-result').hidden = false;
  f.handlers['add:click']();
  f.form.elements.title.value = 'New arrival';
  f.form.elements.author.value = 'Another author';
  f.form.elements.isbn.value = '9780140328721';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  assert.equal(f.element('check-result').hidden, true);
  const title = f.element('books').children[0].children[0].children.find(child => child.classList.contains('book-details')).children[0];
  assert.equal(title.children[0].textContent, 'New arrival');
});

test('Library searches shelf locations and opens the manual Add Book sheet', async () => {
  const f = await fixture({
    initialRow: ['id-1', '9780306406157', 'Original', 'Author', '', '', '2026-01-01', '', '', 'Top shelf']
  });
  f.element('search').value = 'Top shelf';
  f.handlers['search:input']();
  assert.equal(f.element('books').children.length, 1);
  await f.handlers['add:click']();
  assert.equal(f.element('editor').open, true);
  assert.equal(f.element('editor-title').textContent, 'Add a book');
  assert.equal(f.form.elements.title.value, '');
});

test('Library searches notes in both card and table layouts', async () => {
  for (const mobile of [true, false]) {
    const f = await fixture({
      mobile,
      autoOpen: false,
      initialRow: ['id-1', '9780836217353', 'The Days Are Just Packed', 'Bill Watterson', '', 'Hi Anna', '2026-01-01']
    });
    const results = f.element(mobile ? 'books' : 'catalog-rows');
    f.element('search').value = ' anna ';
    f.handlers['search:input']();
    assert.equal(results.children.length, 1);
    assert.equal(f.element('library-empty').hidden, true);

    f.element('search').value = 'unrelated note';
    f.handlers['search:input']();
    assert.equal(results.children.length, 0);
    assert.equal(f.element('library-empty').hidden, false);
  }
});

test('Library keeps its search when switching tabs and can clear it', async () => {
  const f = await fixture();
  f.element('search').value = 'Missing book';
  f.handlers['search:input']();
  f.handlers['mode-scan:click']();
  f.handlers['mode-library:click']();
  assert.equal(f.element('search').value, 'Missing book');
  assert.equal(f.element('books').children.length, 0);
  f.handlers['library-search-clear:click']();
  assert.equal(f.element('search').value, '');
  assert.equal(f.element('books').children.length, 1);
  assert.equal(f.element('library-search-clear').hidden, true);
});

async function scanMatilda(f) {
  f.element('editor').close();
  f.handlers['mode-scan:click']();
  await f.handlers['check-isbn-open:click']();
  f.element('check-isbn').value = '9780140328721';
  f.handlers['check-isbn-form:submit']({ preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  return f.element('check-result');
}

const dataResponse = data => ({ ok: true, json: async () => data });
const matildaGoogle = { industryIdentifiers: [{ identifier: '9780140328721' }], title: 'Matilda', authors: ['Roald Dahl'] };
const resultAddButton = result => result.children.find(child => child.className === 'check-result-actions').querySelector('[data-add-edition]');
const appendedBook = f => JSON.parse(f.requests.find(request => request.url.includes(':append')).options.body).values[0];

test('a possible match shows the owned edition and saves the scanned edition directly', async () => {
  const f = await fixture({
    initialRow: ['id-1', '9780306406157', 'Original', 'Author', '', '', '2026-01-01', 'Owned Publisher', '1991', 'Living room · Shelf 2'],
    bookData: { title: 'Original', authors: [{ name: 'Author' }], publishers: [{ name: 'New Publisher' }] }
  });
  const result = await scanMatilda(f);
  const descendants = node => [node, ...node.children.flatMap(descendants)];
  const contents = descendants(result);
  assert.equal(result.children[0].textContent, 'Possible Match Found');
  assert.equal(result.children[1].textContent, 'Same title and author, different ISBN');
  assert.equal(f.element('check-preview-isbn').textContent, 'ISBN-13: 9780140328721');
  assert.equal(result.children[2].hidden, true);
  assert.ok(contents.some(child => child.textContent === '1991'));
  assert.ok(!result.textContent.includes('Living room'));
  const add = resultAddButton(result);
  assert.equal(add.textContent, 'Add this edition');
  const saving = add.onclick();
  assert.equal(add.disabled, true);
  assert.equal(add.textContent, 'Adding…');
  await Promise.all([saving, add.onclick()]);
  assert.equal(f.element('editor').open, false);
  assert.equal(f.requests.filter(request => request.url.includes(':append')).length, 1);
  const row = appendedBook(f);
  assert.equal(row[1], '9780140328721');
  assert.equal(row[7], 'New Publisher');
  assert.equal(row[9], '');
  assert.equal(result.children[0].textContent, 'Added to your library');
  assert.equal(result.children[1].textContent, 'Original · Author');
  assert.equal(f.element('scan-start-title').textContent, 'Scan another book');
});

test('a title and author match with no saved ISBN explains the missing ISBN', async () => {
  const f = await fixture({
    initialRow: ['id-1', '', 'Matilda', 'Roald Dahl'],
    googleData: matildaGoogle
  });
  const result = await scanMatilda(f);
  assert.equal(result.children[0].textContent, 'Possible Match Found');
  assert.equal(result.children[1].textContent, 'Same title and author, no valid ISBN on file');
});

test('fast Google results skip the pending state while Open Library is still loading', async () => {
  const f = await fixture({ deferLookup: true, googleData: matildaGoogle });
  const result = await scanMatilda(f);
  assert.equal(result.hidden, false);
  assert.equal(result.children[0].textContent, 'No Match Found');
  assert.equal(result.children[1].textContent, 'No match by ISBN or by title and author');
  assert.equal(result.children[2].textContent, 'Matilda · Roald Dahl');
  assert.equal(result.children[2].classList.contains('is-checking'), false);
  f.runGraceTimer();
  assert.equal(result.children[2].textContent, 'Matilda · Roald Dahl');
  f.resolveLookup(dataResponse({}));
});

test('slow results show the ISBN-only match and spinner after 250 ms', async () => {
  const f = await fixture({ deferLookup: true, deferGoogle: true });
  const result = await scanMatilda(f);
  assert.equal(result.hidden, true);
  f.runGraceTimer();
  assert.equal(result.hidden, false);
  assert.equal(f.element('check-preview-isbn').textContent, 'ISBN-13: 9780140328721');
  assert.equal(result.children[1].textContent, 'No matching ISBN in your library');
  assert.equal(result.children[0].textContent, 'Checking for a Match…');
  assert.equal(result.children[2].textContent, 'Checking for the same title and author…');
  assert.equal(result.children[2].classList.contains('is-checking'), true);
  assert.equal(resultAddButton(result).hidden, true);
  f.resolveGoogle(dataResponse({ items: [{ volumeInfo: matildaGoogle }] }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.element('check-preview-isbn').textContent, 'ISBN-13: 9780140328721');
  assert.equal(result.children[1].textContent, 'No match by ISBN or by title and author');
  assert.equal(result.children[2].textContent, 'Matilda · Roald Dahl');
  assert.equal(result.children[2].classList.contains('is-checking'), false);
  assert.equal(resultAddButton(result).hidden, true, 'Add waits for Open Library details');
  f.resolveLookup(dataResponse({}));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(resultAddButton(result).hidden, false);
});

test('a lookup with no title shows the manual hint and plus opens the normal sheet', async () => {
  const f = await fixture();
  const result = await scanMatilda(f);
  assert.equal(result.children[0].textContent, 'No ISBN Match Found');
  assert.equal(result.children[1].textContent, 'No matching ISBN. Couldn’t check title and author');
  assert.match(result.children[2].textContent, /Use \+ in Library to add it manually/);
  assert.equal(resultAddButton(result).hidden, true);
  assert.equal(f.requests.some(request => request.url.includes(':append')), false);
  f.handlers['mode-library:click']();
  await f.handlers['add:click']();
  assert.equal(f.element('editor').open, true);
  assert.equal(f.element('editor-title').textContent, 'Add a book');
  assert.equal(f.form.elements.isbn.value, '');
});

test('an ISBN added elsewhere during lookup is caught before a direct save', async () => {
  const f = await fixture({ googleData: matildaGoogle });
  const result = await scanMatilda(f);
  f.changeRow(['id-2', '9780140328721', 'Matilda', 'Roald Dahl']);
  await resultAddButton(result).onclick();
  assert.equal(result.children[0].textContent, 'Match Found');
  assert.equal(f.requests.some(request => request.url.includes(':append')), false);
});

test('a failed direct save leaves the scan result visible and reports the failure inline', async () => {
  const f = await fixture({ googleData: matildaGoogle, appendStatus: 500 });
  const result = await scanMatilda(f);
  await resultAddButton(result).onclick();
  assert.equal(result.hidden, false);
  assert.equal(resultAddButton(result).disabled, false);
  assert.equal(f.element('editor').open, false);
  assert.match(result.children.find(child => child.className === 'check-result-actions').textContent, /Couldn’t confirm the save/);
});

test('leaving Check ignores delayed scan metadata', async () => {
  const f = await fixture({ deferLookup: true });
  await scanMatilda(f);
  f.handlers['mode-library:click']();
  f.resolveLookup({ ok: true, json: async () => ({ 'ISBN:9780140328721': { title: 'Matilda', authors: [{ name: 'Roald Dahl' }] } }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.element('check-result').hidden, true);
  assert.equal(f.element('check-result-title').textContent, '');
  assert.deepEqual(f.element('owned-edition-list').children, []);
  assert.equal(f.element('check-announcement').textContent, '');
});

test('a manual ISBN check replaces a pending result and finds an exact match without a lookup', async () => {
  const f = await fixture({ deferLookup: true });
  await scanMatilda(f);

  await f.handlers['check-isbn-open:click']();
  f.element('check-isbn').value = '0-306-40615-2';
  f.handlers['check-isbn-form:submit']({ preventDefault() {} });
  const result = f.element('check-result');
  assert.equal(result.children[0].textContent, 'Match Found');
  assert.equal(result.children[1].textContent, 'Same ISBN in your library');
  assert.equal(f.requests.filter(r => r.url.includes('googleapis.com/books/')).length, 1);
  assert.equal(f.requests.filter(r => r.url.includes('openlibrary.org/api/books')).length, 1);

  f.resolveLookup({ ok: true, json: async () => ({ 'ISBN:9780140328721': { title: 'Matilda', authors: [{ name: 'Roald Dahl' }] } }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(result.children[0].textContent, 'Match Found');
  assert.equal(result.children[1].textContent, 'Same ISBN in your library');
});

test('an exact match shows one ISBN and shows the default scan fields', async () => {
  const f = await fixture({ initialRow: ['id-1', '9780140328721', 'Matilda', 'Roald Dahl', '', '', '2026-01-01', 'Puffin', '1988', 'Top shelf', 'Fiction', '', '', '', '', '', 'Quentin Blake'] });
  const result = await scanMatilda(f);
  const [heading, detail, , editions] = result.children;
  assert.equal(heading.textContent, 'Match Found');
  assert.equal(detail.textContent, 'Same ISBN in your library');
  assert.equal(f.element('check-preview-isbn').textContent, 'ISBN-13: 9780140328721');
  assert.equal(f.element('check-preview-isbn').hidden, false);
  assert.equal(editions.querySelector('h3').hidden, true);
  assert.equal(editions.querySelector('[data-book="edition"]').textContent, 'Fiction · 1988');
  assert.equal(editions.querySelector('strong').textContent, 'Matilda');
  assert.equal(editions.querySelector('[data-book="author"]').textContent, 'Roald Dahl · Quentin Blake');
  assert.ok(!editions.textContent.includes('Top shelf'));
});

test('the preview button copies only the ISBN digits and confirms the copy', async () => {
  const copied = [];
  const f = await fixture({
    initialRow: ['id-1', '9780140328721', 'Matilda', 'Roald Dahl'],
    clipboard: { async writeText(text) { copied.push(text); } }
  });
  await scanMatilda(f);
  const button = f.element('check-preview-isbn');
  assert.equal(button.textContent, 'ISBN-13: 9780140328721');
  await f.handlers['check-preview-isbn:click']();
  assert.deepEqual(copied, ['9780140328721']);
  assert.equal(button.textContent, 'ISBN-13: 9780140328721');
  assert.equal(f.element('check-announcement').textContent, 'ISBN copied');
  assert.equal(Object.hasOwn(button.attributes, 'data-copied'), true);
  f.runCopyFeedbackTimer();
  assert.equal(Object.hasOwn(button.attributes, 'data-copied'), false);
  assert.equal(button.textContent, 'ISBN-13: 9780140328721');
  f.handlers['mode-library:click']();
  assert.equal(button.hidden, true);
});

test('a failed clipboard write keeps the ISBN available and reports the failure', async () => {
  const f = await fixture({
    initialRow: ['id-1', '9780140328721', 'Matilda', 'Roald Dahl'],
    clipboard: { async writeText() { throw new Error('Clipboard blocked'); } }
  });
  await scanMatilda(f);
  await f.handlers['check-preview-isbn:click']();
  const button = f.element('check-preview-isbn');
  assert.equal(button.textContent, 'ISBN-13: 9780140328721');
  assert.equal(Object.hasOwn(button.attributes, 'data-copied'), false);
  assert.equal(f.element('check-announcement').textContent, 'Couldn’t copy ISBN');
});

test('direct save uses Google Books and fills missing fields from Open Library', async () => {
  const f = await fixture({
    googleData: { ...matildaGoogle, title: 'Google title', mainCategory: 'Juvenile Fiction', categories: ['Juvenile Fiction', 'Fantasy'], pageCount: 240 },
    bookData: { title: 'Other title', publishers: [{ name: 'Puffin' }], url: 'https://openlibrary.org/books/OL123M/Matilda' },
    editionData: { contributors: [{ name: 'Quentin Blake', role: 'Illustrator' }], series: ['Children’s books'], works: [{ key: '/works/OL12W' }] },
    workData: { description: 'A young reader discovers her powers.' }
  });
  const result = await scanMatilda(f);
  await resultAddButton(result).onclick();
  const row = appendedBook(f);
  assert.equal(row[2], 'Google title');
  assert.equal(row[7], 'Puffin');
  assert.equal(row[10], 'Juvenile Fiction');
  assert.equal(row[11], 'A young reader discovers her powers.');
  assert.equal(row[12], 'Children’s books');
  assert.equal(row[14], '240');
  assert.equal(row[16], 'Quentin Blake');
});

test('direct save uses the Open Library result if Google Books fails', async () => {
  const f = await fixture({ googleFails: true, bookData: {title: 'Matilda', authors: [{name: 'Roald Dahl'}], subjects: [{name: 'Fiction'}, {name: 'Children'}]} });
  const result = await scanMatilda(f);
  await resultAddButton(result).onclick();
  assert.equal(appendedBook(f)[10], 'Fiction');
});

test('manual lookup identifies the source of each suggestion and retains user-entered values', async () => {
  const f = await fixture({ googleData:{industryIdentifiers:[{identifier:'9780140328721'}], title:'Google title', authors:['Roald Dahl'], mainCategory:'Fiction'}, bookData:{title:'Open Library title', publishers:[{name:'Open publisher'}]} });
  f.handlers['add:click']();
  f.form.elements.isbn.value = '9780140328721';
  f.form.elements.title.value = 'My title';
  f.form.elements.publisher.value = 'My publisher';
  f.form.elements.category.value = '';
  await f.handlers['lookup:click']();
  assert.equal(f.form.elements.title.value, 'My title');
  assert.equal(f.form.elements.category.value, 'Fiction');
  const title = f.element('lookup-suggestions').children.find(child => child.children[0].textContent === 'Title: Google title');
  const publisher = f.element('lookup-suggestions').children.find(child => child.children[0].textContent === 'Publisher: Open publisher');
  assert.equal(title.children[1].textContent, 'Source: Google Books');
  assert.equal(publisher.children[1].textContent, 'Source: Open Library');
  assert.match(f.element('lookup-status').textContent, /Google Books.*Open Library/);
});

test('manual lookup shows Google results before a slow Open Library response and preserves edits', async () => {
  const f = await fixture({ deferLookup:true, googleData:{industryIdentifiers:[{identifier:'9780140328721'}], title:'Google title', authors:['Roald Dahl'], mainCategory:'Fiction'} });
  f.handlers['add:click'](); f.form.elements.isbn.value = '9780140328721'; f.form.elements.title.value = ''; f.form.elements.category.value = '';
  const pending = f.handlers['lookup:click']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.form.elements.title.value, 'Google title');
  assert.match(f.element('lookup-status').textContent, /Google Books/);
  f.form.elements.title.value = 'My corrected title';
  f.resolveLookup({ ok:true, json:async () => ({'ISBN:9780140328721':{title:'Other title', publishers:[{name:'Puffin'}]}}) });
  await pending;
  assert.equal(f.form.elements.title.value, 'My corrected title');
  assert.equal(f.form.elements.publisher.value, 'Puffin');
});

test('editing only Notes writes Notes and updated_at, not the rest of the row', async () => {
  const f = await fixture();
  f.form.elements.notes.value = 'A new note';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  const data = JSON.parse(f.requests.find(request => request.url.includes('values:batchUpdate')).options.body).data;
  assert.deepEqual(data.map(item => item.range), ["'Books'!F2", "'Books'!P2"]);
  assert.equal(data[0].values[0][0], 'A new note');
  assert.ok(!Number.isNaN(Date.parse(data[1].values[0][0])));
});

test('editing Notes leaves numeric and formula Pages cells untouched', async () => {
  const f = await fixture({
    initialRow: ['id-1', '9780306406157', 'Original', 'Author', '', 'A note', '2026-01-01', '', '', '', '', '', '', '', '123']
  });
  f.form.elements.notes.value = 'Changed note';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  const data = JSON.parse(f.requests.find(request => request.url.includes('values:batchUpdate')).options.body).data;
  assert.equal(data.some(item => item.range.endsWith('O2')), false, 'Pages is not rewritten');
  assert.equal(data.some(item => item.range.endsWith('A2') || item.range.endsWith('C2')), false, 'title and id are not rewritten');
});

test('clearing a field writes the empty value instead of skipping it', async () => {
  const f = await fixture({
    initialRow: ['id-1', '9780306406157', 'Original', 'Author', '', 'Present', '2026-01-01']
  });
  f.form.elements.notes.value = '';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  const data = JSON.parse(f.requests.find(request => request.url.includes('values:batchUpdate')).options.body).data;
  assert.deepEqual(data.map(item => item.range), ["'Books'!F2", "'Books'!P2"]);
  assert.equal(data[0].values[0][0], '');
});

test('editing ISBN writes only the normalized ISBN and updated_at', async () => {
  const f = await fixture();
  f.form.elements.isbn.value = '978-0-14-032872-1';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  const data = JSON.parse(f.requests.find(request => request.url.includes('values:batchUpdate')).options.body).data;
  assert.deepEqual(data.map(item => item.range), ["'Books'!B2", "'Books'!P2"]);
  assert.equal(data[0].values[0][0], '9780140328721');
});

test('adding a book refuses to append after headers change remotely', async () => {
  const f = await fixture();
  f.swapHeaders(1, 2);
  f.handlers['add:click']();
  f.form.elements.title.value = 'New arrival';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  assert.match(f.element('form-status').textContent, /headers changed/);
  assert.equal(f.requests.filter(request => request.url.includes(':append')).length, 0);
});

test('adding a book rejects an ISBN that appears remotely after the catalog loaded', async () => {
  const f = await fixture();
  f.changeRow(['id-2', '9780140328721', 'Remote addition', 'Author', '', '', '2026-01-02']);
  f.handlers['add:click']();
  f.form.elements.title.value = 'New arrival';
  f.form.elements.isbn.value = '9780140328721';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  assert.match(f.element('form-status').textContent, /already in the catalog/);
  assert.equal(f.requests.filter(request => request.url.includes(':append')).length, 0);
});

test('adding a book appends using the Sheet header order', async () => {
  const f = await fixture({ reordered: true });
  f.handlers['add:click']();
  f.form.elements.title.value = 'Reordered arrival';
  f.form.elements.isbn.value = '9780140328721';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  const row = appendedBook(f);
  assert.equal(row[0], 'Reordered arrival');
  assert.equal(row[1], '9780140328721');
  assert.equal(row[2], 'new-id');
  assert.ok(!Number.isNaN(Date.parse(row[6])), 'created_at');
  assert.ok(!Number.isNaN(Date.parse(row[15])), 'updated_at');
  assert.deepEqual(row.filter((_, index) => ![0, 1, 2, 6, 15].includes(index)), Array(12).fill(''));
});

test('a pending delete locks the editor and reports success only after verifying the row', async () => {
  let releaseDelete;
  const deleteGate = new Promise(resolve => { releaseDelete = resolve; });
  const f = await fixture({ deleteGate });
  await f.handlers['delete:click']();
  const deleting = f.handlers['delete:click']();
  assert.equal(f.element('delete').disabled, true);
  assert.equal(f.element('delete').textContent, 'Deleting…');
  assert.equal(f.element('save').disabled, true);
  assert.equal(f.element('cancel-edit').disabled, true);
  assert.equal(f.element('close-editor').disabled, true);
  assert.equal(f.element('edit-from-details').disabled, true);
  assert.equal(f.element('editor-body').inert, true);

  releaseDelete();
  await deleting;
  assert.equal(f.element('editor').open, false);
  assert.equal(f.element('cancel-edit').disabled, false);
  assert.equal(f.element('editor-body').inert, false);
});

test('a failed delete leaves the editor open and derives the Save button state', async () => {
  const f = await fixture({ deleteStatus: 500 });
  f.form.elements.title.value = 'Unsaved change';
  await f.handlers['delete:click']();
  await f.handlers['delete:click']();
  assert.equal(f.element('editor').open, true);
  assert.equal(f.element('save').disabled, false);
  assert.equal(f.element('delete').disabled, false);
  assert.match(f.element('form-status').textContent, /Save failed|could not be confirmed|Google Sheets request failed/);
});

test('delete clears every Sheet column, including custom ones', async () => {
  const f = await fixture({ customHeaders: ['shelf_mark'] });
  await f.handlers['delete:click']();
  await f.handlers['delete:click']();
  const clear = f.requests.find(request => request.url.includes('batchClear'));
  const ranges = JSON.parse(clear.options.body).ranges;
  assert.equal(ranges.length, 18);
  assert.equal(ranges.at(-1), "'Books'!R2");
});

test('saving reports a conflict when the row moves during the write', async () => {
  let releaseWrite;
  const writeGate = new Promise(resolve => { releaseWrite = resolve; });
  const f = await fixture({ writeGate });
  f.form.elements.title.value = 'Updated elsewhere';
  const saving = f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  for (let index = 0; index < 20 && !f.requests.some(request => request.url.includes('values:batchUpdate')); index++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  f.changeRow(['different-id', '9780306406157', 'Someone else', 'Author', '', '', '2026-01-01']);
  releaseWrite();
  await saving;
  assert.match(f.element('form-status').textContent, /moved in the Sheet while saving/);
  assert.equal(f.element('book-editor-fields').hidden, false, 'the editor stays open');
});

test('deleting reports a conflict when another row occupies the cleared row', async () => {
  const f = await fixture({ afterClear: () => ['other-id', '9780306406157', 'Someone else'] });
  await f.handlers['delete:click']();
  await f.handlers['delete:click']();
  assert.match(f.element('form-status').textContent, /moved in the Sheet while deleting/);
  assert.equal(f.element('editor').open, true, 'the editor stays open after a conflict');
});

test('manual lookup reports unavailable when both providers fail to return data', async () => {
  const f = await fixture({ googleFails: true, bookData: null });
  f.handlers['add:click']();
  f.form.elements.isbn.value = '9780140328721';
  await f.handlers['lookup:click']();
  assert.equal(f.element('lookup-status').textContent, 'Book lookup unavailable. Enter details manually.');
});

test('manual lookup reports no match when both providers succeed without data', async () => {
  const f = await fixture({ googleData: null, bookData: null });
  f.handlers['add:click']();
  f.form.elements.isbn.value = '9780140328721';
  await f.handlers['lookup:click']();
  assert.equal(f.element('lookup-status').textContent, 'No match found. You can enter the details manually.');
});

test('manual lookup fills Open Library description and series details', async () => {
  const f = await fixture({
    bookData: { title: 'Matilda', authors: [{ name: 'Roald Dahl' }], url: 'https://openlibrary.org/books/OL123M/Matilda' },
    editionData: { contributors: [{ name: 'Quentin Blake', role: 'Illustrator' }], series: ['Children’s books'], works: [{ key: '/works/OL12W' }] },
    workData: { description: 'A young reader discovers her powers.' }
  });
  f.handlers['add:click']();
  f.form.elements.isbn.value = '9780140328721';
  await f.handlers['lookup:click']();
  assert.equal(f.form.elements.series_name.value, 'Children’s books');
  assert.equal(f.form.elements.illustrator.value, 'Quentin Blake');
  assert.equal(f.form.elements.description.value, 'A young reader discovers her powers.');
});

test('library update expands a full sheet before adding header cells', async () => {
  const customHeaders = Array.from({ length: 20 }, (_, index) => 'custom_' + (index + 1));
  const f = await fixture({ legacy: true, customHeaders, columnCount: 26 });
  f.handlers['upgrade-library:click']();
  await f.handlers['confirm-upgrade:click']();
  const write = f.requests.find(request => request.url.endsWith(':batchUpdate'));
  const requests = JSON.parse(write.options.body).requests;
  const expansion = requests.findIndex(request => request.appendDimension);
  const cells = requests.findIndex(request => request.updateCells);
  assert.equal(requests[expansion].appendDimension.dimension, 'COLUMNS');
  assert.equal(requests[expansion].appendDimension.length, 11);
  assert.ok(expansion >= 0 && expansion < cells, 'dimension expansion comes before header cells');
});

test('library update does not expand a sheet with enough columns', async () => {
  const f = await fixture({ columnCount: 17 });
  f.handlers['upgrade-library:click']();
  await f.handlers['confirm-upgrade:click']();
  const write = f.requests.find(request => request.url.endsWith(':batchUpdate'));
  const requests = JSON.parse(write.options.body).requests;
  assert.equal(requests.some(request => request.appendDimension), false);
  assert.ok(requests.some(request => request.updateSheetProperties));
});

test('a row without an ID can be assigned one', async () => {
  const f = await fixture({ initialRow: ['', '9780306406157', 'Unsaved book', 'Author'], autoOpen: false });
  f.edit.onclick({ stopPropagation() {} });
  await new Promise(resolve => setImmediate(resolve));
  const write = f.requests.find(request => request.url.includes('values:batchUpdate'));
  assert.ok(write, 'the ID assignment writes to the Sheet');
  const data = JSON.parse(write.options.body).data;
  assert.equal(data.find(item => item.range.endsWith('A2')).values[0][0], 'new-id');
  assert.ok(!Number.isNaN(Date.parse(data.find(item => item.range.endsWith('P2')).values[0][0])));
});

test('illustrator appears in book details, can be edited, and is hidden when blank', async () => {
  const f = await fixture({ initialRow: ['id-1', '9780306406157', 'Original', 'Author', ...Array(12).fill(''), 'Quentin Blake'], autoOpen: false });
  f.element('books').children[0].onclick();
  assert.equal(f.element('book-details-illustrator').textContent, 'Illustrated by Quentin Blake');
  assert.equal(f.element('book-details-illustrator').hidden, false);
  f.handlers['edit-from-details:click']();
  assert.equal(f.form.elements.illustrator.value, 'Quentin Blake');
  f.form.elements.illustrator.value = '';
  await f.handlers['book-form:submit']({ preventDefault() {}, currentTarget: f.form });
  const data = JSON.parse(f.requests.find(r => r.url.includes('values:batchUpdate')).options.body).data;
  assert.equal(data.find(item => item.range.endsWith('Q2')).values[0][0], '');
  assert.equal(f.element('book-details-illustrator').hidden, true);
});

test('library search matches illustrator names in both layouts', async () => {
  for (const mobile of [true, false]) {
    const f = await fixture({ mobile, autoOpen: false, initialRow: ['id-1', '9780306406157', 'Original', 'Author', ...Array(12).fill(''), 'Quentin Blake'] });
    f.element('search').value = 'quentin';
    f.handlers['search:input']();
    assert.equal(f.element(mobile ? 'books' : 'catalog-rows').children.length, 1);
  }
});

test('a library from before illustrator support can add just the new column', async () => {
  const f = await fixture({ preIllustrator: true, columnCount: 16 });
  f.element('books').children[0].onclick();
  assert.equal(f.element('book-details-illustrator').hidden, true);
  f.handlers['upgrade-library:click']();
  await f.handlers['confirm-upgrade:click']();
  const requests = JSON.parse(f.requests.find(r => r.url.endsWith(':batchUpdate')).options.body).requests;
  assert.equal(requests[0].appendDimension.length, 1);
  const cells = requests.find(request => request.updateCells).updateCells;
  assert.equal(cells.start.columnIndex, 16);
  assert.deepEqual(cells.rows[0].values.map(v => v.userEnteredValue.stringValue), ['illustrator']);
});

test('book navigation follows filtered, sorted library results in both layouts', async () => {
  for (const mobile of [true, false]) {
    const f = await fixture({ mobile, autoOpen: false, initialRow: ['id-1', '', 'Zebra', 'Author'],
      additionalRows: [['id-2', '', 'Ant', 'Author'], ['id-3', '', 'Bear', 'Author'], ['id-4', '', 'Excluded', 'Other']] });
    f.element('search').value = 'Author';
    f.handlers['search:input']();
    if (mobile) {
      f.element('library-sort').value = 'title';
      f.handlers['library-sort:change']();
    } else {
      const titleSort = f.element('catalog-table').querySelector('[data-sort]').querySelector('button');
      titleSort.onclick();
      titleSort.onclick();
    }
    const list = f.element(mobile ? 'books' : 'catalog-rows');
    list.children[0].onclick();
    assert.equal(f.element('book-navigation').hidden, false);
    assert.equal(f.element('book-navigation-position').textContent, '1 of 3');
    assert.equal(f.element('previous-book').disabled, false);
    assert.equal(f.element('book-details-title').textContent, mobile ? 'Ant' : 'Zebra');
    f.handlers['previous-book:click']();
    assert.equal(f.element('book-navigation-position').textContent, '3 of 3');
    assert.equal(f.element('book-details-title').textContent, mobile ? 'Zebra' : 'Ant');
    assert.equal(f.element('next-book').disabled, false);
    f.handlers['next-book:click']();
    assert.equal(f.element('book-navigation-position').textContent, '1 of 3');
    f.element('editor-body').scrollTop = 100;
    f.handlers['next-book:click']();
    assert.equal(f.element('editor').open, true);
    assert.equal(f.element('book-navigation-position').textContent, '2 of 3');
    assert.equal(f.element('book-details-title').textContent, 'Bear');
    assert.equal(f.element('editor-body').scrollTop, 0);
    f.handlers['edit-from-details:click']();
    assert.equal(f.element('book-navigation').hidden, true);
    f.handlers['next-book:click']();
    assert.equal(f.form.elements.title.value, 'Bear');
    f.handlers['cancel-edit:click']();
    assert.equal(f.element('book-navigation').hidden, false);
    f.handlers['next-book:click']();
    assert.equal(f.element('book-navigation-position').textContent, '3 of 3');
    assert.equal(f.element('next-book').disabled, false);
    f.handlers['next-book:click']();
    assert.equal(f.element('book-navigation-position').textContent, '1 of 3');
    f.handlers['previous-book:click']();
    assert.equal(f.element('book-navigation-position').textContent, '3 of 3');
  }
});

test('a single matching book has no navigation controls', async () => {
  const f = await fixture({ autoOpen: false, additionalRows: [['id-2', '', 'Different', 'Other']] });
  f.element('search').value = 'Original';
  f.handlers['search:input']();
  f.element('books').children[0].onclick();
  assert.equal(f.element('book-navigation').hidden, true);
  assert.equal(f.element('next-book').disabled, true);
  f.handlers['previous-book:click']();
  f.handlers['next-book:click']();
  assert.equal(f.element('book-details-title').textContent, 'Original');
});

test('left and right arrow keys browse books only in the detail view', async () => {
  const f = await fixture({ autoOpen: false, mobile: false,
    additionalRows: [['id-2', '', 'Second', 'Author'], ['id-3', '', 'Third', 'Author']] });
  function keypress(key, options = {}) {
    let prevented = false;
    f.handlers['editor:keydown']({ key, preventDefault() { prevented = true; }, ...options });
    return prevented;
  }
  assert.equal(keypress('ArrowRight'), false);
  f.element('catalog-rows').children[0].onclick();
  assert.equal(keypress('ArrowLeft'), true);
  assert.equal(f.element('book-navigation-position').textContent, '3 of 3');
  assert.equal(keypress('ArrowRight'), true);
  assert.equal(f.element('book-navigation-position').textContent, '1 of 3');
  assert.equal(keypress('ArrowRight'), true);
  assert.equal(f.element('book-navigation-position').textContent, '2 of 3');
  assert.equal(keypress('ArrowRight', { metaKey: true }), false);
  assert.equal(keypress('ArrowRight', { target: { closest: () => true } }), false);
  assert.equal(keypress('ArrowUp'), false);
  assert.equal(f.element('book-navigation-position').textContent, '2 of 3');
  f.handlers['edit-from-details:click']();
  assert.equal(keypress('ArrowRight'), false);
  assert.equal(f.form.elements.title.value, 'Second');
  f.handlers['cancel-edit:click']();
  assert.equal(keypress('ArrowRight'), true);
  assert.equal(f.element('book-navigation-position').textContent, '3 of 3');
  assert.equal(keypress('ArrowRight'), true);
  assert.equal(f.element('book-navigation-position').textContent, '1 of 3');
  assert.equal(keypress('ArrowLeft'), true);
  assert.equal(f.element('book-navigation-position').textContent, '3 of 3');
  f.element('editor').close();
  assert.equal(keypress('ArrowRight'), false);
});

test('arrow-key shortcuts focus the new book title without highlighting navigation buttons', async () => {
  const f = await fixture({ autoOpen: false, mobile: false,
    additionalRows: [['id-2', '', 'Second', 'Author']] });
  let focused;
  for (const id of ['book-details-title', 'previous-book', 'next-book']) {
    f.element(id).focus = () => { focused = id; };
  }
  f.element('catalog-rows').children[0].onclick();
  assert.equal(focused, 'book-details-title');
  f.handlers['editor:keydown']({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(f.element('book-details-title').textContent, 'Second');
  assert.equal(focused, 'book-details-title');
  f.handlers['next-book:click']({ detail: 1 });
  assert.equal(focused, 'book-details-title');
  // A button explicitly activated with Tab/Enter or Space keeps its focus indicator.
  f.handlers['previous-book:click']({ detail: 0 });
  assert.equal(focused, 'previous-book');
  f.handlers['editor:keydown']({ key: 'ArrowLeft', preventDefault() {} });
  assert.equal(focused, 'book-details-title');
});

test('scan can show a custom column and hide the title without empty separators', async () => {
  const f = await fixture({
    customHeaders: ['rating'],
    initialRow: ['id-1', '9780140328721', 'Matilda', 'Roald Dahl', ...Array(13).fill(''), 'Excellent']
  });
  const rows = f.element('scan-fields');
  rows.children[0].querySelector('.field-remove').onclick();
  rows.children[1].querySelector('.field-add').onclick();
  assert.equal(f.element('field-picker').open, true);
  f.element('field-choices').children.find(choice => choice.textContent === 'Rating').onclick();
  assert.equal(f.element('field-picker').open, false);
  assert.equal(f.element('scan-preview').children[0].querySelector('small').textContent, 'Rating: Excellent');
  const result = await scanMatilda(f);
  const match = result.querySelector('.owned-book');
  assert.equal(match.querySelector('strong').textContent, 'Roald Dahl');
  assert.equal(match.querySelector('small').textContent, 'Rating: Excellent');
  assert.ok(!match.textContent.includes('Matilda'));
});

test('moving tags to a new line keeps the preview and actual scan identical', async () => {
  const f = await fixture({
    initialRow: ['id-1', '9780140328721', 'Matilda', 'Roald Dahl', ...Array(12).fill(''), 'Quentin Blake']
  });
  const lines = f.element('scan-fields');
  f.element('scan-add-line').onclick();
  assert.equal(lines.children.length, 4);
  const grip = lines.children[1].querySelectorAll('.field-grip')[1];
  grip.setPointerCapture = () => {};
  const tag = lines.children[1].querySelectorAll('.field-tag')[1];
  tag.style = {};
  lines.children.forEach((row, index) => { row.getBoundingClientRect = () => ({ bottom: (index + 1) * 60 }); });
  grip.onpointerdown({ button: 0, pointerId: 1, clientX: 80, clientY: 80 });
  grip.onpointermove({ pointerId: 1, clientX: 50, clientY: 210 });
  grip.onpointerup({ type: 'pointerup', pointerId: 1 });
  const preview = f.element('scan-preview').children[0].querySelector('.owned-book');
  assert.deepEqual(preview.querySelectorAll('small').map(node => node.textContent), ['Roald Dahl', 'Quentin Blake']);
  const match = (await scanMatilda(f)).querySelector('.owned-book');
  assert.equal(match.textContent, preview.textContent);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { hasPageElement, installTemplates } = require('./helpers/templates.cjs');

test('main navigation includes Loans and the Loans view has a labeled status dropdown', () => {
  assert.ok(hasPageElement('#mode-toggle #mode-loans[aria-controls="loans-view"]'));
  assert.ok(hasPageElement('#loans-view[aria-labelledby="loans-title"]'));
  assert.ok(hasPageElement('#loans-view label[for="loans-filter"]'));
  for (const filter of ['active', 'overdue', 'returned']) {
    assert.ok(hasPageElement(`#loans-filter option[value="${filter}"]`));
  }
  assert.ok(hasPageElement('#loans-view .catalog-search .search-wrap #loans-search'));
  assert.ok(hasPageElement('#loans-list.loan-list'));
});

test('checkout dialog exposes labeled copy search, borrower and due date fields', () => {
  assert.ok(hasPageElement('dialog#loan-dialog[aria-labelledby="loan-dialog-title"]'));
  assert.ok(hasPageElement('#loan-dialog label #loan-copy-search'));
  assert.ok(hasPageElement('#loan-dialog label #loan-borrower'));
  assert.ok(hasPageElement('#loan-dialog input#loan-borrower[required]'));
  assert.ok(hasPageElement('#loan-dialog label #loan-due-on'));
  assert.ok(hasPageElement('#loan-dialog input#loan-due-on[type="date"]'));
  assert.ok(hasPageElement('#book-details-content #book-lending'));
});

function element(tagName) {
  return {
    tagName, children: [], dataset: {}, attributes: {}, value: '', hidden: false, disabled: false,
    get textContent() { return (this.text || '') + this.children.map(child => child.textContent).join(' '); },
    set textContent(value) { this.text = String(value); this.children = []; },
    addEventListener(type, listener) { this['on' + type] = listener; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    contains(node) { return this === node || this.children.some(child => child.contains(node)); },
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name] ?? null; },
    removeAttribute(name) { delete this.attributes[name]; },
    querySelectorAll(selector) {
      const matches = child => selector.startsWith('[') ? child.getAttribute(selector.slice(1, -1)) !== null : child.tagName === selector;
      return this.children.flatMap(child => [...(matches(child) ? [child] : []), ...child.querySelectorAll(selector)]);
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
    reset() {},
    showModal() { this.open = true; },
    close() { this.open = false; this.onclose?.(); },
    focus() {},
  };
}

function fixture({ actions = {}, books = [], loans = [], dateTimeFormat = Intl.DateTimeFormat, ...overrides } = {}) {
  const elements = new Map();
  const document = { body: element('body'), createElement: element };
  const get = id => {
    if (!elements.has(id)) {
      const control = element();
      control.focus = () => { document.activeElement = control; };
      elements.set(id, control);
    }
    return elements.get(id);
  };
  document.getElementById = get;
  installTemplates(get);
  const savedSettings = new Map();
  let id = 0;
  const createView = runInNewContext(
    readFileSync(join(__dirname, '../assets/js/table-controls.js'), 'utf8') + '\n' + readFileSync(join(__dirname, '../assets/js/loan-view.js'), 'utf8') + '\ncreateLoanView;',
    {
      document,
      window: {
        matchMedia: () => ({ matches: true }), addEventListener() {},
        getComputedStyle: () => ({ paddingLeft: '12', paddingRight: '12' })
      },
      localStorage: { getItem: key => savedSettings.get(key) ?? null, setItem: (key, value) => savedSettings.set(key, value), removeItem: key => savedSettings.delete(key) },
      crypto: { randomUUID: () => 'attempt-' + ++id },
      Intl: { DateTimeFormat: dateTimeFormat },
    },
  );
  const byBook = new Map(books.map(book => [book.id, loans.filter(loan => loan.bookId === book.id)]));
  const view = createView(actions);
  const state = {
    visible: true, connected: true, canEdit: true, busy: false, loading: false, error: '', notice: '',
    data: { exists: true, loans, byBook, issues: [], timeZone: 'UTC' },
    books, book: null, ...overrides,
  };
  view.render(state);
  return { get, view, state, document, savedSettings };
}

const book = id => ({
  id, title: 'The Library Book', author: 'Susan Orlean', isbn: '9781476740195',
  shelf_location: id === 'first' ? 'Hall' : 'Office', publisher: 'Simon & Schuster', publication_year: '2018',
});

const loan = (borrower, dueOn = '', { overdue = false, returnedAt = '' } = {}) => ({
  id: borrower, bookId: 'first', checkedOutAt: '2026-11-10T12:00:00.000Z', borrower, dueOn,
  titleAtCheckout: 'Previous title', overdue, returnedAt,
});

test('the active view puts overdue and dated loans ahead of undated loans', () => {
  const { get } = fixture({ books: [book('first')], loans: [
    loan('Undated'), loan('Soon', '2026-12-07'), loan('Past', '2026-12-04', { overdue: true }),
    loan('Returned borrower', '', { returnedAt: '2026-12-01T17:00:00.000Z' }),
  ] });
  assert.deepEqual(get('loans-list').children.map(row => row.children[1].textContent.trim()), ['Past', 'Soon', 'Undated']);
  get('loans-filter').value = 'returned';
  get('loans-filter').onchange();
  assert.match(get('loans-list').textContent, /Returned borrower/);
  get('loans-search').value = 'other borrower';
  get('loans-search').oninput();
  assert.equal(get('loans-list').children.length, 0);
});

test('a viewer sees the copy’s checkout and return dates without lending controls', () => {
  const { get } = fixture({
    canEdit: false, books: [book('first')], book: book('first'),
    loans: [loan('Previous borrower', '2026-11-30', { returnedAt: '2026-12-01T17:00:00.000Z' })],
  });
  assert.equal(get('loans-new').hidden, true);
  assert.equal(get('book-lending-action').hidden, true);
  assert.match(get('book-lending-history').textContent, /Previous borrower/);
  assert.match(get('book-lending-history').textContent, /Nov 10, 2026/);
  assert.match(get('book-lending-history').textContent, /Dec 1, 2026/);
  const dates = get('book-lending-history').children[0].children[1];
  assert.equal(dates.tagName, 'dl');
  assert.deepEqual(dates.children.map(group => group.children.map(field => field.tagName)), [
    ['dt', 'dd'], ['dt', 'dd'], ['dt', 'dd'],
  ]);
  assert.deepEqual(dates.children.map(group => group.children[0].textContent), ['Returned', 'Checked out', 'Due']);
});

test('checkout picks the exact copy among duplicate ISBNs and retries the same loan ID', async () => {
  const attempts = [];
  const { get } = fixture({ books: [book('first'), book('second')], actions: {
    async checkout(details) {
      attempts.push({ ...details });
      if (attempts.length === 1) throw new Error('Review the spreadsheet and retry.');
    },
  } });
  get('loans-new').onclick();
  get('loan-copy-search').value = '9781476740195';
  get('loan-copy-search').oninput();
  const copies = get('loan-copy-list').children;
  assert.match(copies[0].textContent, /Hall/);
  assert.match(copies[1].textContent, /Office/);
  copies[1].children[0].onchange();
  get('loan-borrower').value = '  Jules  ';
  get('loan-due-on').value = '2026-12-14';
  const submit = () => get('loan-form').onsubmit({ preventDefault() {} });
  await submit();
  assert.equal(get('loan-dialog').open, true);
  assert.match(get('loan-form-error').textContent, /retry/);
  await submit();
  const expected = { bookId: 'second', loanId: 'attempt-1', borrower: 'Jules', dueOn: '2026-12-14' };
  assert.deepEqual(attempts, [expected, expected]);
  assert.equal(get('loan-dialog').open, false);
});


test('updates outside Loans leave the ledger untouched and preserve its filters', () => {
  const { get, state, view } = fixture({ books: [book('first')], loans: [
    loan('Reader'), loan('Returned reader', '', { returnedAt: '2026-12-01T17:00:00.000Z' }),
  ] });
  get('loans-filter').value = 'returned';
  get('loans-filter').onchange();
  get('loans-search').value = 'Returned reader';
  get('loans-search').oninput();
  const displayedRow = get('loans-list').children[0];
  view.render({ ...state, visible: false, notice: 'Another operation updated.' });
  assert.equal(get('loans-list').children[0], displayedRow);
  view.render(state);
  assert.match(get('loans-list').textContent, /Returned reader/);
  assert.equal(get('loans-search').value, 'Returned reader');
});

test('the ledger reuses date formatters for rows and status updates', () => {
  let formatterCount = 0;
  class DateTimeFormat extends Intl.DateTimeFormat {
    constructor(...args) {
      super(...args);
      formatterCount += 1;
    }
  }
  const { state, view } = fixture({ dateTimeFormat: DateTimeFormat, books: [book('first')], loans: [
    loan('First reader', '2026-12-14'), loan('Second reader', '2026-12-16'),
  ] });
  view.render({ ...state, notice: 'Loans refreshed.' });
  assert.ok(formatterCount <= 2, 'At most one formatter per timezone');
});

test('book details name the current borrower and indicate overdue loans', () => {
  const current = book('first');
  const { get } = fixture({ books: [current], book: current,
    loans: [loan('Current reader', '2026-12-01', { overdue: true })],
  });
  assert.match(get('book-lending-status').textContent, /On loan to Current reader.*overdue/i);
});


test('returning from book details restores focus to the loan action', async () => {
  const current = book('first');
  const active = loan('Current reader');
  const completed = { ...active, returnedAt: '2026-12-06T18:00:00.000Z' };
  const f = fixture({ visible: false, books: [current], book: current, loans: [active], actions: {
    async returnLoan() {
      f.view.render({ ...f.state, busy: true });
      f.document.activeElement = f.document.body;
      f.view.render({ ...f.state, data: {
        ...f.state.data, loans: [completed], byBook: new Map([[current.id, [completed]]]),
      } });
    },
  } });
  const action = f.get('book-lending-action');
  action.focus();
  await action.onclick();
  assert.equal(f.document.activeElement, action);
  assert.equal(action.textContent, 'New loan');
});

test('background refresh keeps cached loans visible without a loading message', () => {
  const { get } = fixture({ loading: true, books: [book('first')], loans: [loan('Reader')] });
  assert.equal(get('loans-status').hidden, true);
  assert.match(get('loans-list').textContent, /Reader/);
});

test('cached editor controls retain their space while permission and loans refresh', () => {
  const { get } = fixture({
    canEdit: false, showEditingControls: true, checkingEditAccess: true, loading: true,
    books: [book('first')], loans: [loan('Reader')],
  });
  assert.equal(get('loans-new').hidden, false);
  assert.equal(get('loans-new').disabled, true);
  assert.equal(get('loans-new').attributes['data-awaiting'], 'true');
  const returnButton = get('loans-list').children[0].children[3];
  assert.equal(returnButton.textContent, 'Mark returned');
  assert.equal(returnButton.disabled, true);
  assert.equal(returnButton.attributes['data-awaiting'], 'true');
});

test('desktop loan headers sort in both directions and remain visible for empty filters', () => {
  const { get } = fixture({ books: [book('first')], loans: [loan('Zoe'), loan('Amy')] });
  const table = get('loans-table');
  const header = table.querySelectorAll('[data-sort]')[1];
  const names = () => get('loans-table-rows').children.map(row => row.children[1].textContent);
  header.querySelector('button').onclick();
  assert.deepEqual(names(), ['Amy', 'Zoe']);
  assert.equal(header.getAttribute('aria-sort'), 'ascending');
  header.querySelector('button').onclick();
  assert.deepEqual(names(), ['Zoe', 'Amy']);
  assert.equal(header.getAttribute('aria-sort'), 'descending');
  get('loans-filter').value = 'overdue';
  get('loans-filter').onchange();
  assert.equal(table.hidden, false);
  assert.equal(get('loans-table-rows').children.length, 0);
  assert.equal(table.querySelectorAll('th').length, 5);
  assert.equal(get('loans-empty').textContent, 'No loans are overdue.');
});

test('loan column resizing uses the shared keyboard controls and its own saved widths', () => {
  const { get, savedSettings } = fixture();
  const table = get('loans-table');
  const headers = table.querySelectorAll('th');
  const columns = table.querySelectorAll('col');
  table.parentElement = { clientWidth: 800 };
  headers.forEach((header, index) => {
    columns[index].style = {};
    header.getBoundingClientRect = () => ({ width: parseFloat(columns[index].style.width) || 160 });
    const button = header.querySelector('.sort-button');
    if (button) button.scrollWidth = 60;
  });
  const handle = headers[0].querySelector('.column-resize');
  handle.onkeydown({ key: 'ArrowRight', preventDefault() {} });
  const widths = JSON.parse(savedSettings.get('annas-annals-loan-column-widths'));
  assert.equal(widths[0], 172);
  assert.equal(widths[1], 148);
  assert.equal(savedSettings.has('annas-annals-column-widths'), false);
  handle.onkeydown({ key: 'Enter', preventDefault() {} });
  assert.equal(savedSettings.has('annas-annals-loan-column-widths'), false);
  assert.equal(columns[0].style.width, '');
});

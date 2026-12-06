'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const headers = ['loan_id', 'book_id', 'borrower', 'checked_out_at', 'due_on', 'returned_at', 'title_at_checkout'];
const metadata = { sheetId: 7, timeZone: 'America/Los_Angeles' };
const now = new Date('2026-12-06T06:00:00.000Z');
const attempt = { bookId: 'b1', loanId: 'l1', borrower: '=1+1', dueOn: '2026-12-05', now };

function sheet({ rows = [headers], books = [['title', 'id'], ['The Book', 'b1']], present = true,
  beforeWrite, afterWrite } = {}) {
  const state = { rows: structuredClone(rows), books: structuredClone(books), writes: 0, loanReads: 0, present };
  state.api = async (path, options) => {
    if (path.startsWith('?ranges=')) {
      const query = new URLSearchParams(path.slice(1));
      assert.deepEqual(query.getAll('ranges'), ["'Loans'"]);
      assert.equal(query.get('fields'),
        'sheets(properties(sheetId),data(startRow,startColumn,rowData(values(effectiveValue,formattedValue))))');
      if (!state.present) throw new Error('Loans tab was removed');
      state.loanReads++;
      return { sheets: [{ properties: { sheetId: metadata.sheetId }, data: [{
        rowData: state.rows.map(row => ({ values: Array.from(row, value => {
          if (value == null || value === '') return {};
          if (typeof value === 'object') {
            return { effectiveValue: { numberValue: value.numberValue }, formattedValue: value.formattedValue };
          }
          const effectiveValue = typeof value === 'number' ? { numberValue: value } : { stringValue: value };
          return { effectiveValue, formattedValue: String(value) };
        }) }))
      }] }] };
    }
    if (path.startsWith('?fields=')) {
      return {
        properties: { timeZone: metadata.timeZone },
        sheets: [
          { properties: { title: 'Books', sheetId: 0 } },
          ...(state.present ? [{ properties: { title: 'Loans', sheetId: 7 } }] : [])
        ]
      };
    }
    if (decodeURIComponent(path) === "/values/'Books'!A:ZZ") {
      return { values: structuredClone(state.books) };
    }
    assert.equal(path, ':batchUpdate');
    assert.equal(options.method, 'POST');
    const { requests } = JSON.parse(options.body);
    state.writes++;
    beforeWrite?.(state);
    const create = requests.find(request => request.addSheet);
    if (create) {
      if (state.present) throw new Error('A Loans tab already exists');
      assert.equal(create.addSheet.properties.gridProperties.frozenRowCount, 1);
      state.present = true;
    }
    for (const { appendCells, updateCells } of requests) {
      if (appendCells) {
        assert.equal(appendCells.sheetId, metadata.sheetId);
        assert.equal(appendCells.fields, 'userEnteredValue');
        for (const row of appendCells.rows) {
          state.rows.push(row.values.map(cell => cell.userEnteredValue?.stringValue ?? ''));
        }
      }
      if (updateCells) {
        assert.equal(updateCells.fields, 'userEnteredValue');
        const { rowIndex, columnIndex } = updateCells.start;
        state.rows[rowIndex] ||= [];
        updateCells.rows.forEach((row, offset) => {
          row.values.forEach((cell, col) => {
            state.rows[rowIndex + offset][columnIndex + col] = cell.userEnteredValue?.stringValue ?? '';
          });
        });
      }
    }
    afterWrite?.(state);
    return { replies: requests.map(() => ({})) };
  };
  return state;
}

test('parses moved headers, Sheets serial dates and ISO timestamps in the workbook time zone', async () => {
  const loans = require('../assets/js/loans.js');
  const state = sheet({ rows: [
    ['book_id', 'borrower', 'checked_out_at', 'title_at_checkout', 'due_on', 'returned_at', 'loan_id', 'custom'],
    ['b1', 'First', 46361.5, 'Snapshot', 46361, '', 'l1', 'untouched'],
    ['b1', 'Second', '2026-12-04T12:34:00-05:00', '', '', '2026-12-05T04:00:00Z', 'l2']
  ] });
  const data = await loans.read(state.api, metadata, now);
  assert.equal(data.exists, true);
  assert.equal(data.timeZone, 'America/Los_Angeles');
  assert.deepEqual(data.issues, []);
  assert.deepEqual(data.byBook.get('b1'), [
    { id: 'l1', bookId: 'b1', borrower: 'First', checkedOutAt: '2026-12-05T20:00:00.000Z',
      dueOn: '2026-12-05', returnedAt: '', titleAtCheckout: 'Snapshot', overdue: false },
    { id: 'l2', bookId: 'b1', borrower: 'Second', checkedOutAt: '2026-12-04T17:34:00.000Z',
      dueOn: '', returnedAt: '2026-12-05T04:00:00.000Z', titleAtCheckout: '', overdue: false }
  ]);
  const nextDay = await loans.read(state.api, metadata, new Date('2026-12-06T08:00:00.000Z'));
  assert.equal(nextDay.loans[0].overdue, true);
});

test('names malformed and duplicate loan rows and blocks unresolved active copies', async () => {
  const loans = require('../assets/js/loans.js');
  const state = sheet({ rows: [
    headers,
    ['a', 'b1', 'Pat', '2026-02-31T10:00:00Z', ''],
    ['duplicate', 'b2', 'Pat', '2026-12-04T10:00:00Z', '', ''],
    ['duplicate', 'b3', 'Pat', '2026-12-04T10:00:00Z', '', '2026-12-04T15:00:00Z'],
    ['valid', 'b4', 'Pat', '2026-12-04T10:00:00Z', '', ''],
    ['valid2', 'b4', 'Pat', '2026-12-04T10:00:00Z', '', ''],
    ['returned-error', 'b5', '', '2026-12-04T10:00:00Z', '', '2026-12-04T15:00:00Z']
  ] });
  const data = await loans.read(state.api, metadata, now);
  assert.deepEqual(data.loans.map(loan => loan.id), ['valid', 'valid2']);
  assert.ok(data.issues.some(issue => /row 2.*checked_out_at/i.test(issue)));
  assert.ok(data.issues.some(issue => /rows 3, 4.*duplicate loan_id/i.test(issue)));
  assert.ok(data.issues.some(issue => /rows 5, 6.*active loans/i.test(issue)));
  assert.ok(data.issues.some(issue => /row 7.*borrower/i.test(issue)));
  assert.deepEqual(['b1', 'b2', 'b3', 'b4', 'b5'].map(id => loans.hasOpenLoan(data, id)),
    [true, true, false, true, false]);
});

test('treats known absence as empty and explains unrecognized or ambiguous headers', async () => {
  const loans = require('../assets/js/loans.js');
  const absent = await loans.read(() => assert.fail('Known absence needs no values request'), { ...metadata, sheetId: null });
  assert.equal(absent.exists, false);
  assert.deepEqual(absent.loans, []);
  const malformed = sheet({ rows: [[...headers.filter(name => name !== 'due_on'), 'book_id']] });
  await assert.rejects(loans.read(malformed.api, metadata), /Loans.*missing.*due_on.*duplicate.*book_id.*refresh/i);
});

test('creates and initializes a missing frozen Loans tab and accepts repeated enable', async () => {
  const loans = require('../assets/js/loans.js');
  const definition = loans.definition();
  assert.equal(definition.properties.title, 'Loans');
  assert.equal(definition.properties.gridProperties.frozenRowCount, 1);
  assert.deepEqual(definition.data[0].rowData[0].values.map(cell => cell.userEnteredValue.stringValue), headers);
  const state = sheet({ present: false, rows: [] });
  await loans.enable(state.api);
  await loans.enable(state.api);
  assert.deepEqual(state.rows, [headers]);
  assert.deepEqual(state.books, [['title', 'id'], ['The Book', 'b1']]);
  assert.equal(state.writes, 1);
});

test('recognizes a concurrent setup without overwriting the existing Loans tab', async () => {
  const loans = require('../assets/js/loans.js');
  const state = sheet({ present: false, rows: [], beforeWrite(state) {
    state.present = true;
    state.rows = [headers, ['kept', 'b1', 'Pat', '2026-12-04T10:00:00Z']];
  } });
  assert.deepEqual(await loans.enable(state.api), metadata);
  assert.equal(state.rows[1][0], 'kept');
});

test('checkout reuses its ID after an append succeeded despite a lost response', async () => {
  const loans = require('../assets/js/loans.js');
  const reordered = ['checked_out_at', 'custom', 'due_on', 'book_id', 'loan_id', 'title_at_checkout', 'returned_at', 'borrower'];
  const state = sheet({ rows: [reordered, ['2026-12-04T12:00:00Z', '=LOOKUP()', '', 'other', 'old', '', '', 'Pat']],
    afterWrite() { throw new Error('response lost'); } });
  const confirmed = await loans.checkout(state.api, metadata, attempt);
  assert.deepEqual(confirmed, {
    id: 'l1', bookId: 'b1', borrower: '=1+1', checkedOutAt: '2026-12-06T06:00:00.000Z',
    dueOn: '2026-12-05', returnedAt: '', titleAtCheckout: 'The Book', overdue: false
  });
  assert.equal(state.rows[1][1], '=LOOKUP()');
  assert.deepEqual(state.rows[2], ['2026-12-06T06:00:00.000Z', '', '2026-12-05', 'b1', 'l1', 'The Book', '', '=1+1']);
  await loans.checkout(state.api, metadata, { ...attempt, now: new Date('2026-12-06T06:10:00.000Z') });
  assert.equal(state.writes, 1);
});

test('checkout rejects duplicate book IDs, invalid deadlines, and unresolved active records', async () => {
  const loans = require('../assets/js/loans.js');
  const copiedId = sheet({ books: [['id', 'title'], ['b1', 'First'], ['b1', 'Second']] });
  await assert.rejects(loans.checkout(copiedId.api, metadata, attempt), /Books.*duplicate.*b1/i);
  assert.equal(copiedId.writes, 0);
  const available = sheet();
  await assert.rejects(loans.checkout(available.api, metadata, { ...attempt, dueOn: '2026-02-30' }), /valid due date/i);
  assert.equal(available.writes, 0);
  const malformed = sheet({ rows: [headers, ['', 'b1', 'Pat', '2026-12-04']] });
  await assert.rejects(loans.checkout(malformed.api, metadata, attempt), /active loan.*review.*Loans/i);
  assert.equal(malformed.writes, 0);
});

test('checkout detects a competing loan that appears during the append', async () => {
  const loans = require('../assets/js/loans.js');
  const state = sheet({ beforeWrite(state) {
    state.rows.push(['competing', 'b1', 'Pat', '2026-12-04T10:00:00Z']);
  } });
  await assert.rejects(loans.checkout(state.api, metadata, attempt), /conflicting.*active loans.*review/i);
  assert.equal(state.rows.length, 3);
});

test('return finds a sorted loan by its ID and changes just the return field', async () => {
  const loans = require('../assets/js/loans.js');
  const state = sheet({ rows: [
    ['borrower', 'loan_id', 'returned_at', 'book_id', 'due_on', 'checked_out_at', 'title_at_checkout', 'custom'],
    ['Second', 'l2', '', 'b1', '', '2026-12-04T10:00:00Z', 'Book', '=LOOKUP()'],
    ['First', 'l1', '', 'orphan', '', '2026-12-04T11:00:00Z', 'Former book', '=LOOKUP()']
  ], afterWrite() { throw new Error('response lost'); } });
  const returned = await loans.returnLoan(state.api, metadata, { id: 'l1', bookId: 'orphan', now });
  assert.equal(returned.returnedAt, '2026-12-06T06:00:00.000Z');
  assert.deepEqual(state.rows[1], ['Second', 'l2', '', 'b1', '', '2026-12-04T10:00:00Z', 'Book', '=LOOKUP()']);
  assert.deepEqual(state.rows[2], ['First', 'l1', '2026-12-06T06:00:00.000Z', 'orphan', '', '2026-12-04T11:00:00Z', 'Former book', '=LOOKUP()']);
  const priorReturn = await loans.returnLoan(state.api, metadata, { id: 'l1', bookId: 'orphan', now: new Date('2026-12-07') });
  assert.equal(priorReturn.returnedAt, returned.returnedAt);
  assert.equal(state.writes, 1);
});

test('return rejects a replaced or duplicate loan ID without writing', async () => {
  const loans = require('../assets/js/loans.js');
  const row = ['l1', 'other', 'First', '2026-12-04T11:00:00Z'];
  for (const rows of [[headers, row], [headers, row, row]]) {
    const state = sheet({ rows });
    await assert.rejects(loans.returnLoan(state.api, metadata, { id: 'l1', bookId: 'b1', now }),
      /loan.*(changed|duplicate).*review/i);
    assert.equal(state.writes, 0);
  }
});

test('return reports a positional write conflict when the sheet sorts during the update', async () => {
  const loans = require('../assets/js/loans.js');
  const state = sheet({ rows: [
    headers,
    ['l1', 'b1', 'First', '2026-12-04T11:00:00Z'],
    ['l2', 'b2', 'Second', '2026-12-04T10:00:00Z']
  ], beforeWrite(state) { [state.rows[1], state.rows[2]] = [state.rows[2], state.rows[1]]; } });
  await assert.rejects(loans.returnLoan(state.api, metadata, { id: 'l1', bookId: 'b1', now }),
    /return could not be confirmed.*refresh.*review.*Loans/i);
});

test('formatted numeric loan IDs and book IDs can protect and return the matching copy', async () => {
  const loans = require('../assets/js/loans.js');
  const state = sheet({
    books: [['title', 'id'], ['The Book', '00123']],
    rows: [headers, [
      { numberValue: 77, formattedValue: '00077' },
      { numberValue: 123, formattedValue: '00123' },
      'Pat',
      { numberValue: 46361.5, formattedValue: '12/5/2026 12:00 PM' }
    ]]
  });
  const data = await loans.read(state.api, metadata, now);
  assert.equal(state.loanReads, 1);
  assert.equal(data.byBook.get('00123')?.[0].id, '00077');
  assert.equal(data.byBook.get('00123')?.[0].checkedOutAt, '2026-12-05T20:00:00.000Z');
  assert.equal(loans.hasOpenLoan(data, '00123'), true);
  await assert.rejects(loans.checkout(state.api, metadata, { ...attempt, bookId: '00123' }), /active loan/i);
  assert.equal(state.writes, 0);
  const returned = await loans.returnLoan(state.api, metadata, { id: '00077', bookId: '00123', now });
  assert.equal(returned.returnedAt, '2026-12-06T06:00:00.000Z');
});

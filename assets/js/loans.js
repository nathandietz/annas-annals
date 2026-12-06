'use strict';

const loanSheet = (() => {
  const title = 'Loans';
  const headers = ['loan_id', 'book_id', 'borrower', 'checked_out_at', 'due_on', 'returned_at', 'title_at_checkout'];
  const metadataPath = '?fields=properties(timeZone),sheets(properties(sheetId,title))';
  const valuesPath = name => '/values/' + encodeURIComponent("'" + name + "'!A:ZZ");
  const loanGridPath = '?ranges=' + encodeURIComponent("'" + title + "'") +
    '&fields=sheets(properties(sheetId),data(startRow,startColumn,rowData(values(effectiveValue,formattedValue))))';
  const dayMilliseconds = 86400000;
  const sheetsEpoch = Date.parse('1899-12-30');
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  const dateTimePattern = /^(\d{4}-\d{2}-\d{2})(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(\.\d+)?)?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/i;
  const text = value => String(value ?? '');
  const blank = value => value == null || value === '';
  const typedValue = value => ({ userEnteredValue: { stringValue: value } });

  function definition() {
    return {
      properties: { title, gridProperties: { frozenRowCount: 1 } },
      data: [{ startRow: 0, startColumn: 0, rowData: [{ values: headers.map(typedValue) }] }]
    };
  }

  function batch(api, requests) {
    return api(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests }) });
  }

  function loansMetadata(workbook) {
    const sheet = workbook.sheets?.find(item => item.properties?.title === title);
    return { sheetId: sheet?.properties?.sheetId ?? null, timeZone: workbook.properties?.timeZone || 'UTC' };
  }

  async function getMetadata(api) {
    return loansMetadata(await api(metadataPath));
  }

  async function enable(api) {
    const workbook = await api(metadataPath);
    const metadata = loansMetadata(workbook);
    if (metadata.sheetId !== null) return metadata;

    const usedIds = new Set((workbook.sheets || []).map(sheet => sheet.properties?.sheetId));
    let sheetId = 1;
    while (usedIds.has(sheetId)) sheetId++;
    const settings = definition();
    let failure;
    try {
      await batch(api, [
        { addSheet: { properties: { ...settings.properties, sheetId } } },
        { updateCells: {
          start: { sheetId, rowIndex: 0, columnIndex: 0 },
          rows: settings.data[0].rowData,
          fields: 'userEnteredValue'
        } }
      ]);
    } catch (error) {
      failure = error;
    }

    const after = await getMetadata(api).catch(() => null);
    if (after?.sheetId != null) return after;
    throw unconfirmed('Lending setup', failure);
  }

  function columnPositions(row, required, name) {
    const positions = new Map();
    const duplicates = new Set();
    for (const [column, heading] of row.entries()) {
      if (!required.includes(heading)) continue;
      if (positions.has(heading)) duplicates.add(heading);
      positions.set(heading, column);
    }
    const missing = required.filter(heading => !positions.has(heading));
    const problems = [];
    if (missing.length) problems.push('missing ' + missing.join(', '));
    if (duplicates.size) problems.push('duplicate ' + [...duplicates].join(', '));
    if (problems.length) {
      throw new Error('Fix the ' + name + ' header row (' + problems.join('. ') + '), then refresh.');
    }
    return positions;
  }

  function validDate(value) {
    if (!datePattern.test(value)) return false;
    const time = Date.parse(value);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
  }

  function dateSerial(value, wholeDay) {
    const days = wholeDay ? Math.floor(value) : value;
    return new Date(sheetsEpoch + Math.round(days * dayMilliseconds));
  }

  function calendarDate(value) {
    if (typeof value === 'number') {
      const date = dateSerial(value, true);
      value = Number.isFinite(date.valueOf()) ? date.toISOString().slice(0, 10) : '';
    }
    return typeof value === 'string' && validDate(value) ? value : '';
  }

  function localTimeFormatter(timeZone) {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
  }

  function formatLocal(date, formatter) {
    const parts = Object.fromEntries(formatter.formatToParts(date).map(part => [part.type, part.value]));
    return parts.year.padStart(4, '0') + '-' + parts.month + '-' + parts.day +
      'T' + parts.hour + ':' + parts.minute + ':' + parts.second;
  }

  function asLocalInstant(value, formatter) {
    const projection = Date.parse(value + 'Z');
    // Check the offsets around the local time so DST gaps can be rejected and overlaps are stable.
    for (const probe of [projection - dayMilliseconds, projection + dayMilliseconds]) {
      const offset = Date.parse(formatLocal(new Date(probe), formatter) + 'Z') - Math.floor(probe / 1000) * 1000;
      const candidate = new Date(projection - offset);
      if (formatLocal(candidate, formatter) === value.slice(0, 19)) return candidate.toISOString();
    }
    return '';
  }

  function timestamp(value, formatter) {
    if (typeof value === 'number') {
      const date = dateSerial(value, false);
      if (!Number.isFinite(date.valueOf())) return '';
      value = date.toISOString().slice(0, -1);
    }
    if (typeof value !== 'string') return '';
    const match = value.match(dateTimePattern);
    if (!match || !validDate(match[1])) return '';
    const [, date, hour = '00', minute = '00', second = '00', fraction = '', offset] = match;
    const time = date + 'T' + [hour, minute, second].join(':') + fraction;
    if (!offset) return asLocalInstant(time, formatter);
    const parsed = Date.parse(time + offset);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : '';
  }

  function addToIndex(map, key, value) {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
  }

  function effectiveValue(cell) {
    const value = cell?.effectiveValue;
    return value?.stringValue ?? value?.numberValue ?? value?.boolValue ?? cell?.formattedValue;
  }

  function parseRows(rows, positions, formatter, today) {
    const entries = [];
    const byId = new Map();
    for (const [rowIndex, cells] of rows.entries()) {
      if (!rowIndex) continue;
      const cell = field => cells[positions.get(field)];
      const value = field => effectiveValue(cell(field));
      if (headers.every(field => blank(value(field)))) continue;

      // Use the same display values as Books for identifiers, while dates retain their serials.
      const id = text(cell('loan_id')?.formattedValue ?? value('loan_id'));
      const bookId = text(cell('book_id')?.formattedValue ?? value('book_id'));
      const borrower = text(value('borrower')).trim();
      const checkedOutAt = timestamp(value('checked_out_at'), formatter);
      const returnedAt = timestamp(value('returned_at'), formatter);
      const dueOn = calendarDate(value('due_on'));
      const invalid = [];
      if (!id.trim()) invalid.push('loan_id');
      if (!bookId.trim()) invalid.push('book_id');
      if (!borrower) invalid.push('borrower');
      if (!checkedOutAt) invalid.push('checked_out_at');
      if (!dueOn && !blank(value('due_on'))) invalid.push('due_on');
      if (!returnedAt && !blank(value('returned_at'))) invalid.push('returned_at');
      const loan = {
        id, bookId, borrower, checkedOutAt, dueOn, returnedAt,
        titleAtCheckout: text(value('title_at_checkout')),
        overdue: !returnedAt && !!dueOn && dueOn < today
      };
      const entry = { loan, rowIndex, invalid };
      entries.push(entry);
      if (id.trim()) addToIndex(byId, id, entry);
    }
    return { entries, byId };
  }

  async function readSheet(api, metadata, now) {
    const timeZone = metadata?.timeZone || 'UTC';
    const data = {
      exists: metadata?.sheetId != null, loans: [], byBook: new Map(), issues: [],
      timeZone, blockedBookIds: new Set()
    };
    if (!data.exists) return { data };

    const workbook = await api(loanGridPath);
    const sheet = workbook.sheets?.find(item => item.properties?.sheetId === metadata.sheetId);
    if (!sheet) throw new Error('The Loans tab changed. Refresh the library and review the Loans tab.');
    const grid = sheet.data?.[0];
    if (grid?.startRow || grid?.startColumn) throw new Error('Could not read the Loans header row. Refresh and try again.');
    const rows = (grid?.rowData || []).map(row => row.values || []);
    const positions = columnPositions((rows[0] || []).map(effectiveValue), headers, title);
    const formatter = localTimeFormatter(timeZone);
    const today = formatLocal(now, formatter).slice(0, 10);
    const { entries, byId } = parseRows(rows, positions, formatter, today);
    const activeByBook = new Map();

    for (const entry of entries) {
      const { loan, rowIndex, invalid } = entry;
      const duplicate = byId.get(loan.id)?.length > 1;
      if (invalid.length) data.issues.push('Loans row ' + (rowIndex + 1) + ' has missing or invalid values for ' + invalid.join(', ') + '. Fix the row in Google Sheets.');
      if (duplicate || invalid.length) {
        if (loan.bookId.trim() && !loan.returnedAt) data.blockedBookIds.add(loan.bookId);
        continue;
      }
      data.loans.push(loan);
      addToIndex(data.byBook, loan.bookId, loan);
      if (!loan.returnedAt) addToIndex(activeByBook, loan.bookId, rowIndex + 1);
    }

    for (const records of byId.values()) {
      if (records.length > 1) {
        data.issues.push('Loans rows ' + records.map(record => record.rowIndex + 1).join(', ') +
          ' have a duplicate loan_id. Give each checkout a unique ID in Google Sheets.');
      }
    }
    for (const [bookId, activeRows] of activeByBook) {
      if (activeRows.length > 1) {
        data.blockedBookIds.add(bookId);
        data.issues.push('Loans rows ' + activeRows.join(', ') + ' show multiple active loans for book ID ' +
          bookId + '. Review the records in Google Sheets.');
      }
    }
    return { data, positions, byId };
  }

  async function read(api, metadata, now = new Date()) {
    return (await readSheet(api, metadata, now)).data;
  }

  function hasOpenLoan(data, bookId) {
    return data.blockedBookIds.has(bookId) || (data.byBook.get(bookId) || []).some(loan => !loan.returnedAt);
  }

  async function currentMetadata(api, previous) {
    const current = await getMetadata(api);
    if (current.sheetId === null || current.sheetId !== previous?.sheetId) {
      throw new Error('The Loans tab changed. Refresh the library and review the Loans tab.');
    }
    return current;
  }

  function unconfirmed(action, failure) {
    if (failure?.status === 401 || failure?.status === 403) return failure;
    return new Error(action + ' could not be confirmed. Refresh and review the Loans tab before trying again.', { cause: failure });
  }

  async function writeAndRead(api, request, metadata, now, action) {
    let failure;
    try {
      await batch(api, [request]);
    } catch (error) {
      failure = error;
    }
    try {
      const current = await currentMetadata(api, metadata);
      return { sheet: await readSheet(api, current, now), failure };
    } catch (error) {
      throw unconfirmed(action, failure || error);
    }
  }

  function matchingCheckout(sheet, { loanId, bookId, borrower, dueOn }) {
    const records = sheet.byId.get(loanId) || [];
    if (!records.length) return;
    const { loan, invalid } = records[0];
    if (records.length !== 1 || invalid.length || loan.bookId !== bookId ||
        loan.borrower !== borrower || loan.dueOn !== dueOn) {
      throw new Error('The checkout conflicts with an existing loan ID. Refresh and review the Loans tab.');
    }
    if (!loan.returnedAt && (sheet.data.blockedBookIds.has(bookId) ||
        sheet.data.byBook.get(bookId).filter(candidate => !candidate.returnedAt).length !== 1)) {
      throw new Error('The checkout has conflicting or unresolved active loans. Refresh and review the Loans tab.');
    }
    return loan;
  }

  async function checkout(api, metadata, attempt) {
    const { bookId, loanId, now } = attempt;
    const borrower = text(attempt.borrower).trim();
    if (!borrower) throw new Error('Enter a borrower name.');
    if (!bookId?.trim() || !loanId?.trim()) throw new Error('Select a book with an ID before checking out.');
    const dueOn = calendarDate(attempt.dueOn);
    if (attempt.dueOn && !dueOn) throw new Error('Enter a valid due date.');
    const checkedOutAt = now.toISOString();
    const expected = { bookId, loanId, borrower, dueOn };
    const current = await currentMetadata(api, metadata);
    const [sheet, books] = await Promise.all([readSheet(api, current, now), api(valuesPath('Books'))]);

    const existing = matchingCheckout(sheet, expected);
    if (existing) return existing;
    const catalog = books.values || [];
    const bookColumns = columnPositions(catalog[0] || [], ['id', 'title'], 'Books');
    const copies = catalog.slice(1).filter(row => text(row[bookColumns.get('id')]) === bookId);
    if (copies.length > 1) throw new Error('Books has a duplicate ID (' + bookId + '). Give each copy a unique ID, then refresh.');
    const titleAtCheckout = text(copies[0]?.[bookColumns.get('title')]);
    if (!titleAtCheckout.trim()) throw new Error('The selected copy could not be found in Books. Refresh the library and select it again.');
    if (hasOpenLoan(sheet.data, bookId)) throw new Error('This copy may have an active loan. Refresh and review the Loans tab before checking it out.');

    const row = { loan_id: loanId, book_id: bookId, borrower, checked_out_at: checkedOutAt, due_on: dueOn, title_at_checkout: titleAtCheckout };
    const columns = Array.from({ length: Math.max(...sheet.positions.values()) + 1 }, () => ({}));
    for (const [field, value] of Object.entries(row)) {
      if (value !== '') columns[sheet.positions.get(field)] = typedValue(value);
    }
    const action = 'Checkout';
    const result = await writeAndRead(api, { appendCells: {
      sheetId: current.sheetId, rows: [{ values: columns }], fields: 'userEnteredValue'
    } }, current, now, action);
    const confirmed = matchingCheckout(result.sheet, expected);
    if (!confirmed || confirmed.checkedOutAt !== checkedOutAt || confirmed.titleAtCheckout !== titleAtCheckout) {
      throw unconfirmed(action, result.failure);
    }
    return confirmed;
  }

  async function returnLoan(api, metadata, { id, bookId, now }) {
    const current = await currentMetadata(api, metadata);
    const latest = await readSheet(api, current, now);
    const records = latest.byId.get(id) || [];
    if (records.length > 1) throw new Error('This loan has a duplicate ID. Refresh and review the Loans tab.');
    const record = records[0];
    if (!record || record.loan.bookId !== bookId) throw new Error('This loan has changed. Refresh and review the Loans tab.');
    if (record.invalid.length) throw new Error('This loan has invalid values in Loans row ' + (record.rowIndex + 1) + '. Fix the row in Google Sheets, then refresh.');
    if (record.loan.returnedAt) return record.loan;

    const returnedAt = now.toISOString();
    const columnIndex = latest.positions.get('returned_at');
    const { rowIndex } = record;
    const action = 'Return';
    const result = await writeAndRead(api, { updateCells: {
      start: { sheetId: current.sheetId, rowIndex, columnIndex },
      rows: [{ values: [typedValue(returnedAt)] }],
      fields: 'userEnteredValue'
    } }, current, now, action);
    const matches = result.sheet.byId.get(id) || [];
    const confirmed = matches[0];
    if (matches.length !== 1 || confirmed.invalid.length || confirmed.loan.bookId !== bookId ||
        confirmed.rowIndex !== rowIndex || result.sheet.positions.get('returned_at') !== columnIndex ||
        confirmed.loan.returnedAt !== returnedAt) {
      throw unconfirmed(action, result.failure);
    }
    return confirmed.loan;
  }

  return { definition, getMetadata, read, enable, checkout, returnLoan, hasOpenLoan };
})();

if (typeof module !== 'undefined') module.exports = loanSheet;

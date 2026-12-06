'use strict';

function createLoanView(actions) {
  const $ = id => document.getElementById(id);
  const filters = ['active', 'overdue', 'returned'];
  const filterSelect = $('loans-filter');
  const dialog = $('loan-dialog');
  const form = $('loan-form');
  const copySearch = $('loan-copy-search');
  const borrower = $('loan-borrower');
  const due = $('loan-due-on');
  const submit = $('loan-submit');
  const cancel = $('loan-cancel');
  const detailAction = $('book-lending-action');
  const newLoan = $('loans-new');
  const loanSearch = $('loans-search');
  let state = {};
  let filter = 'active';
  let booksById = new Map();
  const dateFormatters = new Map();
  let draft = null;
  let detailHandler;
  let sortField = '', sortDirection = 1;
  const desktop = window.matchMedia('(min-width: 701px)');
  const table = $('loans-table');
  const tableControls = createTableControls(table, {
    storageKey: 'annas-annals-loan-column-widths',
    onSort({ field, direction }) {
      sortField = field;
      sortDirection = direction;
      renderList();
    }
  });
  desktop.addEventListener?.('change', () => {
    table.hidden = !desktop.matches || !state.connected || !state.data?.exists;
    tableControls.restore();
  });


  function node(tag, text = '', className = '') {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
  }

  function message(id, text) {
    const element = $(id);
    const value = text || '';
    if (element.textContent !== value) element.textContent = value;
    element.hidden = !value;
  }

  function showButton(button, shown, disabled = false) {
    button.hidden = !shown;
    button.disabled = disabled;
  }

  function matches(query, fields) {
    return query.trim().toLowerCase().split(/\s+/).every(word =>
      fields.some(field => String(field || '').toLowerCase().includes(word)));
  }

  function days(value, calendarDate = false) {
    if (!value) return '—';
    const timeZone = calendarDate ? 'UTC' : state.data?.timeZone || 'UTC';
    if (!dateFormatters.has(timeZone)) {
      dateFormatters.set(timeZone, new Intl.DateTimeFormat(undefined, {
        month: 'short', day: 'numeric', year: 'numeric', timeZone,
      }));
    }
    const instant = new Date(calendarDate ? value + 'T00:00:00Z' : value);
    return dateFormatters.get(timeZone).format(instant);
  }

  function dateField(list, label, value, calendarDate = false) {
    const field = node('dd');
    if (value) {
      const time = node('time', days(value, calendarDate));
      time.dateTime = value;
      field.append(time);
    } else {
      field.textContent = '—';
    }
    const group = node('div');
    group.append(node('dt', label), field);
    list.append(group);
  }

  function activeLoans(bookId) {
    return (state.data?.byBook.get(bookId) || []).filter(loan => !loan.returnedAt);
  }

  function bookChoices() {
    return state.books.filter(book => book.id && booksById.get(book.id).length === 1 &&
      !state.data.blockedBookIds?.has(book.id) && !activeLoans(book.id).length);
  }

  function bookLabel(book) {
    return book?.title || 'Untitled book';
  }

  function edition(book, showId = false) {
    return [book.author, book.shelf_location && 'Shelf ' + book.shelf_location, book.publisher, book.publication_year,
      book.isbn && 'ISBN ' + book.isbn, showId && 'Copy ID ' + book.id].filter(Boolean).join(' · ');
  }

  function bookMatch(loan) {
    const books = booksById.get(loan.bookId) || [];
    return books.length === 1 ? books[0] : null;
  }

  function sortValue(loan) {
    if (sortField === 'title') return bookMatch(loan)?.title || loan.titleAtCheckout || '';
    if (sortField === 'firstDate') return filter === 'returned' ? loan.returnedAt : loan.checkedOutAt;
    if (sortField === 'secondDate') return filter === 'returned' ? loan.checkedOutAt : loan.dueOn;
    return loan[sortField] || '';
  }

  function compareLoans(a, b) {
    if (sortField) {
      const left = sortValue(a).trim(), right = sortValue(b).trim();
      if (!left || !right) return left ? -1 : right ? 1 : 0;
      return sortDirection * left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' });
    }
    if (filter === 'returned') return b.returnedAt.localeCompare(a.returnedAt);
    return Number(b.overdue) - Number(a.overdue) ||
      (a.dueOn || '9999-99-99').localeCompare(b.dueOn || '9999-99-99') ||
      b.checkedOutAt.localeCompare(a.checkedOutAt);
  }

  function loanListRow(loan) {
    const row = node('li', '', 'loan-row');
    const book = bookMatch(loan);
    const title = node('div');
    if (book) {
      const open = node('button', bookLabel(book), 'plain-button loan-title-link');
      open.type = 'button';
      open.addEventListener('click', () => actions.openBook(book));
      title.append(open);
    } else {
      title.append(node('p', loan.titleAtCheckout || 'Unknown book', 'semibold'));
      title.append(node('p', booksById.has(loan.bookId) ? 'Duplicate catalog ID' : 'Catalog copy missing', 'muted'));
    }
    if (activeLoans(loan.bookId).length > 1 && !loan.returnedAt) {
      title.append(node('p', 'Conflicting active loans for this copy', 'loan-warning'));
    }
    const dates = node('dl');
    if (filter === 'returned') {
      dateField(dates, 'Returned', loan.returnedAt);
      dateField(dates, 'Checked out', loan.checkedOutAt);
    } else {
      dateField(dates, 'Checked out', loan.checkedOutAt);
      dateField(dates, loan.overdue ? 'Due (overdue)' : 'Due', loan.dueOn, true);
      if (loan.overdue) dates.className = 'loan-warning';
    }
    row.append(title, node('p', loan.borrower), dates);
    if ((state.showEditingControls ?? state.canEdit) && !loan.returnedAt) {
      const button = node('button', 'Mark returned', 'secondary loan-return');
      button.type = 'button';
      button.disabled = Boolean(!state.canEdit || state.busy || state.loading || state.error);
      button.setAttribute('data-awaiting', String(Boolean(state.checkingEditAccess || state.loading)));
      button.setAttribute('aria-label', 'Mark returned: ' + (book?.title || loan.titleAtCheckout || 'Unknown book') + ', borrowed by ' + loan.borrower);
      button.addEventListener('click', () => actions.returnLoan(loan));
      row.append(button);
    }
    return row;
  }

  function loanTableRow(loan) {
    const parts = [...loanListRow(loan).children];
    const row = node('tr');
    for (const part of parts.slice(0, 2)) {
      const cell = node('td');
      cell.append(part);
      row.append(cell);
    }
    const dates = filter === 'returned' ? [loan.returnedAt, loan.checkedOutAt] : [loan.checkedOutAt, loan.dueOn];
    dates.forEach((value, index) => {
      const cell = node('td');
      if (value) {
        const time = node('time', days(value, filter !== 'returned' && index === 1));
        time.dateTime = value;
        cell.append(time);
      } else cell.textContent = '—';
      row.append(cell);
    });
    const actionsCell = node('td', '', 'list-actions');
    if (parts[3]) actionsCell.append(parts[3]);
    row.append(actionsCell);
    return row;
  }

  function renderList() {
    const list = $('loans-list');
    table.hidden = !desktop.matches || !state.connected || !state.data?.exists;
    if (!state.connected || !state.data?.exists) {
      list.replaceChildren();
      $('loans-table-rows').replaceChildren();
      message('loans-empty', '');
      return;
    }
    const found = state.data.loans.filter(loan => {
      if (Boolean(loan.returnedAt) !== (filter === 'returned')) return false;
      if (filter === 'overdue' && !loan.overdue) return false;
      return matches(loanSearch.value, [bookMatch(loan)?.title || loan.titleAtCheckout, loan.borrower]);
    }).sort(compareLoans);
    $('loan-heading-firstDate').textContent = filter === 'returned' ? 'Returned' : 'Checked out';
    $('loan-heading-secondDate').textContent = filter === 'returned' ? 'Checked out' : 'Due';
    tableControls.updateSort(sortField, sortDirection);
    const previousFocus = document.activeElement;
    const restoreFocus = previousFocus && (list.contains(previousFocus) || $('loans-table-rows').contains(previousFocus));
    list.replaceChildren(...found.map(loanListRow));
    $('loans-table-rows').replaceChildren(...found.map(loanTableRow));
    tableControls.restore();
    if (restoreFocus) filterSelect.focus();
    message('loans-empty', found.length ? '' : loanSearch.value.trim() ? 'No loans match your search.' : {
      active: 'No copies are on loan.',
      overdue: 'No loans are overdue.',
      returned: 'No returns recorded yet.',
    }[filter]);
  }

  function renderLoans() {
    const { connected, canEdit, busy, loading, error, data, notice } = state;
    const enabled = Boolean(connected && data?.exists);
    const waiting = Boolean(busy || loading);
    const status = error || notice || (loading && !data ? 'Loading loans…' : '');
    message('loans-status', connected ? status : '');
    const setup = !connected || Boolean(data && !data.exists && !error);
    $('loans-setup').hidden = !setup;
    $('loans-setup-message').textContent = !connected ? 'Connect a library to see its loans.' :
      canEdit ? 'Lending adds a Loans tab to your spreadsheet. Anyone with access to the spreadsheet can see the loan records.' :
        'An editor needs to enable lending for this library.';
    showButton($('loans-connect'), !connected);
    showButton($('loans-enable'), connected && setup && canEdit, waiting);
    loanSearch.disabled = !enabled;
    filterSelect.disabled = !enabled;
    $('loans-search-clear').hidden = !loanSearch.value;
    showButton(newLoan, enabled && (state.showEditingControls ?? canEdit), !canEdit || waiting || Boolean(error));
    newLoan.setAttribute('data-awaiting', String(Boolean(state.checkingEditAccess || loading)));
    $('loans-results').hidden = !enabled;
    const issues = enabled ? data.issues : [];
    $('loans-issues').hidden = !issues.length;
    $('loans-issue-list').replaceChildren(...issues.map(issue => node('li', issue)));
    renderList();
  }

  function historyRow(loan) {
    const row = node('li', '', 'loan-history-row');
    const dates = node('dl');
    if (loan.returnedAt) dateField(dates, 'Returned', loan.returnedAt);
    dateField(dates, 'Checked out', loan.checkedOutAt);
    if (loan.dueOn) dateField(dates, loan.overdue && !loan.returnedAt ? 'Due (overdue)' : 'Due', loan.dueOn, true);
    row.append(node('strong', loan.borrower), dates);
    return row;
  }

  function renderDetails() {
    const { connected, book, canEdit, busy, loading, error, data, notice } = state;
    const hidden = !connected || !book;
    $('book-lending').hidden = hidden;
    const loans = hidden || !book.id ? [] : data?.byBook.get(book.id) || [];
    detailHandler = null;
    let status = '';
    if (!hidden) {
      const active = loans.filter(loan => !loan.returnedAt);
      if (!book.id) {
        status = canEdit ? 'Assign this copy an ID before lending it.' : 'This copy needs an ID to record loans.';
        if (canEdit) {
          detailAction.textContent = 'Assign ID';
          detailHandler = () => actions.assignId(book);
        }
      } else if (booksById.get(book.id)?.length > 1) {
        status = 'More than one Books row uses this copy ID. Correct the duplicate IDs in the spreadsheet.';
      } else if (!data) {
        status = error || 'Loading loans…';
      } else if (!data.exists) {
        status = canEdit ? 'Enable lending on the Loans screen to lend this copy.' : 'Lending is off for this library.';
      } else if (active.length > 1) {
        status = 'Conflicting active loans. Review the records in the Loans sheet.';
      } else if (active.length) {
        const loan = active[0];
        status = 'On loan to ' + loan.borrower + (loan.overdue ? ' (overdue)' : '');
        if (canEdit) {
          detailAction.textContent = 'Mark returned';
          detailHandler = () => returnFromDetails(loan);
        }
      } else if (data.blockedBookIds?.has(book.id)) {
        status = 'Review this copy’s rows on the Loans screen before checking it out.';
      } else {
        status = 'Available';
        if (canEdit) {
          detailAction.textContent = 'New loan';
          detailHandler = () => openCheckout(book);
        }
      }
    }
    message('book-lending-status', status);
    message('book-loan-notice', hidden || error === status ? '' : error || notice);
    showButton(detailAction, Boolean(detailHandler), Boolean(busy || loading || error));
    $('book-lending-empty').hidden = !data?.exists || !book?.id || Boolean(loans.length);
    $('book-lending-history').replaceChildren(...loans.slice()
      .sort((a, b) => b.checkedOutAt.localeCompare(a.checkedOutAt)).map(historyRow));
  }

  async function returnFromDetails(loan) {
    const wasFocused = document.activeElement === detailAction;
    await actions.returnLoan(loan);
    if (wasFocused && document.activeElement === document.body && state.book?.id === loan.bookId &&
        !detailAction.hidden && !detailAction.disabled) {
      detailAction.focus({ preventScroll: true });
    }
  }

  function updateCheckoutControls() {
    if (!draft) return;
    const locked = Boolean(state.busy || draft.submitting);
    submit.disabled = locked || !draft.book;
    cancel.disabled = locked;
    copySearch.disabled = locked;
    borrower.disabled = locked;
    due.disabled = locked;
  }

  function renderPicker() {
    if (!draft) return;
    const selected = draft.book;
    const picking = !draft.preselected;
    $('loan-copy-picker').hidden = !picking;
    message('loan-copy-selected', selected ? 'Selected copy: ' + [bookLabel(selected), edition(selected)].filter(Boolean).join(' · ') : '');
    const options = picking ? bookChoices().filter(book => matches(copySearch.value, [book.title, book.author, book.isbn]))
      .sort((a, b) => bookLabel(a).localeCompare(bookLabel(b)) || edition(a).localeCompare(edition(b))) : [];
    const optionCounts = new Map();
    for (const book of options) {
      const description = bookLabel(book) + ' ' + edition(book);
      optionCounts.set(description, (optionCounts.get(description) || 0) + 1);
    }
    const list = $('loan-copy-list');
    list.replaceChildren(...options.map(book => {
      const label = node('label', '', 'loan-copy-option');
      const radio = node('input');
      radio.type = 'radio';
      radio.name = 'loan-copy';
      radio.checked = selected?.id === book.id;
      radio.disabled = Boolean(state.busy || draft.submitting);
      radio.addEventListener('change', () => {
        draft.book = book;
        message('loan-copy-selected', 'Selected copy: ' + [bookLabel(book), edition(book)].filter(Boolean).join(' · '));
        updateCheckoutControls();
      });
      const title = node('span', bookLabel(book));
      const description = edition(book, optionCounts.get(bookLabel(book) + ' ' + edition(book)) > 1);
      if (description) title.append(node('small', description, 'muted'));
      label.append(radio, title);
      return label;
    }));
    message('loan-copy-empty', !picking || options.length ? '' : copySearch.value.trim()
      ? 'No available copies match your search.' : 'No copies are available to lend. Copies need a unique ID and no active loan.');
    updateCheckoutControls();
  }

  function openCheckout(book = null) {
    if (draft || !state.connected || !state.canEdit || !state.data?.exists || state.busy || state.loading || state.error) return;
    draft = { book, preselected: Boolean(book), id: crypto.randomUUID(), submitting: false };
    form.reset();
    message('loan-form-error', '');
    renderPicker();
    dialog.showModal();
    (book ? borrower : copySearch).focus();
  }

  async function checkout(event) {
    event.preventDefault();
    const attempt = draft;
    if (!attempt?.book || attempt.submitting || state.busy) return;
    const name = borrower.value.trim();
    if (!name) {
      message('loan-form-error', 'Enter a borrower name.');
      borrower.focus();
      return;
    }
    attempt.submitting = true;
    message('loan-form-error', '');
    renderPicker();
    try {
      await actions.checkout({ bookId: attempt.book.id, loanId: attempt.id, borrower: name, dueOn: due.value });
      if (draft === attempt) dialog.close();
    } catch (error) {
      if (draft === attempt) message('loan-form-error', error.message || 'Could not check out this copy. Try again.');
    } finally {
      if (draft === attempt) {
        attempt.submitting = false;
        renderPicker();
      }
    }
  }

  filterSelect.addEventListener('change', () => {
    filter = filters.includes(filterSelect.value) ? filterSelect.value : 'active';
    renderList();
  });
  loanSearch.addEventListener('input', () => {
    $('loans-search-clear').hidden = !loanSearch.value;
    renderList();
  });
  $('loans-search-clear').addEventListener('click', () => {
    loanSearch.value = '';
    $('loans-search-clear').hidden = true;
    renderList();
    loanSearch.focus();
  });
  $('loans-enable').addEventListener('click', () => actions.enable());
  $('loans-connect').addEventListener('click', () => actions.connect());
  newLoan.addEventListener('click', () => openCheckout());
  detailAction.addEventListener('click', () => detailHandler?.());
  form.addEventListener('submit', checkout);
  copySearch.addEventListener('input', renderPicker);
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (draft?.submitting || state.busy) event.preventDefault(); });
  dialog.addEventListener('close', () => { if (!dialog.open) draft = null; });

  function render(next) {
    const hadDetails = Boolean(state.book);
    state = next;
    if (draft && (!state.connected || !state.canEdit || !state.data?.exists)) {
      draft = null;
      if (dialog.open) dialog.close();
    }
    if (state.visible || state.book || draft) {
      booksById = new Map();
      for (const book of state.books) {
        if (!book.id) continue;
        if (!booksById.has(book.id)) booksById.set(book.id, []);
        booksById.get(book.id).push(book);
      }
    }
    if (state.visible) renderLoans();
    if (state.book || hadDetails) renderDetails();
    if (draft) renderPicker();
  }

  function reset() {
    draft = null;
    if (dialog.open) dialog.close();
    filter = 'active';
    sortField = '';
    sortDirection = 1;
    filterSelect.value = filter;
    loanSearch.value = '';
    form.reset();
    message('loan-form-error', '');
    message('loan-copy-selected', '');
    message('loan-copy-empty', '');
    $('loan-copy-list').replaceChildren();
    booksById.clear();
    dateFormatters.clear();
    render({ books: [], connected: false });
    renderLoans();
  }

  return { render, reset };
}

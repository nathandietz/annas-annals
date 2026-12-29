'use strict';

function createTableControls(catalogTable, { storageKey, onSort }) {
  let sortField = '', sortDirection = 1;
  const sortHeaders = catalogTable.querySelectorAll('[data-sort]');
  for (const cell of sortHeaders) {
    const field = cell.getAttribute('data-sort');
    cell.querySelector('button').addEventListener('click', () => {
      sortDirection = sortField === field ? -sortDirection : 1;
      sortField = field;
      onSort({ field: sortField, direction: sortDirection });
    });
  }

  const columnHeaders = [...catalogTable.querySelectorAll('th')];
  const columns = catalogTable.querySelectorAll('col');
  const columnWidthsKey = storageKey;
  let savedColumnWidths;
  try {
    const widths = JSON.parse(localStorage.getItem(columnWidthsKey));
    if (Array.isArray(widths) && widths.length === columns.length
      && widths.every(width => Number.isFinite(width) && width > 0)) savedColumnWidths = widths;
  } catch {}

  function minimumColumnWidth(header) {
    const button = header.querySelector('.sort-button');
    const style = window.getComputedStyle(header);
    return Math.ceil((button ? button.scrollWidth : 44)
      + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight));
  }

  function applyColumnWidths(widths) {
    for (const [index, col] of columns.entries()) col.style.width = widths[index] + 'px';
    catalogTable.classList.add('columns-resized');
  }

  function restoreColumnWidths() {
    if (!savedColumnWidths || catalogTable.hidden) return;
    const available = catalogTable.parentElement.clientWidth;
    if (!available) return;
    const sum = values => values.reduce((total, value) => total + value, 0);
    const minimums = columnHeaders.map(minimumColumnWidth);
    const extras = savedColumnWidths.map((width, index) => Math.max(0, width - minimums[index]));
    const free = Math.max(0, available - sum(minimums));
    const totalExtra = sum(extras);
    applyColumnWidths(minimums.map((width, index) =>
      width + free * (totalExtra ? extras[index] / totalExtra : 1 / columns.length)));
  }

  function saveColumnWidths() {
    try { localStorage.setItem(columnWidthsKey, JSON.stringify(savedColumnWidths)); } catch {}
  }

  function resetColumnWidths() {
    if (!savedColumnWidths) return;
    savedColumnWidths = undefined;
    for (const col of columns) col.style.width = '';
    catalogTable.classList.remove('columns-resized');
    try { localStorage.removeItem(columnWidthsKey); } catch {}
  }

  function columnBoundary(index) {
    const widths = columnHeaders.map(header => header.getBoundingClientRect().width);
    return {
      widths,
      min: minimumColumnWidth(columnHeaders[index]),
      max: widths[index] + widths[index + 1] - minimumColumnWidth(columnHeaders[index + 1])
    };
  }

  for (const [index, header] of columnHeaders.entries()) {
    const handle = header.querySelector('.column-resize');
    if (!handle) continue;
    let drag;
    function describeBoundary({ widths, min, max }, width = widths[index]) {
      handle.setAttribute('aria-valuemin', String(Math.floor(min)));
      handle.setAttribute('aria-valuemax', String(Math.ceil(Math.max(min, max))));
      handle.setAttribute('aria-valuenow', String(Math.round(width)));
      handle.setAttribute('aria-valuetext', Math.round(width) + ' pixels');
    }
    function resizeColumn(boundary, desiredWidth) {
      const { widths, min, max } = boundary;
      if (max < min) return false;
      const width = Math.min(max, Math.max(min, desiredWidth));
      const nextWidth = widths[index] + widths[index + 1] - width;
      if (width === columnHeaders[index].getBoundingClientRect().width) return false;
      savedColumnWidths = widths.slice();
      savedColumnWidths[index] = width;
      savedColumnWidths[index + 1] = nextWidth;
      applyColumnWidths(savedColumnWidths);
      describeBoundary(boundary, width);
      return true;
    }
    handle.addEventListener('focus', () => describeBoundary(columnBoundary(index)));
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0 || drag) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      drag = { pointerId: event.pointerId, start: event.clientX, boundary: columnBoundary(index) };
    });
    handle.addEventListener('pointermove', event => {
      if (drag?.pointerId !== event.pointerId) return;
      const moved = resizeColumn(drag.boundary, drag.boundary.widths[index] + event.clientX - drag.start);
      drag.changed ||= moved;
    });
    handle.addEventListener('lostpointercapture', () => {
      if (drag?.changed && savedColumnWidths) saveColumnWidths();
      drag = undefined;
    });
    function resetBoundary() {
      resetColumnWidths();
      describeBoundary(columnBoundary(index));
    }
    handle.addEventListener('dblclick', resetBoundary);
    handle.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        resetBoundary();
        return;
      }
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const boundary = columnBoundary(index);
      if (resizeColumn(boundary, boundary.widths[index] + (event.key === 'ArrowRight' ? 12 : -12))) {
        saveColumnWidths();
      }
    });
  }

  window.addEventListener('resize', restoreColumnWidths);
  function dispose() { window.removeEventListener('resize', restoreColumnWidths); }

  function updateSort(field = sortField, direction = sortDirection) {
    sortField = field;
    sortDirection = direction;
    for (const cell of sortHeaders) {
      const button = cell.querySelector('button');
      const label = button.querySelector('[data-sort-label]').textContent;
      const active = cell.getAttribute('data-sort') === sortField;
      if (active) cell.setAttribute('aria-sort', sortDirection === 1 ? 'ascending' : 'descending');
      else cell.removeAttribute('aria-sort');
      button.querySelector('.sort-indicator').textContent =
        !active ? 'unfold_more' : sortDirection === 1 ? 'expand_less' : 'expand_more';
      const nextDirection = active && sortDirection === 1 ? 'descending' : 'ascending';
      button.setAttribute('aria-label', 'Sort by ' + label + ', ' + nextDirection);
    }
  }

  return { dispose, restore: restoreColumnWidths, updateSort, resetWidths: resetColumnWidths };
}

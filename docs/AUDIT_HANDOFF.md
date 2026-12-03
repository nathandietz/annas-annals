# Anna's Annals — Consolidated Audit & Fix Handoff

**Repository:** `annas-annals` (vanilla HTML/CSS/JS PWA backed by Google Sheets)
**Baseline commit:** `f6dea63` (`main`)
**Baseline state:** working tree clean before this document was added
**Audience:** an implementing AI agent with no prior context
**Purpose:** merge three independent audits into one verified, ordered fix plan.

---

## 0. How to use this document

You are the implementing agent. Work directly in this repo.

1. Read section 1 (invariants) and section 2 (baseline) first.
2. Implement findings in the order given in section 4. Each finding is self-contained.
3. For every finding: change code, add/extend tests, run the full check suite, and keep the change scoped to that finding.
4. Do **not** do drive-by refactors, reformatting, or dependency upgrades outside the finding.
5. Where a finding is marked **OWNER DECISION**, stop and ask; do not guess.
6. Line numbers are from `f6dea63`. After the first edit they drift — always re-locate by the quoted symbol or code, not by line number alone.

Severity scale: **P0** ship-blocking · **P1** high (data loss / security) · **P2** medium · **P3** low.

---

## 1. Invariants — do not break these

These are properties the current code gets right. A fix that violates one is wrong.

- **No HTML injection sinks.** The app uses `textContent`, `<template>` cloning, and `replaceChildren`. Do not introduce `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `eval`, `document.write`, or string-built DOM.
- **All Sheets writes stay `valueInputOption: 'RAW'`.** Do not switch to `USER_ENTERED`; that would evaluate untrusted book metadata as formulas.
- **OAuth scope stays `https://www.googleapis.com/auth/drive.file`.** Do not widen it.
- **Header order is authoritative.** Rows are written by mapping `sheetHeaders`, never by a hard-coded column order.
- **The test suite has no external runner.** Tests use `node:test` + `node:assert/strict` and a hand-rolled fake DOM (`tests/session.test.cjs`, `tests/helpers/templates.cjs`). Follow that style; do not add Jest/Vitest/Playwright.
- **No build step.** The app is served as static files. Do not introduce a bundler.

---

## 2. Baseline verification

Run these before and after changes:

```bash
node --test tests/*.test.cjs
npx html-validate "*.html"
npx stylelint "assets/css/**/*.css"
npx prettier --check "*.html" "assets/css/**/*.css"
npm audit --omit=dev
npm audit
```

Expected baseline at `f6dea63`:

| Command | Baseline result |
| --- | --- |
| `node --test tests/*.test.cjs` | 116 pass, 0 fail (~0.5 s) |
| `html-validate` | pass |
| `stylelint` | pass |
| `prettier --check` | **fails on `index.html`** |
| `npm audit --omit=dev` | 0 vulnerabilities |
| `npm audit` | 4 (1 critical, 3 moderate), dev-only |

There is no `npm test` script and no CI today. Adding them is finding **F14**.

---

## 3. What was verified vs. reported

This plan only includes claims re-checked against the source at `f6dea63`. Notable corrections to the source audits:

- The **first-run creation blocker (F1) is real** and was missed by the audit that led with the creation race.
- The **creation race (F2) is real**, but it is only reachable *because* of F1: the Create button is disabled unless a library is already connected, so the only reachable creation path is "create a second library while connected."
- The **every-cell rewrite (F3) is real** and was missed by two of the three audits.
- The **row-number TOCTOU (F4) is real**; one audit incorrectly certified edit/delete as race-free.
- The **shared `github.io` localStorage origin** and **committed public API key** are real but were over-rated as High. They are handled as P2/P3 defense-in-depth, not P1.
- Claims about an orphaned `.ios-safari-tab` feature, missing `textarea` focus style, and dead cover-cache code were confirmed.

See section 6 for claims that should **not** be acted on.

---

## 4. Fix plan

### F1 — P0: A brand-new user cannot create a library

**Provenance:** Audit B (missed by A and C).

**Evidence (verified):**

- `index.html:672` — `<button type="button" id="new-library" class="secondary" disabled>`.
- `assets/js/app.js:146` — `updateConnect()` disables `new-library` whenever `libraryConnected` is false:
  `for (const id of ['new-library', 'choose-sheet', 'expire-session']) $(id).disabled = !libraryConnected;`
- `assets/js/app.js:1618` — `requestNewLibrary()` starts with `if (!libraryConnected || creatingLibrary) return;`.
- `assets/js/app.js:1633` — the no-token branch `else connect('create', name)` is therefore unreachable.
- `README.md:115` instructs first-time users to choose **Create new library**.
- The Picker can only select existing Sheets, and `loadCatalog` rejects a blank Sheet without `id`/`title` headers.

**Required behavior:** a user with no saved session and no library can open the Create dialog, name a library, authenticate, and land in a working new Sheet.

**Implementation:**

1. Remove `disabled` from `#new-library` in `index.html`.
2. In `updateConnect`, stop disabling `new-library` when disconnected. Keep `choose-sheet` and `expire-session` gated on `libraryConnected`.
3. In `requestNewLibrary`, remove the `!libraryConnected` guard; keep the `creatingLibrary` guard.
4. Confirm `connect('create', name)` still works with no token. It does: the create branch at `app.js:1538` calls `useGoogleSession(session)` then `createLibrary(libraryName)`.
5. Ensure the dialog's submit path still prefers `createLibrary` when a token already exists.

**Tests (`tests/session.test.cjs`):**

- **Update existing assertions that encode the bug.** Disconnected-state tests currently assert `new-library` is disabled at `tests/session.test.cjs:775`, `:782`, and `:924`. Change those to assert Create is enabled while `choose-sheet` and `expire-session` remain disabled.
- Disconnected state: `#new-library` is not disabled; clicking it opens `#new-library-dialog`.
- Submitting the form with no token calls `connect('create', name)` (assert via the mock `google`/`fetch` path or a spy).
- Connected state: the dialog still calls `createLibrary`.
- Add a first-run integration-style test: empty storage → create → catalog renders with the new sheet ID.

**Acceptance:**

- A fresh browser profile can create a library without an existing Sheet.
- Existing connect/choose/disconnect behavior is unchanged.
- All prior tests pass.

---

### F2 — P1: Library creation is not atomic (ID swaps before headers load)

**Provenance:** Audit A (primary), Audit C (generic concurrency note).

**Evidence (verified):**

`assets/js/app.js:1444-1457`:

```js
const previousSheet = sheetId;
const previousSheetName = rememberedSheetName;
sheetId = data.spreadsheetId;              // 1446 — new ID goes live here
rememberSheet(sheetId, ...);               // 1447
try {
  await refresh({ minimumIndicatorTime: 0 }); // 1449 — headers/books load later
  ...
```

Between line 1446 and the `applyCatalog` inside `refresh`, `sheetId` points at the new spreadsheet while `sheetHeaders`/`books` still describe the old one. `createLibrary` uses `creatingLibrary`, not the `busy` write lock, so Add Book / scan save / import can run in that window and append old header order to the new Sheet. Audit A reports a mocked reproduction that put the generated ID in the `title` column; the code path supports that whenever the old header order differs from `preferredHeaders`.

**Required behavior:** the new spreadsheet ID, its headers, and its catalog become visible in one synchronous step, and no write can target the new Sheet with old headers.

**Implementation:**

1. Do not assign `sheetId` until the catalog has loaded. Load explicitly by ID:
   ```js
   const catalog = await loadCatalog({ id: newId, accessToken });
   ```
   `loadCatalog` already accepts `{ id, accessToken }` (see `reconnectLibrary`).
2. After the load succeeds and the token is still current, activate atomically in one synchronous block:
   ```js
   sheetId = newId;
   rememberSheet(newId, title);
   const updatedAt = Date.now();
   applyCatalog(catalog, updatedAt);
   resetViewStateForNewLibrary(); // see below
   showLibrary();
   showCatalogUpdated(updatedAt);
   ```
   `applyCatalog` sets `sheetHeaders`, `books`, and `libraryWidth` synchronously.
3. Treat `creatingLibrary` as a write lock. Add a single predicate used by every write entry point (manual save, scan save, delete, import, add):
   ```js
   const writesBlocked = () => busy || creatingLibrary;
   ```
   Replace existing `if (busy ...)` guards in those paths with `writesBlocked()`. At minimum cover:
   - manual save submit (`app.js:~2134`)
   - direct scan save (`app.js:~1118`)
   - delete (`app.js:~1926`)
   - import confirm (`app.js:~1735`)
4. On catalog-load failure, do **not** mutate `sheetId`/`rememberedSheet`. Throw the existing user-facing error: the Sheet was created but could not be opened; find it in Drive and reconnect.
5. Reset stale UI state the same way `openPicker` does (`app.js:1384-1393`): `duplicatesMode = false`, `sortField = ''`, clear search, reset active scan/check result, reset sort select.

**Tests:**

- Mock creation returning `newId`, then a delayed `loadCatalog`. Assert that before it resolves, a manual save/append is rejected (or queued), and that `sheetHeaders` still equals the old library's headers.
- Assert no write request is sent with `newId` while old headers are active.
- Assert successful creation applies the new catalog in one step and the old sheet ID is restored on failure.
- Assert a second `createLibrary` call is ignored while one is in flight.

**Acceptance:**

- It is impossible to observe `sheetId === newId` with `sheetHeaders` from the previous library.
- Creation failure leaves the previous library fully usable.
- No writes are accepted during creation.

**Dependency:** implement together with F1. Fixing F1 without F2 exposes the race to first-run users.

---

### F3 — P1: Saving a small edit rewrites every standard cell and can destroy formulas/types

**Provenance:** Audit A only.

**Evidence (verified):**

`assets/js/app.js:2145-2157`:

```js
const valuesByHeader = Object.fromEntries(
  editableFields.map(field => [field, form.elements[field].value.trim()])
);
...
await api('/values:batchUpdate', { method: 'POST', body: JSON.stringify({
  valueInputOption: 'RAW',
  data: headers.map(key => ({ range: ..., values: [[valuesByHeader[key]]] }))
}) });
```

`headers` is all 16 built-in columns, not the changed set. `findUnchangedBook` reads the Sheet with the default `FORMATTED_VALUE`, so an unchanged numeric Pages cell is resent as a string and a formula cell is resent as its displayed result. Editing only Notes can silently coerce types and replace formulas.

**Required behavior:** only fields the user changed, plus `updated_at`, are written. Unchanged cells are untouched.

**Implementation:**

1. Compute changed fields against the normalized current book:
   ```js
   const changed = editableFields.filter(field => {
     const next = field === 'isbn' ? isbn : form.elements[field].value.trim();
     return next !== (editingBook?.[field] || '');
   });
   ```
2. Build `data` only for `changed` fields that exist in `sheetHeaders`, then always append `updated_at`.
3. Do not write `id` or `created_at` on edit.
4. Keep the new-book branch writing the full row (nothing to preserve).
5. If `changed` is empty, the existing `hasBookEdits()` early return already covers it.
6. Keep `RAW`.

**Tests (`tests/catalog-edit.test.cjs` or `session.test.cjs`):**

- Edit only Notes: assert the `batchUpdate` payload contains exactly the Notes and `updated_at` ranges.
- Fixture where Pages is `"123"` and only Notes changes: assert the Pages cell is not in the payload.
- Fixture where Pages is a formula (displayed value returned by the mock): assert it is not overwritten.
- Intentionally clear a field (e.g. Notes from `"x"` to `""`): assert the empty value **is** written, not skipped.
- Edit ISBN with normalization: assert only ISBN + `updated_at` are written.

**Acceptance:**

- A one-field edit produces a two-cell write (field + `updated_at`).
- No unchanged cell is ever included.
- Formulas and numeric types survive unrelated edits.

---

### F4 — P1: Edit/delete can be redirected by concurrent row changes (client-side TOCTOU)

**Provenance:** Audit A (primary); Audit B incorrectly cleared this; Audit C missed it.

**Evidence (verified):**

- `findUnchangedBook` (`app.js:1896`) reads the Sheet, verifies headers and the book's `id`, and returns a **row number**.
- The caller then writes to that row in a separate request:
  - delete: `app.js:1938-1939` (`values:batchClear` on the returned row)
  - save: `app.js:2155-2156` (`values:batchUpdate` on the returned row)

A collaborator who sorts, inserts, or deletes rows between the read and the write can move a different book into that row number.

The same window exists for **columns**: `findUnchangedBook` compares `sheetHeaders`, then the caller computes column letters from `sheetHeaders`. A column reorder between the compare and the write sends the right value to the wrong column even if the row is correct. Treat header verification and row verification as two separate races; a second read narrows both but guarantees neither.

**Important constraint:** the Sheets values API has no conditional/compare-and-swap write. A purely client-side fix **cannot prevent** this race. Do not claim otherwise.

**Required behavior (achievable):**

1. Shrink the window: re-validate the row identity immediately before the write (the existing read is already close; keep it).
2. **Detect** misdirection after the write: re-read the target row and verify it still/now contains the expected `id`.
   - Save: after `batchUpdate`, read the row; if `id` is not the edited book's id, throw a conflict error and force a refresh.
   - Delete: after `batchClear`, read the row; if a non-empty `id` is present, throw a conflict error.
3. Never report success when verification fails.
4. Add a code comment and a short README note: safe multi-writer behavior requires server-side coordination (Apps Script/proxy) and is out of scope for the static client.

**Implementation notes:**

- Add a helper `assertRowIdentity(rowNumber, expectedId)` that reads `'Books'!A{row}:{last}{row}` or the full sheet and compares `id`.
- Surface a clear message: "This book moved in the Sheet while saving. Your change may not have been applied. Refresh and review the row." Do not silently refresh over the user's editor without telling them.
- For delete, if verification fails, do not close the editor.

**Tests:**

- Mock a row shift between the read and the write. Assert the app surfaces a conflict and does not show "saved"/"deleted".
- Assert normal save/delete still succeeds and verifies.

**Acceptance:**

- A detected misdirection produces an explicit conflict error, never a success state.
- The limitation is documented.
- **OWNER DECISION (optional):** whether to also design a server-side lock. Do not build it in this pass without approval.

---

### F5 — P1: Manual "Add a book" appends with stale headers and a stale duplicate check

**Provenance:** Audit B (primary).

**Evidence (verified):**

- `appendBook` (`app.js:1907`) writes `sheetHeaders.map(...)` directly.
- The new-book branch of the save handler calls `appendBook(valuesByHeader)` at `app.js:2168` without re-reading the Sheet.
- Duplicate ISBN is checked only against in-memory `books` at `app.js:2141`.
- Other write paths (`findUnchangedBook`, import) do re-read and compare headers.

If a collaborator reorders columns or adds a duplicate ISBN after the last refresh, the manual add writes into the wrong columns or creates a duplicate.

**Required behavior:** before a manual append, re-read the Sheet, verify headers match `sheetHeaders`, and re-check ISBN against fresh rows.

**Implementation:**

1. Extract the read+header-compare portion of `findUnchangedBook` into a helper, e.g. `readFreshRows()` that returns `{ rows, headers }` and throws `"The Books headers changed. Refresh and check the Sheet before continuing."` on mismatch.
2. In the new-book branch:
   - call `readFreshRows()`;
   - if `isbn`, scan fresh rows for the same normalized ISBN (excluding none, since this is an add) and reject with `"This ISBN is already in the catalog."`;
   - then `appendBook`.
3. Keep the existing `missingHeaders()` pre-check.

**Tests:**

- Reorder headers remotely between open and add: assert an error and **no** append request.
- Add a duplicate ISBN remotely: assert rejection and no append.
- Happy path: assert the append payload follows fresh `sheetHeaders`.

**Acceptance:**

- A stale header order can never reach `appendBook`.
- Remote duplicates are rejected.

---

### F6 — P2: CSV import drops distinct editions that share title and author

**Provenance:** Audit A (primary); B/C flagged related dedup issues.

**Evidence (verified):**

`assets/js/app.js:1746-1752`:

```js
const isbns = new Set(existing.map(book => normalizeIsbn(book.isbn)).filter(Boolean));
const titles = new Set(existing.filter(book => book.title)
  .map(book => (book.title.trim() + '\u0000' + book.author.trim()).toLocaleLowerCase()));
...
if ((isbn && isbns.has(isbn)) || titles.has(identity)) continue;
```

A row with a different valid ISBN is skipped whenever its title+author matches, so multiple editions are lost on reimport.

**Required behavior:**

- If both records have an ISBN, match on ISBN only.
- Use title+author only when at least one side lacks an ISBN.
- Collapse internal whitespace and casefold consistently with `book-match.js` / `duplicates.js`.

**Implementation:**

1. Build two indexes from existing rows:
   - `isbns` for rows with a non-empty normalized ISBN.
   - `titleAuthors` for rows **without** an ISBN.
2. For each import row:
   - if it has an ISBN: skip only if `isbns.has(isbn)`; otherwise import.
   - if it has no ISBN: skip if `titleAuthors.has(identity)`; otherwise import.
3. Apply the same rules when deduplicating rows within the import file.
4. Normalize identity with a shared helper: `title.trim().replace(/\s+/g, ' ').toLocaleLowerCase()` + `'\u0000'` + the same for author.

**Tests (`tests/csv.test.cjs` + import flow test):**

- Same title/author, different ISBNs → both imported.
- Same ISBN, different metadata → second skipped.
- Alternate representations of the same ISBN (hyphens/spaces) → recognized as the same ISBN.
- Missing ISBN, same title/author → skipped.
- Missing author with matching title → behavior is explicit and tested (define whether title-only is a match).
- Internal whitespace differences → treated as the same identity.
- Reimport of a CSV exported from a multi-edition catalog preserves all editions.

**Acceptance:**

- Distinct editions are never dropped solely because title+author match.
- Existing dedup behavior for missing ISBNs is preserved.

---

### F7 — P2: CSV export omits custom columns and allows formula injection

**Provenance:** Audit B and Audit C (overlapping).

**Evidence (verified):**

- `app.js:1767` exports `[headers, ...books.map(book => headers.map(...))]` — only the 16 built-in columns. Custom Sheet columns are preserved by the upgrade path but silently omitted from the "backup."
- `assets/js/csv.js:16` quotes only for `"`, `,`, CR, LF. Cells starting with `=`, `+`, `-`, `@`, tab, or CR are passed through, so opening the export in Excel/LibreOffice can evaluate untrusted Google Books/Open Library metadata (CWE-1236).

**Required behavior:**

- Export every column present in `sheetHeaders`, in Sheet order.
- Neutralize formula-leading cells in a documented, testable way.

**Implementation:**

1. Export header row = `sheetHeaders`; map each book over `sheetHeaders`. Fall back to `headers` only if `sheetHeaders` is empty.
2. In `formatCsv`, prefix a single quote (`'`) to cells matching `/^[=+\-@\t\r]/`, **except** plain numbers (`/^-?\d+(\.\d+)?$/`) so negative numeric values are not mangled.
3. Document the behavior in a comment: the apostrophe is an Excel text marker; it is not part of the displayed value.
4. Do not change `parseCsv`.

**Tests (`tests/csv.test.cjs`):**

- `=1+1`, `+cmd`, `-2+3`, `@SUM(A1)` are neutralized.
- `-12.5` stays a plain number.
- A custom column appears in the export header and rows.
- Round-trip: export then import preserves custom columns (coordinate with F6).

**Acceptance:**

- Export is a full-column backup.
- Formula-leading values cannot execute on open.
- No regression in quoting/escaping.

---

### F8 — P2: Privacy policy and terms describe removed cover features; service worker code is dead

**Provenance:** all three audits.

**Evidence (verified):**

- `privacy.html:77-80` says ISBNs are sent to Open Library "to fetch cover images."
- `privacy.html:111-112`, `:124` describe clearing cached covers in Settings; no such control exists (Settings only toggles local blue thumbnails).
- `privacy.html:120` says `Settings → Disconnect`; the button is labeled **Disconnect session** (`index.html:681`).
- `terms.html:45-46` says book details and covers come from third-party catalogs.
- `service-worker.js` only handles `CLEAR_COVER_CACHE` for `annas-annals-covers-v1`; nothing sends that message. It has no `fetch` handler and no app-shell cache.
- The SW is registered at `app.js:15`; "Update app" uses `getRegistration()` at `app.js:791`.

**Required behavior:** disclosures match actual behavior. No dead cache protocol remains.

**Implementation:**

1. Rewrite the cover paragraphs:
   - ISBN lookups send the ISBN to Open Library and Google Books for metadata (accurate).
   - Cover images are local CSS-drawn blue thumbnails; no cover images are fetched or cached.
2. Remove the "clear cached covers" instructions.
3. Change `Settings → Disconnect` to **Settings → Disconnect session**.
4. Update `terms.html` to drop third-party cover claims; keep metadata-provider language.
5. Service worker: choose one.
   - **Preferred:** delete `service-worker.js`, remove the registration at `app.js:15`, and make "Update app" fall back to the `?_update=` reload (it already does when `getRegistration()` is null). Remove `tests/service-worker.test.cjs`.
   - **Alternative:** keep the SW and add an `activate` handler that deletes `annas-annals-covers-v1`, and remove the unused `CLEAR_COVER_CACHE` listener. Do not claim offline support.
6. If you delete the SW, ensure `app.js:791` still works (`getRegistration()` returns `undefined`, then it reloads).

**Tests:**

- Update/remove `tests/service-worker.test.cjs` to match the chosen behavior.
- Add a copy assertion if the repo already tests static strings (optional).

**Acceptance:**

- No policy text references cover fetching, cover caching, or a cache-clearing control.
- No unreachable service-worker message type remains.
- "Update app" still reloads.

---

### F9 — P2: Third-party scanner script has no integrity; no CSP; token is in `localStorage`

**Provenance:** Audit B and Audit C (Audit A omitted this entirely).

**Evidence (verified):**

- `index.html:24-27` loads `https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js` with `async`, no `integrity`, no `crossorigin`.
- The Google bearer token and expiry are stored in `localStorage` (`app.js:1368`). On `https://<user>.github.io/<repo>`, project sites share an origin, so other Pages repos under the same account can read `localStorage`.
- There is no CSP.
- The app has no HTML-injection sinks, so this is defense-in-depth, not an active XSS.

**Required behavior:** reduce third-party script risk; add a tested CSP; document the token-storage limitation.

**Implementation:**

1. **Vendor the scanner (preferred).** Download the pinned `html5-qrcode@2.3.8` minified build into `assets/js/vendor/html5-qrcode.min.js`, add its license/attribution, and change the script tag to `src="assets/js/vendor/html5-qrcode.min.js"`. This removes the CDN dependency and the SRI maintenance burden.
   - If vendoring is rejected, add `integrity="sha384-..."` + `crossorigin="anonymous"` and pin the version. Compute the hash with:
     `curl -s <url> | openssl dgst -sha384 -binary | openssl base64 -A`.
2. **Add a CSP `<meta>`** early in `<head>`, before any script. Start from:
   ```
   default-src 'self';
   script-src 'self' https://accounts.google.com https://apis.google.com;
   style-src 'self' 'unsafe-inline' https://fonts.googleapis.com;
   font-src https://fonts.gstatic.com;
   img-src 'self' data: blob:;
   connect-src 'self' https://sheets.googleapis.com https://www.googleapis.com https://openlibrary.org https://accounts.google.com;
   frame-src https://accounts.google.com https://content.googleapis.com https://docs.google.com;
   object-src 'none';
   base-uri 'self';
   form-action 'self'
   ```
   Validate against GSI, Picker, and the scanner. Adjust only what the console proves is required. Note that `frame-ancestors` is ignored in a meta CSP.
3. Add a short README note: the token is in `localStorage`; on shared `github.io` origins this is a known limitation; a custom domain or server-side token exchange is the long-term fix (see `docs/TODO.md`).
4. Do **not** move auth server-side in this pass.

**Tests / verification:**

- Manual: sign-in, Picker, scan (camera + photo), lookup, save, export all work under the CSP.
- Automated: assert the CSP meta exists and the scanner script is same-origin (if vendored).
- Check deployed **response headers** separately. A meta CSP is a fallback; if the host can send `Content-Security-Policy`, prefer the header and do not duplicate conflicting policies.

**Acceptance:**

- No unverified third-party script executes with token access.
- CSP ships only after the manual checklist passes.
- The limitation is documented.

---

### F10 — P2: Delete leaves the editor editable and orphans custom-column data

**Provenance:** Audit C (Audit B/C overlap).

**Evidence (verified):**

- `app.js:1926-1943`: delete sets `busy = true`, disables only `save`/`delete`, and does not use `setBookSavePending`. Cancel/close/editor fields remain usable while the request is in flight.
- `finally` runs `$('save').disabled = false` unconditionally, re-enabling Save even when `hasBookEdits()` is false.
- `batchClear` ranges are `headers.filter(key => sheetHeaders.includes(key))` — built-in columns only. Custom-column cells on the row are left behind.

**Required behavior:** delete locks the editor like save does, restores button state correctly, and clears all columns.

**Implementation:**

1. Add `setBookDeletePending(pending)` mirroring `setBookSavePending`: set `busy`, disable `save`/`cancel-edit`/`close-editor`/`edit-from-details`, mark `editor-body` inert, update the save label.
2. Replace the manual `busy`/`disabled` toggles in the delete handler with it.
3. In `finally`, call `updateBookSaveButton()` (and `setBookDeletePending(false)`) instead of forcing `save.disabled = false`.
4. Build clear ranges from `sheetHeaders` (all columns), not `headers`.
5. Keep the two-step "Confirm delete" UX.

**Tests:**

- During a pending delete, cancel/close are disabled and the editor is inert.
- After a failed delete, Save reflects `hasBookEdits()`.
- Custom column cells are included in `batchClear`.

**Acceptance:**

- No editing/canceling during delete.
- No orphaned custom-column data.
- Button state is derived, not hard-coded.

---

### F11 — P2: Book lookup has no timeout, masks errors, and is not wired into manual lookup

**Provenance:** Audit C.

**Evidence (verified):**

- `book-lookup.js:76-92` `lookupOpenLibraryDetails` uses raw `fetch` with no timeout (unlike `fetchLookup`, which has a 5 s `AbortController`).
- `book-lookup.js:61`: if Google Books rejects and Open Library fulfills with `null`, the error is swallowed and reported as "No match found."
- `app.js:1166` fires `lookupOpenLibraryDetails` after `publish()`, mutating `metadata` asynchronously; a fast "Add book" can race the description/series population.
- The manual editor's "Find book details" path (`app.js:2080`) does not call `lookupOpenLibraryDetails`.

**Required behavior:** bounded lookups, accurate errors, no post-publish mutation race.

**Implementation:**

1. Give `lookupOpenLibraryDetails` the same timeout/abort treatment as `fetchLookup` (reuse a shared `fetchJson(url, timeoutMs)` helper).
2. Distinguish outcomes:
   - both providers failed → "Book lookup unavailable. Enter details manually."
   - both succeeded but no match → "No match found."
3. Make details deterministic: have `lookupBookMetadata` await the Open Library details (or return a `detailsPromise`) and await it before `publish()` enables Add. Prefer awaiting inside the lookup flow so the UI never publishes a half-populated book.
4. Wire `lookupOpenLibraryDetails` into the manual editor lookup if the result shape supports it; otherwise note it as intentionally scan-only.

**Tests:**

- Timeout aborts and surfaces "unavailable", not "no match".
- Google failure + Open Library null → "unavailable".
- Details resolve before the result is publishable (no post-publish mutation).
- Manual lookup populates description/series if wired.

**Acceptance:**

- No unbounded lookup request.
- Error text matches the actual failure.
- No race between details and Add.

---

### F12 — P3: Library upgrade can exceed the sheet's column count

**Provenance:** Audit C.

**Evidence (verified):**

`app.js:1697` appends missing headers with `updateCells` at `columnIndex: names.length` without checking `gridProperties.columnCount`. The default Sheet has 26 columns; 16 standard + more than 10 custom columns exceeds it, and the batchUpdate is rejected.

**Required behavior:** expand columns before writing headers.

**Implementation:**

1. Read `gridProperties.columnCount` from the metadata already fetched at `app.js:1688`.
2. If `names.length + missing.length > columnCount`, prepend an `appendDimension` request (`dimension: 'COLUMNS'`, `length: deficit`) or an `updateSheetProperties` with a larger `columnCount`, **before** the `updateCells` request.
3. Keep the existing formula/blank-header guards.

**Tests:**

- A sheet with exactly `names.length` columns and missing headers succeeds.
- A sheet at the 26-column default with >10 custom columns succeeds.
- The request order puts dimension expansion before `updateCells`.

**Acceptance:**

- Upgrade never fails due to insufficient columns.

---

### F13 — P3: UI/UX and accessibility nits

**Provenance:** Audit B and Audit C.

**Items (verified):**

1. **No desktop refresh action.** Pull-to-refresh is standalone-only (`app.js:399`). Add a visible **Refresh** button in the library view wired to `refresh()`, disabled while busy. Alternatively change error copy from "Refresh the library" to "Reload the page." Prefer the button.
2. **Dead `.ios-safari-tab` toggle.** `app.js:392` toggles it; no rule exists in `style.css`; `tests/session.test.cjs:975` asserts it. Either add the intended safe-area CSS or remove the toggle and the test. Do not leave it half-wired.
3. **`_update` stays in the URL.** `app.js:794` sets `_update` and `location.replace`s. On load, strip it with `history.replaceState` so it does not persist.
4. **Typo:** `index.html:516` "Google Google Drive."
5. **Typo:** `README.md:95` "does leaves" → "does leave."
6. **Stale path:** `assets/js/config.js:1` references `simple/README.md`, which does not exist.
7. **Missing favicon:** add `<link rel="icon" href="assets/icons/icon-180.png">` (or a proper favicon) to stop `/favicon.ico` 404s.
8. **ISBN mobile keyboard:** `index.html:967` uses `inputmode="numeric"`; ISBN-10 can end in `X`. Change to `inputmode="text"` (the Check view already uses text).
9. **`textarea:focus-visible` missing:** add it to the selector at `style.css:385`; the fallback is ~1.5:1 contrast.
10. **`#scroll-top` outside `<main>`:** move it inside the main landmark or give it an appropriate role/label.
11. **Editor photo input not reset:** after selection (`app.js:2069`), clear `input.value` so selecting the same file twice fires `change`.
12. **Manifest polish:** add `description` and a maskable icon.
13. **Scanner lifecycle:** review `assets/js/scanner.js` — it lacks `'use strict'`, contains a stale Alpine.js comment, and leaves the `Html5Qrcode` instance allocated until the next `start`/`scanFile`/`stop`. Also verify the contrast-boosted fallback path's use of the global `normalizeIsbn` and add disposal coverage. Do not rewrite the scanner; make targeted fixes with tests.

**Tests:** extend `session.test.cjs` for refresh wiring, `_update` cleanup, and photo-input reset where practical. If you remove the `.ios-safari-tab` toggle, update the assertion at `tests/session.test.cjs:975` and any related setup. The rest are static/manual.

**Acceptance:** no dead feature toggles; desktop users can refresh; mobile ISBN entry accepts `X`; focus ring passes 3:1.

---

### F14 — P3: Repo, tooling, and documentation hygiene

**Provenance:** all three audits.

**Items (verified):**

1. **Prettier drift:** `npx prettier --check` fails on `index.html`. Run `npm run markup` (or `npx prettier --write "*.html"`) and keep the diff formatting-only.
2. **Tracked `.DS_Store`:** `git ls-files` includes it; `.gitignore` only ignores `node_modules`. Run `git rm --cached .DS_Store` and add `.DS_Store` (and `**/.DS_Store`) to `.gitignore`.
3. **No `test`/`check` scripts.** Add:
   ```json
   "test": "node --test tests/*.test.cjs",
   "check": "html-validate \"*.html\" && stylelint \"assets/css/**/*.css\" && prettier --check \"*.html\" \"assets/css/**/*.css\""
   ```
   Keep `markup` as the write-mode formatter.
4. **No CI.** Add `.github/workflows/ci.yml` running `npm ci`, `npm test`, `npm run check` on push/PR. Pin Node 20+.
5. **Dev-only advisories:** `npm audit fix` for `cross-spawn`; upgrade `html-validate` to 11.x (breaking) and fix config. Re-run `npm audit` and `npm run check`.
6. **Stale docs:** `docs/EXPLORATION_PLAN.md` describes an Apps Script backend, seven tabs, lending, PDFs, and Gemini that do not exist. Archive it or rewrite it; update the link at `README.md:139`. Remove `docs/superpowers/plans/` from the public repo or move it to an internal location.
7. **No LICENSE.** **OWNER DECISION:** choose a license (MIT/Apache-2.0/etc.). Do not pick one unilaterally.
8. **Untested areas:** add coverage for CSV import/export end-to-end, `assignBookId`, `createLibrary`, `boostBarcodeContrast`, column resizing, and duplicate-view toggling as the related findings are fixed.
9. **Monolithic `app.js`:** do **not** modularize in this pass. Note it as future work. If you must, do it as a separate, behavior-preserving change with tests.
10. **Hardcoded Tailscale path** in `scripts/dev.sh`: document as macOS-only or detect the binary path.

**Acceptance:** `npm test` and `npm run check` exist and pass locally and in CI; no tracked OS cruft; docs match the repo; license decided by the owner.

---

## 5. Implementation order and commit plan

Use one commit per finding (or per tightly coupled pair). Do not mix formatting with behavior.

| Phase | Findings | Rationale |
| --- | --- | --- |
| 1 | **F1 + F2** | Onboarding blocker + the corruption path it exposes. Must land together. |
| 2 | **F3, F5** | Silent data loss on save and add. Highest everyday risk. |
| 3 | **F4, F10** | Concurrency detection and delete state. |
| 4 | **F6, F7** | CSV correctness and injection. |
| 5 | **F8, F9** | Compliance and supply chain. |
| 6 | **F11, F12** | Lookup reliability and upgrade edge case. |
| 7 | **F13, F14** | Polish, tooling, docs. |

Commit message convention: `fix: <finding id> <short description>` (e.g., `fix: F1 enable first-run library creation`). Include tests in the same commit. Reference this document in the PR body.

---

## 6. Do not act on these claims

These appeared in one or more source audits but are wrong, unverifiable, or out of scope. Do not "fix" them.

- **"Edit/delete are race-free because they call `findUnchangedBook`."** False. See F4. Do not add a test that asserts atomicity the API cannot provide.
- **"Shared `github.io` localStorage is a High-severity vulnerability."** Real but limited: the token is short-lived and `drive.file`-scoped, and there are no injection sinks. Handled as P2 in F9; do not build a backend for it in this pass.
- **"The committed `apiKey`/`clientId` are secrets."** They are public identifiers by design. The only real concern is quota abuse if `localhost:8000` is allowed on the production key; that is a console-configuration note, not a code fix. Do not remove the config.
- **"Privacy policy drift blocks OAuth verification."** Plausible but not proven. Fix the text (F8); do not assert a verification outcome.
- **"Modularize `app.js` / add a bundler."** Out of scope. The no-build constraint is intentional.
- **"Add offline support."** The service worker currently does nothing useful. Either delete it or make it honest (F8); do not build an app-shell cache in this pass.
- **"Replace the whole CSV layer / add a library."** Keep the dependency-free implementation.

---

## 7. Definition of done

A finding is done only when all of the following are true:

- [ ] Code change is scoped to the finding and matches surrounding style.
- [ ] A regression test exists that fails before the fix and passes after.
- [ ] `node --test tests/*.test.cjs` passes (count should grow, never shrink without justification).
- [ ] `npx html-validate "*.html"` passes.
- [ ] `npx stylelint "assets/css/**/*.css"` passes.
- [ ] `npx prettier --check "*.html" "assets/css/**/*.css"` passes.
- [ ] No new `innerHTML`/`eval`/`USER_ENTERED`/widened OAuth scope.
- [ ] The PR/commit message names the finding ID and summarizes behavior change.
- [ ] For F9, the manual CSP checklist (sign-in, Picker, camera scan, photo scan, lookup, save, export) was run and recorded.

Final full run:

```bash
npm ci
node --test tests/*.test.cjs
npx html-validate "*.html"
npx stylelint "assets/css/**/*.css"
npx prettier --check "*.html" "assets/css/**/*.css"
npm audit --omit=dev
```

---

## 8. Open questions for the owner

Only these require a human decision; everything else can proceed.

1. **License (F14):** which license should the project use?
2. **Service worker (F8):** delete it, or keep it and add honest cache cleanup? (Recommend delete.)
3. **Concurrent writers (F4):** is detection + documentation acceptable for now, or should a server-side lock be designed?
4. **Custom columns (F7):** confirm they are part of the supported backup contract (the plan assumes yes).
5. **`html-validate` major upgrade (F14):** acceptable to take the breaking upgrade now?

---

## 9. One-paragraph summary for the implementing agent

Fix the onboarding blocker first by enabling library creation when disconnected, and make creation atomic so the new spreadsheet ID, headers, and catalog activate together with writes blocked. Then stop the save path from rewriting unchanged cells (it currently destroys formulas and coerces types), revalidate headers/ISBN before manual appends, and add post-write row-identity verification for edit/delete (true prevention needs a server). Follow with ISBN-aware CSV import matching, full-column and formula-safe CSV export, delete lockout/custom-column cleanup, and lookup timeouts. Then correct the privacy/terms text and remove the dead cover-cache protocol, vendor the scanner and add a tested CSP, and finish with the accessibility, refresh, URL, typo, favicon, and repo/CI hygiene items. Keep every change scoped, test-first, and within the existing zero-build, no-innerHTML, RAW-write architecture.

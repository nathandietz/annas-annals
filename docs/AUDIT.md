# Anna’s Annals audit and remediation handoff

This audit covers commit `f6dea63`. Anna’s Annals is a static web app that uses Google Sheets as its catalog and Google OAuth with the `drive.file` scope. Start with first-run creation and safe library switching. A first-time user cannot create a library through the current UI, and a connected user can write catalog data into the wrong columns while switching to a newly created Sheet.

Use the file references against the audited commit, then check whether each finding still applies to the implementation branch. Add focused regression tests for the write paths using the existing mocked Google API harness. Preserve `RAW` Sheets writes, the per-file OAuth scope, and existing support for custom columns. Keep structural refactoring separate from the correctness changes so the fixes are easy to review.

## P0 · Fix first-run creation and library switching together

**First-run creation is unreachable.** Settings disables **Create new library** when disconnected, and its handler also returns early. The form already has a `connect('create', name)` path for users with no token. The README directs new users to the disabled action. The main connection flow opens a Picker for existing Sheets, and a blank Sheet cannot load as a catalog without a valid Books header row. Existing tests assert the disconnected button is disabled. [Connection controls](../assets/js/app.js#L146) · [Creation dialog and submit](../assets/js/app.js#L1618) · [README setup](../README.md#L115) · [Existing test](../tests/session.test.cjs#L782)

**Creating a second library can corrupt writes.** After the create request returns, `createLibrary` changes the active spreadsheet ID before loading the new headers and catalog. The old catalog remains editable, and `creatingLibrary` does not guard the normal write paths. A mocked reproduction appended against the new Sheet using the old column order, putting the generated ID in `title`. Creation also leaves view state behind that the Picker path already resets. [Creation transition](../assets/js/app.js#L1421) · [Picker transition](../assets/js/app.js#L1384) · [Append mapping](../assets/js/app.js#L1907)

**Implement and verify**

- Let a disconnected user open the creation dialog, authorize, and create a usable library. Update the disconnected-control tests to distinguish Create from actions that require an existing connection.
- Load the new catalog against an explicit target and activate its spreadsheet ID, headers, catalog, and applicable view state together. Coordinate creation with pending saves, edits, deletes, imports, upgrades, and connection changes. Use the existing connection-attempt and session checks where applicable.
- Test first-run creation, creation from an existing catalog whose header order differs, delayed catalog loading, and a failed or superseded load. Assert that no mutation can combine an ID from one library with headers or books from another. Verify that failure keeps the previous usable connection, or leaves a first-time user disconnected with a recovery message if the Sheet was created remotely.

## P1 · Protect catalog writes

| Finding | Fix and acceptance check |
| --- | --- |
| **Manual Add Book trusts cached headers and ISBNs.** A collaborator can reorder columns or add the same ISBN since the last refresh. | Read current headers and compare them before append. Recheck the normalized ISBN against current rows, including when a cached match might be stale. Test reordered headers and a remotely added ISBN. Neither case should submit an invalid append. [Manual save](../assets/js/app.js#L2130) · [Scan save check](../assets/js/app.js#L1118) |
| **Editing one field rewrites every standard cell.** A mocked Notes-only edit resent numeric Pages as a string. The same path can overwrite a formula with its displayed value. | Generate the update from the fields the user changed plus `updated_at`. Test the outgoing request for a Notes-only edit, an intentionally cleared field, and an unchanged formula or number. Preserve IDs, creation timestamps, and untouched cells. [Edit payload](../assets/js/app.js#L2144) |
| **Edit and delete resolve a row number in one request and mutate it in another.** Sorting, inserting, or deleting rows in between can move another record into that position. Column validation has a similar timing window. | Evaluate stable identity or a write protocol that actually coordinates the supported writers. Verify the chosen Sheets API semantics and account for existing libraries. Simulate a row move after validation and assert that the intended record changes or the operation fails safely. A second read can narrow the window. It cannot guarantee the target remains in place. Document any remaining limitation for direct Sheet collaborators. [Row validation](../assets/js/app.js#L1896) · [Delete mutation](../assets/js/app.js#L1939) · [Edit mutation](../assets/js/app.js#L2156) |

## P2 · Correct CSV behavior and disclosures

- **Preserve distinct editions on import.** The title-author match currently overrides differing valid ISBNs. Use normalized ISBN when both records have one, and define when a title-author fallback applies if either ISBN is absent. Match against existing rows and earlier rows in the same file. Reuse the catalog’s whitespace normalization where it fits, and cover missing authors explicitly so title-only collisions are intentional. Test two editions with distinct ISBNs, alternate representations of the same ISBN, and missing ISBNs. [Import deduplication](../assets/js/app.js#L1744) · [Catalog matching](../assets/js/book-match.js#L7)
- **Define and test the CSV export contract.** Export includes standard fields only, so a Sheet with custom columns cannot be backed up fully through this workflow. CSV quoting also leaves formula-leading values interpretable by some spreadsheet readers. Decide whether the feature is a catalog export or a full backup, make that clear in the UI or docs, and handle formula-leading text for the targeted spreadsheet clients. Verify ordinary text, numeric values, formula-like literals, and round-trip behavior under the chosen contract. [Export](../assets/js/app.js#L1766) · [CSV formatter](../assets/js/csv.js#L16)
- **Correct privacy and terms copy.** Replace references to automated Open Library cover requests, cached covers, and the cache-clearing control with the current behavior. Distinguish local thumbnail display from external ISBN metadata lookups and use the current **Disconnect session** label. Check each statement against the current UI and request paths. The copy mismatch is confirmed. Its effect on Google OAuth verification is unverified. [Privacy policy](../privacy.html#L76) · [Terms](../terms.html#L46) · [Settings](../index.html#L681)

## P2 · Harden browser dependencies and session storage

- **Protect the pinned scanner script.** Self-host the pinned `html5-qrcode` build or add verified Subresource Integrity and the required cross-origin attribute to its CDN tag. Evaluate a Content Security Policy against the real Google OAuth, Picker, book lookup, and scanner flows. The checked-in HTML establishes the missing integrity attribute and lack of a meta CSP. Check deployed response headers separately. [Script tags](../index.html#L22) · [Session persistence](../assets/js/app.js#L1368)
- **Verify the deployed origin and key settings.** Google access tokens live in `localStorage`, which is scoped to an origin. Other sites published under paths on the same origin share access to that storage. If deployment uses a shared GitHub Pages origin, prefer a dedicated origin or evaluate the server-side session design already tracked. The browser identifiers are public. Check whether the production key actually allows the documented localhost referrer, and separate development credentials if production currently permits that referrer. [Session persistence](../assets/js/app.js#L1368) · [Local setup](../README.md#L122) · [OAuth and Books roadmap](TODO.md#L3)

## P3 · Reliability, accessibility, and repository follow-up

| Area | Finding and follow-up |
| --- | --- |
| **Delete and custom columns** | Pending delete leaves fields interactive, and failure unconditionally enables Save. Close and cancel already check `busy`. Restore controls from actual editor state after failure. Deletion clears only built-in columns, leaving custom data in a row the catalog hides. Define the intended custom-column behavior and test it before changing deletion semantics. [Delete](../assets/js/app.js#L1926) · [Cancel guard](../assets/js/app.js#L1862) |
| **Library upgrade** | Header writes assume enough grid columns exist. Check capacity and expand if needed. Test a Sheet with a trimmed grid and a Sheet with custom columns. [Upgrade](../assets/js/app.js#L1681) |
| **Lookup and scanner** | Optional Open Library detail fetches lack a timeout and may finish after a scan result is saved. The manual editor omits this enrichment, and a failed Google request with no Open Library match can appear as a definitive no-match result. Test fast saves, enrichment failures, and provider errors. Review photo re-selection, contrast fallback, scanner disposal, and the mobile ISBN keyboard’s support for ISBN-10 ending in X. [Scan lookup](../assets/js/app.js#L1160) · [Providers](../assets/js/book-lookup.js#L60) · [Photo scanning](../assets/js/scanner.js#L187) · [Editor ISBN](../index.html#L967) |
| **Refresh and service worker** | Browser-tab users are told to refresh but have no catalog refresh action. Provide an action or direct users to reload. The worker listens for an unused cover-cache message and has no app-shell fetch handler. Decide whether to retire it or use it for deliberate cache cleanup. Treat offline support as a separate product decision. Check whether the Update App cache-busting parameter needs to persist in the URL. [Refresh setup](../assets/js/app.js#L399) · [Update App](../assets/js/app.js#L794) · [Service worker](../service-worker.js) |
| **UI and accessibility** | The iOS Safari class toggle has no CSS consumer. Verify whether tab spacing still needs adjustment before restoring styles or removing the toggle and its test. Give textareas a visible, high-contrast focus indicator. Review the scroll-top landmark placement, favicon and manifest metadata, and fix the duplicated “Google” fallback text. [iOS detection](../assets/js/app.js#L385) · [Focus styles](../assets/css/style.css#L133) · [Fallback text](../index.html#L516) · [Scroll control](../index.html#L1042) |
| **Tooling and docs** | Fix Prettier drift, update the audited development dependencies, and add read-only test and check scripts plus CI. Review coverage for CSV transfer, ID assignment, and catalog controls as those paths change. Clean up tracked `.DS_Store`, stale copy and paths, and outdated README links. The owner should choose a license before one is added. Review whether old plans and the macOS-specific helper belong in user-facing docs. Consider module boundaries, JavaScript linting, and cache-busting changes separately. [Package scripts](../package.json) · [Lockfile](../package-lock.json) · [README docs links](../README.md#L139) · [Exploration plan](EXPLORATION_PLAN.md) · [Development helper](../scripts/dev.sh) |

## Verification baseline and handback

On `f6dea63`, all 116 Node tests, HTML validation, and Stylelint passed. Prettier flagged `index.html`. The source audits reported four development dependency advisories, including the Windows-specific `cross-spawn` advisory, and zero findings in the production-only audit. Advisory results can change. Live OAuth, Picker, camera behavior, deployed settings, and real collaborative Sheet writes remain unverified.

```sh
node --test tests/*.test.cjs
./node_modules/.bin/html-validate "*.html"
./node_modules/.bin/stylelint "assets/css/**/*.css"
./node_modules/.bin/prettier --check "*.html" "assets/css/**/*.css"
npm audit
npm audit --omit=dev
```

Report the findings fixed, the regression cases and checks run, and any remaining concurrency limits or live checks that still need verification.

# Architecture and exploration notes

## Current architecture

Anna’s Annals is a static, zero-build web app served from GitHub Pages. One Google Sheet is the database; the browser calls the Google Sheets, Drive, and Picker APIs directly with the user’s short-lived `drive.file` access token.

- **Catalog:** one `Books` tab. The header row is authoritative; rows are read and written by header name, never by a fixed column order. Custom columns are preserved and included in CSV exports.
- **Views:** card/list catalog, search, duplicate checking, book details, manual editor, camera and photo barcode scanning, and ISBN lookup through Google Books and Open Library.
- **Writes:** Google Sheets `RAW` values only. Changes are scoped to edited cells. The app re-checks headers and row identity around writes, but the Sheets API has no conditional write, so concurrent writers still require server-side coordination for strict safety.
- **Storage:** the selected spreadsheet ID, display preferences, and (optionally) the Google email are in `localStorage`. The access token and a per-tab catalog snapshot are in browser storage. No application server stores catalog data.
- **Delivery:** installable web app manifest. There is no service worker and no offline catalog.

See [`README.md`](../README.md) for setup and [`TODO.md`](./TODO.md) for the backlog.

## Known limitations

- On a shared `github.io` origin, other Pages sites can read the same `localStorage`. A custom domain or server-side token exchange is the long-term fix.
- Two people editing the same Sheet can still conflict between the pre-write check and the write. The app detects post-write misdirection and reports it instead of claiming success.
- There is no offline mode or background sync.
- `app.js` is a single file. Splitting it is future work and must stay behavior-preserving with tests.

## Explorations that are not implemented

The repository has no Apps Script backend, lending/member management, digital archive, PDF storage, AI image recognition, or printable labels. Earlier planning documents that described those features do not reflect the current app. Add new capabilities only with an explicit design for storage, privacy, permissions, and conflict handling.

# Lending in Anna’s Annals

## Goal

Record who borrowed a copy, mark it returned quickly, and see its past loans. Keep loan records visible and editable in Google Sheets. Anyone who can view the connected library can see the loan history. Spreadsheet editors can create and return loans.

## Navigation and storage choices

| Approach | Tradeoff | Decision |
| --- | --- | --- |
| Lending inside Library | Keeps three tabs and works well when a book is already open. Finding current loans and recording returns take extra steps. | Provide actions and history in book details. |
| Dedicated app tab plus book details | Adds a fourth tab and gives active loans and returns a home. | Use Check, Library, Loans, Settings. |
| Loan columns in Books | Makes current status visible alongside each book. Recording a second checkout requires overwriting or extending that book row. | Keep Books as the catalog. |
| Loans tab in the library spreadsheet | Lets the app and spreadsheet track a separate row per loan with the library’s existing sharing and connection. | Use this approach. |
| Private lending spreadsheet | Supports different access lists for books and loans. Requires a second file and more setup. | The library’s existing sharing covers this use case. |

## App experience

- **Loans** defaults to Active, with overdue loans first, then the next due dates, then loans without a due date. Search by title or borrower. The Overdue and Returned filters show their respective records. Returned is ordered newest return first. On desktop use aligned rows, and on mobile stack each row’s details beside its action. Keep the existing navigation style and fit four labeled buttons in the floating mobile bar.
- **New loan** opens a searchable picker for available copies. Search by title, author, or ISBN. If several copies match, show shelf location and edition details where available. Use the current catalog’s copy ID after selection. Require a borrower name and offer an optional due date. The first release uses the existing Check scanner for ownership checks. A dedicated lending scanner can follow if needed.
- **Book details** shows current availability and a Lending history section with borrower, checkout date, and return date for each loan. An editor can lend the selected copy or mark the active loan returned. A book without an ID needs the existing Assign ID action first. If a copy’s ID is duplicated in Books, explain what the editor needs to fix in the spreadsheet.
- **Mark returned** records the return timestamp and updates both the list and book details. If another editor already returned the loan, refresh and display the recorded return. Users with view access see the same list and history with action buttons hidden.
- **Setup** creates a ready-to-use Loans tab for new libraries. For an existing library with no Loans tab, the Loans screen offers **Enable lending** to editors. Show that anyone with access to the library spreadsheet can see the loan records. Viewers see a short message that lending has yet to be enabled. An existing tab named Loans gets validated and is never replaced automatically. Missing or ambiguous headers produce repair instructions on the Loans screen, while Check and Library remain usable.

## Sheet format

Use one row per checkout, with a frozen header row. A return fills in the existing row. Each new checkout appends a row.

| Header | Meaning |
| --- | --- |
| `loan_id` | Unique, immutable UUID for a checkout. App-created rows get one at checkout. |
| `book_id` | Immutable link to the copy’s existing `Books.id`. |
| `borrower` | Required display name. |
| `checked_out_at` | Required checkout timestamp. |
| `due_on` | Optional calendar date. |
| `returned_at` | Blank while active, filled on return. |
| `title_at_checkout` | Optional title snapshot, filled by the app and used when the Books row is unavailable. |

Read required fields by header name, allowing column moves and extra columns. The app resolves current title and author using `book_id`. Offer optional Title and Author lookup columns for spreadsheet readers, keyed to the Books ID. Keep lookup cells separate from the loan fields the app writes and preserve user formulas. The snapshot keeps a returned loan identifiable if the book is later deleted. An active loan blocks book deletion in the app. If someone removes the book in Sheets anyway, retain the loan in the list, label the catalog link missing, and let an editor return the loan.

Editors can correct borrowers and dates, sort complete rows, and record a return in the Sheet. Document that a manual checkout needs a unique `loan_id` and the matching `book_id`. Leave both IDs intact when editing a loan. Accept ordinary Sheets dates and ISO values with documented date formats. Use the spreadsheet’s time zone for calendar-date comparisons and show a loan as overdue starting the day after its due date. Malformed records and duplicate loan IDs should produce actionable row errors. An unresolved row that could represent an active loan for a copy blocks new checkout for that copy until fixed.

## Loading and writes

- Keep the existing spreadsheet connection and OAuth scope. Reuse cached book metadata and load Loans in one request when opening Loans or book lending details. Index loan rows by book ID in memory. Refresh both datasets when needed so manual Sheet edits can be picked up. Scope loan state to the connected spreadsheet and clear it on disconnect, expiry, or library switch.
- Use a fresh read for both checkout and return. Before checkout, verify the selected book exists uniquely and has no active loan. Use one generated loan ID per user attempt and look for it after an uncertain write result before offering a retry. Before return, find exactly one matching `loan_id`, verify it belongs to the expected book and remains open, and write only the return field. Recheck the result and report conflicts or unconfirmed changes instead of reporting success. Reuse existing write guards and permission handling.
- The Sheets API allows concurrent edits between a read and a write. A sort during a positional write can move the target row before the write completes. Verify the identity and value after the write and direct the editor to refresh and review if verification fails. If two active loans surface for one copy, show the conflicting records and block new checkouts until the records are reviewed. Recommend filter views for people who need to sort while others are editing.
- Leave borrower accounts, notifications, renewals, and bulk checkout for a later request. The borrower name records whose loan it was. Tracking separate staff members who process checkout and return is outside the first release.

## Acceptance checks

- A Books-only spreadsheet connects normally and an editor can enable a Loans tab without modifying Books. A viewer can see loan history after setup and has no write controls.
- Checkout and return work from both the Loans list workflow and book details. The next checkout creates a separate entry. History retains the original borrower and both dates for a returned loan.
- Copies sharing an ISBN can be lent independently. Books without ISBNs can be lent using their ID. A copy already on loan cannot be checked out again through the app in a normal single-editor flow.
- After manual edits or row sorting, refreshed views show the correct borrower and dates. A return started after the sort targets the intended loan. Malformed or conflicting Sheets data is visible and actionable.
- Desktop and phone layouts retain accessible navigation and actions. A failed loan read does not interrupt catalog browsing. Switching libraries does not display loan information from the previous spreadsheet.

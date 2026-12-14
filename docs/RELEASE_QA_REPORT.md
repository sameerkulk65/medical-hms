# Medicare HMS - Release QA Report (partial)

Status: NOT FULLY VERIFIED. See "Not verified" below before releasing.

## Inventory
- Backend modules: 15 (auth, patients, dashboard, staff, appointments, pharmacy, lab, billing, documents, admissions, insurance, audit, emr, critical, whatsapp)
- Prisma models: 83
- API routes: 157 (70 GET, 64 POST, 19 PATCH, 3 DELETE, 1 PUT)
- Frontend pages: 14, shared components: 13
- Roles: Super Admin, Hospital Admin, Doctor, Nurse, Receptionist, Pharmacist, Lab Technician, Accountant, HR Manager, Housekeeping, Patient

## Automated results (actual runs)
| Check | Result |
|---|---|
| `npm --prefix backend run check` | 117 files, 0 failed |
| `npm --prefix backend test` | 349 tests, 349 pass, 0 fail |
| `npm --prefix frontend/frontend run build` | success |

## New tests added: `backend/test/release-sweep.test.js` (6 tests, all pass)
1. Route discovery finds the whole API (150+ routes).
2. Every protected route refuses anonymous callers (401/403). Public routes: login, refresh, logout, forgot/verify/reset password, register, auth options, WhatsApp webhook.
3. A minimal-permission role (Housekeeping) is refused on audit, staff, insurance and billing routes, with no 5xx.
4. Six hostile payloads (script tags, SQL text, 100k-character strings, negatives, huge numbers, bad dates, prototype pollution) on every write route: no 5xx, no stack traces or database internals in responses.
5. Hostile query strings and malformed ids on every read route: no 5xx, no leaks.
6. Malformed JSON gets a 4xx; a 2 MB body gets 413.

## Defects
| ID | Module | Issue | Severity | Fix | Retest |
|---|---|---|---|---|---|
| T1 | Laboratory | "catalog" and "catalogue" mixed in the same module | Low | Unified to "catalogue" (3 places) | Build and tests pass |
| T2 | Nurse duty chart | "organize" while the app uses British/Indian spelling | Low | Changed to "organise" | Build and tests pass |

No critical or high defects were found by the automated sweeps.

## Spelling audit
All user-facing strings in `frontend/frontend/src` and `backend/src` were extracted and scanned for rare words, duplicate words and spacing errors. No misspellings were found beyond the inconsistencies above. This was a script-assisted scan with manual review, not a full read of every rendered page, PDF or print layout.

## Browser QA (isolated temporary database, real built frontend)
- Signed in as Super Admin; all 13 pages opened with the right heading and no console errors (the only error is the expected 401 from the login page's session check).
- No horizontal overflow on any of the 13 pages at 360, 768, 1024, 1366 and 1920 px wide. 390 px was checked by screenshot (dashboard).
- Mobile drawer menu opens and closes; logo sits above the hospital name.
- Header theme toggle and sign-out icon work on desktop and mobile; dark mode persists after reload; sign-out returns to the login page.
- Patient registration form: letters-only and digits-only filters work; submitting an incomplete form shows clear messages ("Last name is required.", "Phone number must be exactly 10 digits.", "Select a doctor for the appointment.").
- Defect T3 (Low, fixed): Patients table action buttons were clipped at 1366 px; they now wrap. Retested in the browser.

## Second QA round (browser, isolated temporary database with sample data)
| ID | Module | Issue | Severity | Fix | Retest |
|---|---|---|---|---|---|
| T4 | Printing | Printing any document (invoice, receipt, prescription, discharge summary, lab report) would produce a BLANK page: the print stylesheet hid the whole dashboard that contains the document | High | Print rules now keep only the document and its parents (`html.printing-doc`, set by `printWithTitle`); no blank extra pages | Invoice checked with the print stylesheet applied: sheet fills the page, totals correct (801 - 10 + 5 = 796, paid 300, due 496) |
| T5 | API | General rate limit was 600 requests / 15 min per address. Staff sharing one hospital network address could lock each other out ("Too many requests") | High | Default raised to 3000; configurable with `API_RATE_LIMIT`. Login, register and password-reset keep their own strict limits | 1,200 patients created in one session with no 429 |
| T6 | Documents | Auto-crop of the "Take photo" capture failed on light backgrounds (text on the page confused the threshold) | Medium | Crop now compares against the background colour at the photo's edge and needs a solid region | Synthetic photos: dark, pale and coloured backgrounds crop correctly with 1.5% padding; paper filling the frame or a tiny subject falls back to a 4% edge trim |
| T7 | Login page | Left panel 906 px tall on a 768 px screen, so the page scrolled | Medium | Responsive sizing; compact banner on tablets and phones | Fits with no scrolling at 1920, 1366, 1024, 768 px |
| T8 | Patients | Row action buttons clipped at 1366 px | Low | Buttons wrap | Rechecked |

### Verified this round
- Roles: signed in as all 9 non-admin roles through the real API. For every role, no API for a page hidden from its sidebar is reachable (0 exceptions). Receptionist checked in the real UI: sidebar shows only allowed groups; typing the address of Pharmacy, Laboratory or Audit Log shows "Your role cannot open this page" with no data.
- Click-through (Super Admin): 81 controls (buttons and tabs) clicked across the 13 pages, 16 dialogs opened and closed; no error banners, no JavaScript errors, no unhandled promise rejections. Destructive actions (archive, delete, cancel invoice, dispense, payment) were deliberately not clicked.
- Performance with 1,200 added patients: patient list, search and filtered search answered in 14-22 ms; the Patients page rendered in about 200 ms (paginated).
- Re-run after all changes: syntax check 117 files 0 failed; backend tests 349/349; frontend build succeeds.


## Document Library (new feature)
- New page **More > Document Library** (`GET /api/documents/library`): every current document the signed-in user may read, across all patients, with search (patient name, patient ID, title, file name), a type filter, View (preview) and Download. Access uses the same per-category and assigned-patient rules as a patient's own Documents tab; removed documents and replaced older versions are not listed.
- Tests: `backend/test/document-library.test.js` (3 tests: list/search/filter, no-access role and anonymous refused, removed and old versions hidden). Backend suite 352/352.
- Browser check (isolated database, 3 uploaded PDFs): list, search by name and part of patient ID, type filter, empty state, PDF preview, no page overflow at 1366 and 390 px.
- Not tested: other roles in the UI; a large library (pagination is 20 per page).


## Free follow-up period and head-only revenue (new)
- **Free follow-up period:** a paid consultation with a doctor starts a window (30 days by default). Visits to the same doctor inside it are suggested at 0 on the invoice ("Free follow-up ... within 30 days of the visit on <date>"); the first visit after the window is charged again and starts a new window. Only visits that really happened (checked in, in consultation, completed) count; cancelled, no-show and scheduled visits do not. The head sets the number of days (1 to 365) in the follow-up screens; other roles see it read-only. Needs one new database migration (`20261214100000_followup_free_days`, adds a column with default 30).
- **Countdown:** each follow-up row (Dashboard follow-up chart and Doctors > Patient follow-ups) shows "Free · N days left", "Free period over - fee applies" or "Fee applies".
- **Revenue only for the head (Super Admin and Hospital Admin):** the server no longer sends revenue totals to anyone else. Hidden: Billing (total revenue, billed, collected, outstanding, collected today), Dashboard "Collected Today", Pharmacy "revenue today", Laboratory "revenue today". Receptionist, Accountant, Pharmacist and Lab Technician still see invoice and sale counts and individual invoices and sales. The head signs in on the Administrator page.
- Tests: `backend/test/followup-free-and-revenue.test.js` (7 tests). Three older tests were updated, none weakened: the migration count (7 to 8) and two tests that now check revenue as the head and assert that a pharmacist gets none. Backend suite 359/359.
- Browser check (isolated database): head sees the countdown and can change the days (list refreshes); receptionist sees no revenue totals and a read-only period.
- Not enforced by the server: a billing user can still type a fee on a free follow-up line by hand. A ₹0-only invoice is refused by the existing rule (an invoice needs one chargeable line), so a free follow-up needs no invoice of its own.
## Still not verified
- Printing was verified by applying the print stylesheet on screen; no physical printer or browser print preview was used, so page breaks on multi-page documents are untested. Only the invoice sheet was rendered; the receipt, prescription, lab report and discharge summary use the same sheet component and the same rules.
- Photo crop: the automatic crop alone proved unreliable on real rooms (wall, window, hand in frame). Replaced with an automatic first guess plus a manual crop frame (`CropFrame` in `DocumentsPanel.jsx`, detection in `utils/autoCrop.js`): drag to move, drag corners or edges to resize, "Auto-detect page" and "Use full photo" buttons. Tested in the real Take photo dialog with a simulated camera on two real photos: all 8 handles, moving, and edge limits work; an uploaded crop came out exactly the frame size (689x503 for a 67% x 87% frame). Mouse dragging with a real pointer and live camera hardware were not tested here.
- Walking every sidebar and page as each non-admin role in the browser was done for Receptionist only (the other roles were checked through the API).
- Memory-leak and long-session checks.



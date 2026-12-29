# FinPilot — authenticated financial operations MVP

FinPilot now uses a real Node.js API and SQLite database. Sign-in, user roles, department access, approval limits, independent review, and financial posting are enforced by the server. The former browser-only demo data is not imported.

For local development, source structure, testing, and troubleshooting, see the [development guide](development/README.md).

For online hosting and protected first-run setup, see the [Render deployment guide](development/RENDER.md) and root [Blueprint](render.yaml).

The current Render configuration is a **free testing preview with temporary SQLite storage**. Accounts, financial records, and audit events can be lost when Render sleeps, restarts, or redeploys the service. Use sample records and export anything you want to retain. Durable hosting requires a separately configured persistent database or paid disk.

## Start locally

Requires Node.js 24 or newer (tested with 24.19). No third-party packages or install step are required.

1. Run `npm start` and open http://localhost:3000. On an empty local workspace, the app displays **Create your workspace** instead of sign-in.
2. Enter the organization name, administrator name/email, and a unique 15–128-character password. Accounting currency is optional and defaults to USD; confirm it before continuing because it is fixed after setup. Create the workspace, then sign in with the new credentials. There is no default administrator password.
3. Sign in and open Settings & access to create another reviewer and departmental users. New users must change their temporary password before accessing records. Deliver temporary passwords through a private channel.
4. Record expenses under Department expenses. Another authorized user reviews and approves or rejects them.

To prefill the non-secret setup details, run `npm run setup -- --organization "Your organization" --name "Administrator name" --email "admin@example.com"`. Currency is optional and defaults to USD; add `--currency NGN` (or another supported two-decimal currency) to choose it before setup. Passwords cannot be supplied as command-line options and are always entered privately at the hidden prompt.

Both in-app setup and the optional `npm run setup` command create Finance, Engineering, Operations, and Sales & Marketing departments with no budgets and **no financial records**. You can add departments, set planning budgets, and change the manager approval limit in the UI. All such changes are audited. Accounting currency is fixed at setup; this version supports currencies with two decimal places (including USD, EUR, GBP and NGN).

In-app setup is a one-time initialization flow, not public registration. Local development requires an uninitialized database, a loopback peer, and an exact local configured host/origin. Hosted setup requires an HTTPS origin and a private `SETUP_TOKEN` with 32–256 characters: enter the key in the app to unlock a short-lived setup session. No administrator defaults are exposed before hosted setup is unlocked. Both flows enforce an expiring cookie-bound CSRF token and rate limits; concurrent submissions cannot create multiple organizations. After initialization, setup and unlock are closed for all users. If no hosted setup key is configured, the server operator must use the CLI. Optional non-secret local prefill details can be stored in `data/setup-profile.json`; never place a password in that file. Hosting may instead use `SETUP_ORGANIZATION`, `SETUP_ADMIN_NAME`, `SETUP_ADMIN_EMAIL`, and `SETUP_CURRENCY` environment variables.

## Access and approval rules

| Role | Read scope | Submit expenses | Submit cash journals | Approve / reject | Manage access |
| --- | --- | --- | --- | --- | --- |
| Administrator | Organization | Any department | Yes | Other users' organization requests | Users, departments, budgets, approval limit |
| Finance manager | Organization | Any department | Yes | Other users' organization requests | Departments and budgets |
| Accountant | Organization | Any department | Yes | No | No |
| Department manager | Own department | Own department | No | Other users' department expenses within limit | No |
| Employee | Own submitted records | Assigned department | No | No | No |
| Read-only auditor | Organization | No | No | No | No |

Self-approval and self-rejection are prohibited for every role. Department managers cannot decide cash journals or expenses above the configured limit; those require a finance manager or administrator. The default department-manager limit is 5,000.00 in the accounting currency. Approval policy changes take effect immediately, including for existing pending requests. Administrators cannot alter their own access through the API. Role changes and deactivation revoke affected sessions. Permissions are re-read from the database on every request, rather than trusted from a browser-supplied role.

Department managers see department aggregates; employees see aggregates of their own records, labeled accordingly. Finance roles and read-only auditors can read the organization audit log. Only administrators can list or manage users.

## Departmental expense records

Each record stores the department, counterparty, category, activity date, amount, unique reference, supporting source reference, description, creator, review status, reviewer, review note, and timestamps. Search and filter by department, status, vendor, or reference; choose a reporting month; export permission-scoped CSV records. Document references are text identifiers, not verified attachments. File upload/extraction is not enabled.

Submitted content is immutable. A reviewer must confirm their review and enter a note. An approved expense posts **debit Expense / credit Accounts payable**, with equal integer-cent amounts. A cash journal posts **debit Cash / credit Revenue** for revenue or **debit Expense / credit Cash** for cash expenses. A unique organization/reference constraint and unique record/journal link prevent duplicate submission and posting. Posting, status changes, and the financial audit event commit in one SQLite transaction; failure rolls all of them back. Rejection produces no journal. The app never initiates a payment.

Reports derive from approved journal lines. Pending and rejected records are excluded. Cash/payables are cumulative through the selected month; income and expense totals use the selected month. Opening cash starts at zero, so reported cash is the recorded ledger balance, not a verified bank balance. Current department budgets are recurring planning values and are not historical budget snapshots. Posted records have no edit/delete API; correcting entries, payable settlement, opening balances, and reversal journals require future workflows. This MVP is not a complete general ledger or a statutory reporting system.

## Authentication and safeguards

- Salted scrypt password hashes (N=131072, r=8, p=1) through Node's established crypto implementation. Password hashing is asynchronous and concurrency-limited.
- Random server-side sessions, hashed session identifiers in the database, HttpOnly/SameSite=Strict cookies; Secure cookies in production.
- 30-minute idle expiry and 8-hour absolute expiry; session rotation at sign-in; all sessions revoked on password changes, account recovery, or access changes.
- Forced first-login password change for administrator-created accounts.
- Exact configured-origin checks and per-session CSRF tokens on authenticated writes; JSON content-type/body limits, login throttling, request timeouts, security headers, and a self-only content security policy.
- Parameterized SQL, organization scoping and composite tenant foreign keys, and server-side role/department checks on reads and writes.
- Append-only application audit events, including API calls, exports, login attempts for known accounts, financial decisions, and permission changes. SQL triggers reject changes/deletions to audit events and submitted financial records. The UI shows the latest 500 events.
- No financial data, authentication token, or user role is persisted in browser localStorage. The old demo storage is not read. No external fonts or external AI service receive data.

These choices follow the [OWASP session-management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and [password-storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) guidance. The SQLite implementation uses [Node's built-in SQLite API](https://nodejs.org/docs/latest-v24.x/api/sqlite.html).

## Configuration and deployment

See [.env.example](.env.example). Set environment variables in your hosting environment; the example file is not automatically loaded.

| Variable | Default | Purpose |
| --- | --- | --- |
| HOST | 127.0.0.1 | Private listener address |
| PORT | 3000 | HTTP listener port |
| PUBLIC_ORIGIN | RENDER_EXTERNAL_URL on Render, otherwise http://localhost:3000 | Exact browser origin; no path or trailing slash |
| DATABASE_PATH | data/finpilot.sqlite | Persistent SQLite database file |
| NODE_ENV | unset | Set production to require HTTPS origin, Secure cookies and HSTS |
| SETUP_TOKEN | unset | Private key enabling one-time hosted setup over HTTPS; never commit it |
| TEMPORARY_STORAGE | false | Set true to show the free-preview data-retention warning throughout the app |

For a non-default local port, set PUBLIC_ORIGIN to the matching origin. For deployment, use NODE_ENV=production, set PUBLIC_ORIGIN to your HTTPS domain, and place Node behind a trusted TLS reverse proxy. Restrict the Node listener to the proxy/private host. Forward the original Origin header. Forwarded client-IP headers are intentionally not trusted; login IP limits apply to the direct peer (potentially the shared proxy), as well as separate account limits. Do not expose the database or backup directories through a web server.

The database starts empty of records. This implementation supplies application controls; production operations still require a security review, managed TLS, restricted service accounts and Windows ACLs/filesystem permissions, encrypted disks/backups, retention rules, monitoring, and tested restore procedures. SQLite itself is not encrypted. SQL triggers do not protect against a privileged database/file administrator. External immutable audit retention, MFA/SSO, electronic document storage/scanning, tax validation, bank integrations and payments are not implemented. Use a single application process for this MVP; password concurrency limits are process-local and larger deployments need shared admission controls and load testing.

## Backup, restore and account recovery

Run `npm run backup` to create a consistent SQLite backup (including committed WAL changes) in a private sibling backups directory. Backups contain sensitive records and credential hashes: protect and encrypt them, restrict access, and move them into your managed backup system.

Restore on an isolated host first. Stop FinPilot and all database connections; preserve the existing database and its WAL/SHM sidecars as one recovery set; restore the chosen backup as DATABASE_PATH into an empty target directory, with no old WAL/SHM files; verify filesystem permissions; restart and validate records and balances before enabling access. Backups include sessions: invalidate restored sessions before making a restored instance available. Never overwrite a live SQLite database or copy just its main file while WAL writes are active.

If a user cannot sign in, a trusted server operator can run `npm run reset-password`. It asks for the account email twice and a new temporary password using hidden input. This local-only command revokes all account sessions, writes an operator-recovery audit event, and requires first-login password rotation. There is no unauthenticated web password-reset endpoint. Disable departed users in Settings & access.

## Validation

- `npm run check`: JavaScript syntax checks.
- `npm test`: real HTTP/API integration tests with an isolated SQLite database. Tests cover unauthenticated access, cookies and password hashes, CSRF/origin enforcement, tenant/department boundaries, role restrictions, self-approval, manager limits, duplicate submissions/decisions, journal balance, transaction rollback, financial totals, password rotation, session revocation/expiry, rate limiting, immutable records, and durable database persistence.
- Browser verified: sign in, departmental expense submission, submitter blocked from self-review, independent finance approval, correct expense/payable/cash totals, reports, and responsive layout.
- `node tests/browser-fixture.js` is an explicitly separate, in-memory QA server at port 3001 with synthetic test accounts. It never opens the real database and refuses production mode. Stop it after testing. Its test credentials are contained only in that fixture; those accounts never exist in the real workspace.

The assistant provides deterministic summaries of permission-scoped records in the required financial response format. No external AI model, live payroll, bank reconciliation, payment execution, or document extraction is connected.

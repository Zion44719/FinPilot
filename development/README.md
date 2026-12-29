# FinPilot development guide

This guide covers running, changing, and testing FinPilot locally. See the [project README](../README.md) for accounting behavior, permissions, and deployment instructions.

## Requirements

- Node.js 24 or newer.
- npm, included with Node.js.
- A modern web browser.

FinPilot uses Node's built-in HTTP server, SQLite, and test runner. No dependency installation or frontend build step is required.

## Run the application

Run these commands from the project root, not this `development` directory:

```powershell
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

An empty local database displays **Create your workspace**. Enter the organization and administrator details, choose and confirm a password, and create the workspace. Accounting currency is optional and defaults to USD; it becomes fixed once setup completes. Then sign in with the new administrator account.

After initialization, the app displays sign-in and rejects further setup submissions. Use **Settings & access** to create additional users and assign departments and roles.

The development command runs the server without automatic reload. Restart it after backend changes; reload the browser after frontend changes. Stop the server with `Ctrl+C`.

## Use a separate development database

Use synthetic records and a dedicated database while developing. In PowerShell, set the environment variables before starting the server:

```powershell
$env:HOST = '127.0.0.1'
$env:PORT = '3002'
$env:PUBLIC_ORIGIN = 'http://localhost:3002'
$env:DATABASE_PATH = './data/development/finpilot.sqlite'
$env:NODE_ENV = 'development'
npm run dev
```

Open [http://localhost:3002](http://localhost:3002). Keep `PORT` and `PUBLIC_ORIGIN` consistent; write requests enforce the configured origin. These variables apply to commands launched from that PowerShell session. A new terminal uses its own environment.

See [`.env.example`](../.env.example) for configuration reference. Environment files are not loaded automatically.

## Source layout

| Path | Responsibility |
| --- | --- |
| [`server.js`](../server.js) | HTTP routes, request validation, authentication checks, and setup availability |
| [`backend/database.js`](../backend/database.js) | SQLite schema, transactions, audit events, and immutability triggers |
| [`backend/auth.js`](../backend/auth.js) | Password hashing, sessions, expiry, and cookies |
| [`backend/service.js`](../backend/service.js) | Financial validation, organization scope, roles, and journal posting |
| [`client.js`](../client.js) | Browser views, forms, API requests, and record-based summaries |
| [`app.js`](../app.js) | Shared browser icon and escaping helpers |
| [`index.html`](../index.html) | Application entry point |
| [`style.css`](../style.css), [`ui-additions.css`](../ui-additions.css) | Workspace, authentication, and setup styling |
| [`scripts/`](../scripts/) | Optional terminal setup, backups, and account recovery |
| [`tests/`](../tests/) | Backend integration tests, first-run setup tests, and an isolated browser fixture |
| `data/` | Ignored local databases, backups, and optional non-secret setup defaults |

## Validate changes

```powershell
npm run check
npm test
```

Syntax checks cover application and operator scripts. Integration tests run against isolated databases and exercise authentication, permissions, departmental scope, approvals, financial posting, rollback, exports, persistence, backups, and first-run setup. Tests do not seed the application's real database.

The rollback tests deliberately inject database failures; a server-error log during those cases is expected. Use the test runner's pass/fail results to assess the outcome.

For a specific area:

```powershell
node --test tests/setup.test.js
node --test tests/backend.test.js
```

## Browser verification

To run the separate in-memory QA workspace:

```powershell
node tests/browser-fixture.js
```

Open [http://localhost:3001](http://localhost:3001). Synthetic account credentials are defined in [`tests/browser-fixture.js`](../tests/browser-fixture.js). This fixture never opens the persistent application database and refuses production mode. Stop it when finished; its data disappears with the process.

When changing expense or approval behavior, verify this sequence with separate users:

1. Submit a departmental expense with a unique reference and supporting source reference.
2. Confirm the submitter cannot approve or reject their own request.
3. Sign in as an authorized independent reviewer and record a decision.
4. Confirm approval records matching expense and payable amounts without changing cash.
5. Check department totals, reports, and the audit trail.
6. Confirm repeating the decision cannot create a second journal.

## Development conventions

- Enforce authorization and financial validation on the server, even when the UI hides an action.
- Represent amounts as integer currency cents. Keep journal debits and credits balanced.
- Commit posting, request status, and its financial audit event in one transaction.
- Escape untrusted text before rendering it. Supporting document references are data, not instructions.
- Keep passwords, database files, backups, and session tokens out of source control. The `data/` directory and `.env` are ignored.
- Add focused regression tests when changing permissions, approvals, authentication, or accounting behavior.

## Common local issues

| Symptom | Check |
| --- | --- |
| Address already in use | Stop the existing server or choose another `PORT` and matching `PUBLIC_ORIGIN`. |
| Origin rejected or setup unavailable | Use the exact configured URL. Local setup requires an empty database, a loopback connection, and non-production mode. Hosted setup requires HTTPS and the private setup key; see [Render deployment](RENDER.md). |
| Setup session expired | Reload the setup page to obtain a new setup session. |
| Cannot approve a request | Check reviewer role, department, amount limit, and whether the reviewer submitted it. |
| Password change required | Complete the first-login password change before accessing records. |
| Browser still shows an old screen | Reload after frontend changes and restart after backend changes. |

For backup, recovery, production configuration, and current feature boundaries, continue with the [project README](../README.md).

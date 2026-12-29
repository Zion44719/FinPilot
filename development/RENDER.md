# FinPilot on Render — free preview

The current deployment uses one **free Node.js web service**, with no paid disk, paid database, or card requirement introduced by this configuration. The repository includes a matching [render.yaml](../render.yaml) example. The live service is created directly through Render; the earlier unapplied paid Blueprint must not be approved.

## Data retention

Free services have temporary filesystems. FinPilot's SQLite database, accounts, expenses, approvals, sessions, and audit log can be lost whenever the service sleeps, restarts, or redeploys. Render currently spins down idle free web services after 15 minutes; the next visit can take about a minute to start up.

This is a testing preview for sample records, not durable financial recordkeeping. A visible notice appears on setup, sign-in, and workspace pages. Export sample records you want to keep. Exports do not restore user accounts or the full database. After a reset, unlock setup and create the organization again.

## Runtime settings

| Setting | Value |
| --- | --- |
| Compute plan | free |
| Runtime | Node.js 24.19.0 |
| Build | npm ci --ignore-scripts && npm run check && npm test |
| Start | npm start |
| Listener | HOST=0.0.0.0 and Render-provided PORT |
| Origin | Render-provided RENDER_EXTERNAL_URL, or an explicit PUBLIC_ORIGIN for a custom domain |
| Environment | NODE_ENV=production, enabling HTTPS requirements and Secure cookies |
| Database | DATABASE_PATH=/tmp/finpilot/finpilot.sqlite |
| Retention notice | TEMPORARY_STORAGE=true |
| Readiness | /api/health, including a database read |
| Setup | SETUP_ORGANIZATION, SETUP_ADMIN_NAME, SETUP_ADMIN_EMAIL and a private SETUP_TOKEN |

Setup keys are generated securely during deployment and set privately as service environment variables. No administrator password or local database is uploaded. Automatic deployment is disabled so future source changes can be reviewed before deployment.

## Set up Zionhilt

1. Open the live FinPilot URL.
2. Open this service's Environment page in Render. Reveal SETUP_TOKEN privately and paste it into **Private setup key** in FinPilot.
3. Verify the prefilled Zionhilt name and administrator email.
4. Choose the optional accounting currency (USD if omitted), then enter and confirm your own administrator password.
5. Create the workspace, sign in, and test departmental expense submission.
6. Add a separate reviewer through Settings & access. Self-approval remains prohibited.

The setup key is not the administrator password. It is not stored in browser localStorage. HTTPS, exact-origin checks, short-lived setup cookies, CSRF protection, rate limits, and role enforcement remain enabled. Setup closes while an organization exists, and can reopen after temporary database loss; the private key is still required.

## Free-service limits

Free instance hours, build minutes, and bandwidth are shared with the workspace's other services. Exceeding included limits without a payment method can suspend services or disable builds until the quota resets. This deployment does not upgrade the workspace, attach a disk, provision a database, or enable paid resources.

Render's free Postgres option is a different database engine and expires after 30 days. The current SQLite app is not configured to use it. A durable external database or persistent-disk upgrade needs separate implementation and review.

## Verification

- Confirm the service is live and its reported compute plan is free.
- Confirm /api/health returns success and anonymous /api/workspace requests return 401.
- Check the temporary-data notice and protected setup screen in the browser.
- Run npm test and npm run check before publishing changes. Tests use isolated databases and run serially to limit memory use.

References: [Free-service limits](https://render.com/docs/free), [service deployment](https://render.com/docs/web-services), and [Blueprint specification](https://render.com/docs/blueprint-spec).

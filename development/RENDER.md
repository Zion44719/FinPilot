# Deploy FinPilot to Render

The root [`render.yaml`](../render.yaml) defines one Node.js web service and a 1 GB persistent disk. The application database is `/var/data/finpilot.sqlite`; its SQLite WAL files and operator-created backups stay under the same mounted directory. Local databases and setup profiles are ignored by Git and must not be uploaded.

## Deployment prerequisites

1. Push the source, package lockfile, and Blueprint to your Git repository.
2. Connect that repository to the intended Render workspace.
3. Review the Blueprint plan and its paid web service and disk before approving creation. The Blueprint uses one `0.5c-512mb` instance; persistent SQLite storage cannot use Render's free plan.
4. Supply `SETUP_ADMIN_EMAIL` during initial Blueprint creation. It is a private runtime setting, not a committed email address or administrator password.

The build runs dependency installation, syntax checks, and the isolated test suite. Tests use explicit test configuration and run serially to limit password-hashing memory use. Database initialization runs at application startup, when the persistent disk is mounted, rather than during a build or pre-deploy command.

## Runtime configuration

| Setting | Source / value |
| --- | --- |
| Node.js | Pinned to the locally tested `24.19.0` |
| Listener | `HOST=0.0.0.0`, Render-provided `PORT` |
| Origin | Render-provided `RENDER_EXTERNAL_URL`; `PUBLIC_ORIGIN` overrides it for a custom domain |
| Environment | `NODE_ENV=production` |
| Database | `DATABASE_PATH=/var/data/finpilot.sqlite` |
| Health check | `/api/health`, including a database read |
| Initial organization | `SETUP_ORGANIZATION=Zionhilt` |
| Administrator display name | `SETUP_ADMIN_NAME=Zionhilt Administrator` |
| Initial email | `SETUP_ADMIN_EMAIL`, entered privately during deployment |
| Setup authorization | Render-generated `SETUP_TOKEN`; never commit or paste it into chat |

Render provides HTTPS at the assigned service URL. Production cookies are Secure, HttpOnly, and SameSite=Strict. The canonical origin is read from configuration; arbitrary request hosts and forwarded origin headers do not determine it.

Automatic application deployments are off in this Blueprint. Automatic Blueprint sync should also remain off unless explicitly enabled after review. Deploy future changes deliberately; a single-instance disk-backed service has a brief interruption during redeployment. Do not scale the app to multiple instances while it uses SQLite on this service's disk.

## Finish Zionhilt setup online

1. Open the live HTTPS service URL. An empty hosted workspace shows **Unlock workspace setup**.
2. In Render, open this service's **Environment** page and privately reveal the generated `SETUP_TOKEN`.
3. Paste it into the app's **Private setup key** field. The key unlocks a short-lived, cookie-bound setup session. It is not stored in browser localStorage and is not the administrator password.
4. Check the organization, administrator name/email, and optional accounting currency. An omitted currency defaults to USD and is fixed after setup.
5. Choose and confirm a unique administrator password, confirm the details, and create the workspace.
6. Sign in and add a separate authorized reviewer in **Settings & access**. Self-approval remains prohibited.

The public setup status never returns administrator defaults or a setup key before authorization. Unlock and initialization enforce the configured host/origin, rate limits, session expiry, and setup CSRF token. Once any organization exists, both setup and unlock are closed even if `SETUP_TOKEN` remains configured. No sample financial records are created. If no key is configured, hosted setup stays disabled and an operator must use the CLI.

## Verify and operate

- Confirm the deploy reaches Render's live state and `/api/health` returns success.
- Check that anonymous requests to `/api/workspace` return 401.
- Confirm that the live page shows protected setup, not unrestricted administrator creation.
- Review sign-in and departmental record access after setup using separate roles.
- Use `npm run backup` in the running service's shell for a consistent SQLite backup, then transfer backups into managed external backup storage. Backups on the same disk alone are not disaster recovery.
- Do not use a raw Render disk snapshot as a database restore procedure. Follow the application-consistent backup and restore instructions in the [project README](../README.md).

This deploy does not migrate local financial records. It creates a new hosted database for completing setup. Before moving existing records, establish a separate, reviewed migration and backup plan.

References: [Blueprint specification](https://render.com/docs/blueprint-spec), [persistent disks](https://render.com/docs/disks), [default environment variables](https://render.com/docs/environment-variables), and [pricing](https://render.com/pricing).

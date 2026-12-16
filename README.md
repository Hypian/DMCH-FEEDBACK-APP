# DMC Patient Feedback

## Neon setup

1. Create a Neon PostgreSQL project and copy its pooled connection string into a local `.env` file based on [`.env.example`](./.env.example). Replace both secret placeholders with independent random values of at least 32 characters. Keep the connection string and secrets server-only; never put them in browser JavaScript.
2. Set `BETTER_AUTH_URL` to the origin that serves this app. Locally, with the default port, use `http://localhost:5173`. Configure the production URL before deployment.
3. Install dependencies with `npm install`.
4. Create/update Better Auth's tables with `npm run auth:migrate`. The username plugin adds the username field.
5. Run [`backend/neon/schema.sql`](./backend/neon/schema.sql) in the Neon SQL editor after the Better Auth migration and before signup. It creates feedback, department, admin-allowlist, account-approval, device-lock, alerting, and audit tables.
6. Run `npm run db:migrate` (or execute [`backend/neon/all-migrations.sql`](./backend/neon/all-migrations.sql) in the Neon SQL editor). This idempotently applies all schema updates — including optional `phone`, stable `username` backfills for legacy accounts, role tables, audit logs, alerting tables, and account deactivation constraints. If upgrading legacy Better Auth accounts, query `select id, name, username from public."user";` and securely share assigned usernames.
7. From the project root, start the local Node server with `npm start` (or `npm run dev` for automatic restarts), and open the printed local URL over HTTP. Do not open the HTML files directly or use Live Server, since those methods do not run the backend API.

## Project layout

- `frontend/` contains the static HTML pages, browser JavaScript, CSS, and image assets; Vercel publishes this directory.
- `backend/` contains the Neon database API, Better Auth setup, sentiment/alerting services, and SQL schema/migrations.
- `server/` contains the Node HTTP server used by Render, local development, and automated tests.
- `vercel.json` and `render.yaml` configure deployment; run npm commands from the project root.

## Deploy with Vercel and Render

Vercel serves the static frontend, Render runs the Node.js API and alert dispatcher, and Neon remains the PostgreSQL database. Vercel proxies `/api/*` and `/webhooks/*` to Render so the browser uses one origin for pages and API requests, including authentication cookies.

### 1. Deploy the backend to Render

1. In Render, create a Blueprint from this repository and use the included [`render.yaml`](./render.yaml).
2. Set `NEON_DATABASE_URL` to the existing pooled Neon connection string. Copy the existing production `BETTER_AUTH_SECRET` and `DMC_DEVICE_HASH_SECRET` into Render to preserve active sessions and the device submission cooldown. Render generates `CRON_SECRET`.
3. Keep `ALERTS_DRY_RUN=true` until you have configured and tested alert delivery. Optional variables for Gemini, InTouch SMS, Resend email, SMTP, and fallback recipients can be added in the Render service's **Environment** settings.
4. The service uses Render's default hostname, `https://dmch-feedback-app.onrender.com`; the primary frontend origin is `https://dmch-feedbackform.vercel.app`, and `https://feedback.dreammedicalcenter.rw` is trusted as the custom-domain alias. If Render assigns a different hostname, update `BETTER_AUTH_URL` and both Vercel rewrite destinations to match.
5. Apply the Better Auth and application database migrations described in [Neon setup](#neon-setup) before accepting signups.

Render's web service runs the alert dispatcher while the process is active. For continuously available API requests and recurring alerts, use an always-on Render instance; free instances may spin down while idle.

### 2. Deploy the frontend to Vercel

1. Import the same GitHub repository into Vercel. Keep the project root at the repository root; [`vercel.json`](./vercel.json) sets `frontend/` as the static output directory and runs the test suite during builds.
2. The existing Vercel domain is `https://dmch-feedbackform.vercel.app`. Configure `feedback.dreammedicalcenter.rw` as a custom domain on the same Vercel project so both URLs serve the frontend.
3. Vercel proxies API and webhook requests to the Render hostname; no frontend API-origin variable is needed. These same-origin rewrites keep browser sessions working.
4. Open the admin sign-in and dashboard flow at `https://feedback.dreammedicalcenter.rw/admin`; successful sign-in continues to the existing admin dashboard.

The API hostname is configured in `render.yaml` and `vercel.json`; the frontend hostnames are configured in Render's `FRONTEND_ORIGIN` / `TRUSTED_ORIGINS` and the Vercel project domain settings. If you use different domains, update both files and the Render environment values together. Keep the current deployment running until the new health endpoint and sign-in flow are verified, then retire the old service.

### 3. Verify

After both deployments are ready, both `https://dmch-feedbackform.vercel.app/api/health` and `https://feedback.dreammedicalcenter.rw/api/health` should return `{"ok":true,"service":"dmch-feedback-app"}`. Also check `/api/departments`, then test signup, sign-in, and session persistence on both frontend URLs. Never commit `.env` or put database credentials in `frontend/`.

## Account approval and first administrator

New signups are recorded as `pending`. Users sign up and log in with full name, username, and password, then wait for a supreme administrator's approval before accessing protected account features. To promote Sandra, retrieve her Better Auth user ID in Neon and promote her once:

```sql
select id, name, username from public."user" where username = 'SANDRA_USERNAME';
begin;
insert into public.feedback_admins (user_id) values ('SANDRA_BETTER_AUTH_USER_ID');
update public.feedback_account_approvals
set status = 'approved', reviewed_at = now(), reviewed_by = 'SANDRA_BETTER_AUTH_USER_ID'
where user_id = 'SANDRA_BETTER_AUTH_USER_ID';
commit;
```

Sandra signs in with her username and the strong password she chooses. The provided passcode was shared in chat and is weak; it is deliberately not embedded or seeded. After confirming Sandra is the intended owner, grant the supreme-admin role using her exact Better Auth user ID:

```sql
insert into public.feedback_supreme_admins (user_id)
values ('SANDRA_BETTER_AUTH_USER_ID');
```

Any approved account can open the dashboard and view its analytics, feedback records, service list, activity log, and exports. These accounts have read-only access and do not see the **User Management** tab. Admins can also open User Management, which lists all registered accounts (including pending accounts), approved accounts, and the authorized admin directory. Supreme admins can approve or decline pending accounts and grant or remove admin and supreme-admin access. The backend restricts account and role changes to supreme admins, and other dashboard changes to admins. The app prevents removing the last admin or last supreme admin. **Feedback Records** updates automatically while the dashboard is open and lets admins delete individual feedback records; the existing clear-all control remains available. **Activity Log** records successful sign-ins, account approvals and role changes, feedback submissions and deletions, service changes, demo-data actions, and report exports. **Export Center** downloads premium XLSX workbooks with the DMC logo, an executive summary, formatted report tables, and color-coded performance indicators. Applying the schema and supreme-admin migration is required before using user-management features; existing installations must also apply the audit-log migration before deploying this version.

Better Auth's underlying user model requires an email-shaped identifier. The app generates it server-side from the username using the reserved `accounts.dmc.invalid` domain; users do not provide or use email addresses, and no verification or recovery email is sent. Existing email values remain in their existing account rows but are not used for login or shown in the UI. Password recovery is not available; users must keep their password safe.

Only Neon is used by the running application. Supabase client files and SQL migrations have been removed from this repository. As requested, the hosted Supabase project and its data have **not** been changed or deleted. Existing Supabase feedback is not copied into Neon automatically.

## Create an additional administrator

Sign up at `signup.html` with full name, username, and password. Usernames are 3–30 letters, numbers, periods, or underscores, and are normalized to lowercase. A new account is not an administrator by default.

Supreme admins can grant dashboard access from **User Management** after signup. Alternatively, look up the Better Auth user ID by username, then add that exact ID to the allowlist and mark the account approved:

```sql
select id, name, username from public."user" where username = 'admin_username';
begin;
insert into public.feedback_admins (user_id) values ('BETTER_AUTH_USER_ID');
update public.feedback_account_approvals
set status = 'approved', reviewed_at = now(), reviewed_by = 'BETTER_AUTH_USER_ID'
where user_id = 'BETTER_AUTH_USER_ID';
commit;
```

All approved users can view the dashboard; admin allowlisting is required for User Management and write operations. Supreme-admin membership is separate from dashboard access, and only an existing supreme admin can approve accounts or change roles in the app. The database connection remains server-side (Render / local Node server); browser requests do not contain Neon credentials.

## Behavior and data notes

- Patients can submit feedback anonymously. If a patient is signed in, the response is associated with their Better Auth user ID; the survey explains this before submission. `/api/my-responses` only queries that user's rows. Admin access uses a separate allowlist.
- A device UUID is stored in browser local storage and is HMAC-hashed server-side for the 24-hour submission limit.
- The app accesses tables through server-side parameterized SQL; do not expose these tables through Neon Data API without adding and testing appropriate RLS policies.
- Supabase is retained remotely by your choice. Export and import any needed old responses separately before retiring that project.

## Manual auth test plan

1. Create an account with full name, username, and password; confirm the themed dialog says to wait for administrator approval. Test invalid fields and a duplicate username.
2. Try signing in before approval; the account should be signed out again and shown a pending-approval dialog.
3. Sign Sandra in, open the default User Management tab, approve the pending test account, then verify that account can sign in.
4. Reject another test account and verify it cannot sign in to protected features.
5. Refresh an approved session to confirm persistence; sign out and verify protected admin routes return to login.
6. Submit one survey twice from the same browser within 24 hours; the second submission should be rejected.

## Automated checks

```sh
npm test
```

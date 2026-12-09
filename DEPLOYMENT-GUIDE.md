# Shas Karlin Pilot - Production Deployment & Operation Guide

This guide describes the configuration, deployment, and background job operations for the Shas Karlin platform.

---

## 1. Architectural Overview & Security Invariants

1. **Single Source of Truth**: Firebase Realtime Database (RTDB) is the authoritative source of truth. All transactional state mutations execute under strict optimistic locking / Compare-And-Swap (CAS) with ETag validation.
2. **Fail-Closed Guarantee**: In deployment (`NODE_ENV=production` or `SHAS_DEPLOY=1`), startup aborts immediately if Firebase configuration or credentials are missing. Staging credentials (`SHAS_PILOT_STAGING_USER`, `SHAS_PILOT_STAGING_PASSWORD`) are strictly required.
3. **Internal Runner Security**: Background tasks (`/api/runner` and `/api/runner/snapshot`) are protected by a dedicated high-entropy secret (`SHAS_RUNNER_SECRET`) verified using constant-time comparison (`crypto.timingSafeEqual`).
4. **Halachic Protection**: Under no circumstances are reports sent or background mutations processed on Shabbat or Yom Tov (Jerusalem time).

---

## 2. Environment Variables Specification

All sensitive credentials must be configured via environment variables or secret vaults. **Never commit secrets to source control.**

| Environment Variable | Required | Description | Example / Default |
| :--- | :---: | :--- | :--- |
| `NODE_ENV` | **Yes** | Operating environment mode | `production` |
| `SHAS_DEPLOY` | **Yes** | Enforces deployment security guards and disables test routes | `1` |
| `SHAS_FIREBASE_SYNC` | **Yes** | Enables active cloud synchronization with Firebase | `1` |
| `SHAS_PILOT_FIREBASE_KEY` | **Yes** | Secret credential / token for Firebase RTDB access | *(Secret in Vault)* |
| `SHAS_PILOT_STAGING_USER` | **Yes** | Username for HTTP Basic Authentication staging gate | *(Configured in Render)* |
| `SHAS_PILOT_STAGING_PASSWORD` | **Yes** | Password for HTTP Basic Authentication staging gate | *(Secret in Vault)* |
| `SHAS_RUNNER_SECRET` | **Yes** | Secret token required to trigger runner and snapshot endpoints | *(Min 16 chars secret)* |
| `SHAS_BREVO_API_KEY` | Optional | API key for Brevo transactional email delivery | *(Secret in Vault)* |
| `SHAS_BREVO_QUOTA_FILE` | Optional | File path for persistent Brevo rate limit & quota tracking | `/tmp/shas-brevo-quota.json` |
| `SHAS_APP_URL` | Optional | Public application base URL for background jobs | `https://shas-karlin.onrender.com` |
| `SHAS_MAIL_SENDER` | Optional | Sender email address for outbound transactional messages | `shas.karlin@gmail.com` |
| `SHAS_ALLOWED_RECIPIENTS`| Optional | Comma-separated email allowlist in restricted pilot mode | `demo@example.invalid` |
| `SHAS_OPEN_ACCESS` | Optional | Set to `1` to permit self-registration and magic-link login | `1` |

---

## 3. Render Deployment Setup

The repository includes a ready-to-use `render.yaml` configuration:

```yaml
services:
  - type: web
    name: shas-karlin-pilot-rev2
    env: node
    plan: free
    region: frankfurt
    buildCommand: npm install
    startCommand: node deploy-server.cjs
```

### Steps to Deploy:
1. Link the repository to your Render workspace.
2. In the Render Dashboard, navigate to **Environment** and add the required secret variables from the table above.
3. Configure the **Health Check Path** to `/healthz`.
4. Trigger manual deploy or enable automatic deployments on commit.

---

## 4. Background Cron Jobs

Background jobs run independently of user web requests to synchronize external spreadsheets and dispatch progress reports.

### A. Google Sheets Synchronization (`jobs/sync-sheets.cjs`)
Synchronizes commitment records, active study progress, tractates, and completions to the master Google Sheet.
- **Run command**: `node jobs/sync-sheets.cjs`
- **Recommended Schedule**: Every 30 minutes (`*/30 * * * *`)
- **Required Env**: `SHAS_APP_URL`, `SHAS_RUNNER_SECRET`, `SHAS_GOOGLE_ACCESS_TOKEN`

### B. Personal Report Dispatcher (`jobs/send-reports.cjs`)
Dispatches weekly progress reminders and summaries according to seasonal Halachic windows:
- **Winter Schedule**: Motzei Shabbat after 21:00 Jerusalem time (`0 21 * * 6` evaluated in `Asia/Jerusalem`)
- **Summer Schedule**: Thursday evenings between 19:00 and 23:00 Jerusalem time (`0 19 * * 4`)
- **Run command**: `node jobs/send-reports.cjs`
- **Required Env**: `SHAS_APP_URL`, `SHAS_RUNNER_SECRET`

---

## 5. Quota Protection & Delivery Safety

1. **Daily Quota Headroom**: The delivery scheduler maintains a strict reserve buffer (default 20 emails). Once the limit minus sent emails reaches the buffer, non-critical sends halt to preserve quota for emergency and transactional magic links.
2. **CAS-Durable Processing**: Outbox items are conditionally marked as `PROCESSING` prior to provider API requests. In the event of a network timeout or crash, delivery state transitions to `UNCERTAIN`, strictly preventing duplicate email dispatches.

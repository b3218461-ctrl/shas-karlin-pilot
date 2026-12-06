# SAVEPOINT STAGE F - SHAS LOCAL v15 (Pilot Ready Review)
Date: 2026-12-09 17:25 Asia/Jerusalem (Wednesday, 29 Kislev 5787)
Status: PASS (All 118 tests passing: 111 baseline from Stages A-E + 7 Stage F dedicated security tests)
Verification: 100% green, 0 failures, 0 skips, zero live spend, zero external leaks.

## What was implemented in Stage F (v15):
1. **Critical Login Security Hardening (Section 2 & Clause 116):**
   - **Zero Secret Link / Token Leakage:** Server HTTP routes and UI never return authentication tokens or secret magic links in responses, UI state, logs, or error payloads.
   - **Email-Only Link Dispatch:** Authentication magic links are dispatched strictly to user's registered email address (or isolated synthetic test mailbox in automated tests).
   - **New Device Policy:** Login from an unrecognized device for accounts without verified email is rejected with explicit code `EMAIL_REQUIRED_FOR_NEW_DEVICE`.
   - **Brute-Force & Rate Limiting:** 5 consecutive failed attempts trigger a 15-minute account lock with code `RATE_LIMITED`.
   - **One-Time Token Enforcement:** Login tokens are single-use, strictly time-limited, and invalidated immediately upon first consumption.
   - **Environment-Driven Admin Passwords:** Supported via `SHAS_DEMO_ADMIN_PASSWORD` and `SHAS_DEMO_SUPER_PASSWORD`.

2. **Server-Side Registration Form Validation (Section 3):**
   - Full validation on `selfRegister` and `registerManaged`:
     - Full Name: trimmed, minimum 2 characters.
     - Phone: standard Israeli format (9-10 digits, validated against prefix patterns).
     - ID Last 4 Digits: exact 4 digits.
     - Email: validated email structure.
     - Duplicate Detection: blocks exact matching participant in same community, allows shared phone/email across different persons.
     - Third-Party Registration Consent: mandatory affirmative consent flag (`hasConsent: true`) when registering for another person; rejects with `CONSENT_REQUIRED` otherwise.

3. **Multi-Community & Multi-Period Role Separation (Section 4):**
   - Strict role hierarchy: `HEAD_ADMIN`, `LOCAL_ADMIN`, `MEMBER`.
   - Community-scoped access control: `LOCAL_ADMIN` in Community A is strictly forbidden from reading, updating, or performing administrative actions (cancellations, managed registrations) in Community B (returns `DENIED`).
   - Community Creation Restriction: Only verified `HEAD_ADMIN` can create new communities; blocked with `HEAD_ADMIN_REQUIRED` for local admins.
   - Administrative Audit Logging: Every administrative action recorded with action type, admin ID, community ID, and timestamp.
   - Live Session Revocation: `revokeAccount` immediately revokes all active sessions for an account across devices.

4. **Dedicated Stage F Test Suite (`stage-f-v15.test.cjs`):**
   - 7 comprehensive independent subtests verifying:
     1. Login response sanitization (no token or mail preview in response/UI).
     2. New device login rejection without email.
     3. Brute-force rate limiting (5 failed attempts lock for 15 minutes).
     4. One-time link consumption and replay rejection.
     5. Strict registration form validation (phone, last4, email, consent).
     6. Multi-community isolation across 2 communities and 2 periods (cross-community admin blocked, community creation restricted).
     7. Admin audit logging and live session revocation.

5. **State & Checkpoint Persistence:**
   - Saved and verified in `final-checkpoint-state.json` with Stage F metadata (`STAGE_F_FINAL`, version `15.0.0-stage-f-final`).
   - Tested and verified via `checkpoint.test.cjs`.

6. **Regression Verification:**
   - 118 / 118 tests passing green across 25 test suites: `node --test *.test.cjs test.cjs`.

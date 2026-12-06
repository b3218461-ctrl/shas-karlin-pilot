# SAVEPOINT STAGE G - SHAS LOCAL v16 (Pilot Ready Review)
Date: 2026-12-05 23:05 Asia/Jerusalem (Motzaei Shabbat, 26 Kislev 5787)
Status: PASS (All 125 tests passing: 111 baseline + 7 Stage F security tests + 3 independent ChatGPT audit tests + 4 v16 HTTP hardening tests)
Verification: 100% green, 0 failures, 0 skips, zero live spend, zero external leaks.

## What was implemented in Stage G (v16):
1. **ChatGPT Audit Finding 1 Resolution (Disallow Public Access to Test Mailbox):**
   - `getTestMailbox` is completely blocked via `dispatch` and HTTP endpoints.
   - Any attempt to invoke `getTestMailbox` through `dispatch` or HTTP throws `DENIED` (`DENIED: Test mailbox is an internal test interface and cannot be accessed via dispatch or HTTP`).
   - The test mailbox is retained solely as an internal, in-process testing interface exported directly from `preview.cjs` (`require('./preview.cjs').getTestMailbox(email)`).
   - Removed test-mailbox lookup button from `preview.html`.

2. **ChatGPT Audit Finding 2 Resolution (Name Trim & Length Validation):**
   - `selfRegister` performs `trim()` on the incoming name prior to length validation.
   - Names with trimmed length < 2 or containing only whitespace are rejected with error code `INVALID_PROFILE: INVALID_NAME required (minimum 2 characters)` (matching both `/INVALID_PROFILE/` and `/INVALID_NAME/`).
   - Unregistered/missing name input is strictly rejected.

3. **ChatGPT Independent Audit Test Suite Integration (`chatgpt-audit-v15.test.cjs`):**
   - Independent test file from ChatGPT audit (comment 1405 on task 239293) integrated without modification:
     - Test 1: Public API must never expose a test mailbox or login secret (PASS).
     - Test 2: Public registration rejects one-character name (PASS).
     - Test 3: Public registration rejects missing required fields (PASS).

4. **Dedicated HTTP Hardening Suite (`http-hardening-v16.test.cjs`):**
   - 4 comprehensive tests verifying:
     - Complete denial of test mailbox via dispatch and HTTP regardless of internal flags.
     - Strict whitespace trimming and rejection of 1-character names.
     - Rejection of attempts to forge `isHttp: false` or `strictValidation: false` from client requests.
     - Verification of internal module export for test harnesses.

5. **State & Checkpoint Persistence:**
   - Saved and verified in `final-checkpoint-state.json` with Stage G metadata (`STAGE_G_FINAL`, version `16.0.0-stage-g-final`).

6. **Regression Verification:**
   - 125 / 125 tests passing green across 27 test suites: `node --test *.test.cjs test.cjs`.

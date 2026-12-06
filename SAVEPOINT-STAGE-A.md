# Checkpoint Save Point - Stage A

- Timestamp: Fri Dec 4 14:16:32 IST 2026
- Baseline backup: /home/user/shas_v14/shas-local.bak (all 31 files verified against original manifest-v14.sha256)
- Stage A manifest: /home/user/shas_v14/shas-local/manifest-v14-stage-a.sha256 (32 files verified)
- Test suite: 78 tests passed, 0 failed (node --test *.test.cjs test.cjs)

## Files Modified:
- auth.cjs
- checkpoint.cjs
- preview.cjs
- preview.html
- preview.test.cjs
- persistence.test.cjs
- integration-mail.test.cjs
- README-local.md

## Files Added:
- security.test.cjs
- manifest-v14-stage-a.sha256
- SAVEPOINT-STAGE-A.md

## Core Changes:
1. demoLink and demoRelink completely removed across all code, UI, and test suites.
2. Identity implemented per items 116, 122, 123, 124:
   - Phone + last 4 digits of ID verification.
   - Rate limiting against guessing (5 failed attempts locks for 15 minutes).
   - One-time 7-day magic link in Hebrew email preview (URL fragment only, no PII/credentials).
   - New device detection and remember-device support.
   - Multiple participants sharing phone/email isolated without cross-contamination.
   - Checkpoint persistence storing SHA-256 token digests only (no plaintext tokens), durable revocations, and remembered devices across restarts.
   - Secondary admin verification with hashed password.
3. Dedicated security test suite (11 tests in security.test.cjs).

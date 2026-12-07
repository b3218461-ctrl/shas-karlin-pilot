# Local synthetic prototype only - Stage A

Node.js 20+; run `node --test *.test.cjs test.cjs` then `node preview.cjs` and open http://127.0.0.1:8765 on the same computer.

## Security and Identity (Stage A Implementation):
- demoLink and demoRelink have been completely removed from preview server, UI, and test suites.
- Authentication implemented per sections 116, 122, 123, 124:
  - Phone and last 4 digits of ID verification with rate limiting (5 failed attempts locks for 15 minutes).
  - One-time magic link tokens valid for 7 days, single-use, delivered via Hebrew email preview (token in URL fragment only, never query parameter, no PII or credentials exposed).
  - Remembered device detection (new device requires email verification link).
  - Shared contact information support (section 122): distinct accounts sharing phone/email remain strictly isolated.
  - Checkpoint persistence: tokens stored as SHA-256 digests only (no plaintext tokens), revocations and remembered devices persist across process restart.
  - Secondary verification for administrators with SHA-256 password hashing.
  - Full dedicated security test suite in security.test.cjs covering token reuse, expiry, session invalidation, rate limiting, cross-role authorization, and persistence.

Mail adapter: mail.cjs builds Hebrew one-time-link email and accepts an injected Brevo transport. Local tests use mocks and `.invalid` recipients. Historical evidence says a controlled live delivery was tested, but this archive cannot independently verify current provider configuration. A pilot operator must configure `BREVO_API_KEY`, `SHAS_MAIL_SENDER` and `SHAS_ALLOWED_RECIPIENTS` and perform a controlled smoke test before pilot activation. No real personal information or credentials are embedded in this archive. Never deploy to production without external review and explicit approval.

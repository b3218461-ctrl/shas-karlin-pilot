# Stage-K: Response & Fixes to Audit 1433

1. **getWithETag Fail-Closed Enforcement**:
   - In both mock and live HTTP transport paths of `firebase-pilot-client.cjs`, any response with non-null data that lacks an ETag or supplies an empty/null string immediately throws `RTDB_ETAG_MISSING`.
   - `null_etag` is exclusively reserved for `data === null`.

2. **Uncertain Commit & Split-Brain Prevention**:
   - Added request abort timeout (default 15s) for GET and PUT.
   - Any transport drop, timeout, or missing ETag on 200 PUT is classified as an uncertain commit (`isUncertain = true`).
   - The preview/server engines do NOT perform memory rollback on uncertain commits, preventing split-brain states where cloud wrote but local discarded.
   - The system freezes into fail-closed state (`reconciliationRequired = true`), returning 503 `RECONCILIATION_REQUIRED`.

3. **Cloud Reconciliation**:
   - System state is unblocked only through explicit reconciliation against the cloud via GET + ETag.

4. **Transport & Recovery Test Suite**:
   - Added `stage-k-uncertain-commit-audit-1433.test.cjs` verifying all failure modes, freeze gates, reconciliation, and 412 CAS conflict recovery.

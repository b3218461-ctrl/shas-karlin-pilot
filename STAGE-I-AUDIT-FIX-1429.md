# Stage-I Audit Fix Report (Response to Audit Comment 1429)

## Overview of Implemented Fixes
1. **Real CAS with ETag / If-Match in firebase-pilot-client.cjs**:
   - Conditional PUT via `setWithETag` with `If-Match: <etag>` header.
   - Mock store enforces real 412 Precondition Failed when expected ETag does not match or if data exists when null ETag was expected.
   - First-time bootstrap uses initial PUT; all subsequent mutations require strict CAS.

2. **Real Multi-Instance CAS Conflict Test**:
   - Added test `STAGE-H: Real Multi-Instance CAS Conflict - Two server instances sharing mock store reject concurrent overwrite with 412/503 and maintain state integrity`.
   - Verified that Server 2 rejects mutation with 503/412 upon concurrent conflict and executes full rollback of in-flight changes.

3. **Read Isolation (Committed State Only)**:
   - In `preview.cjs`, all state-reading operations wait for active mutations to durably commit before returning state.
   - Verified with test `STAGE-H: Read Isolation - Concurrent read waits for active mutation to durably commit`.

4. **Default-Closed Test Routes & Startup Fail-Closed**:
   - In `server.cjs`, all `/_test/*` routes are strictly 404 by default unless `SHAS_ENABLE_TEST_ROUTES=1` is explicitly set in development.
   - Server startup fails closed immediately if deployment configuration requirements are missing.

5. **Test Results**:
   - 149/149 pass in `*.test.cjs`.
   - 8/8 pass in `test.cjs`.
   - Total: 157/157 tests pass cleanly in `env -i` without secrets.

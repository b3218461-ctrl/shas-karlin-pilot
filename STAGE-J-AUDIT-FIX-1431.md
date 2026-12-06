# Stage-J Audit Fix Report (Response to Audit Comment 1431)

## Executive Summary
All Stage-I audit items specified in comment 1431 have been resolved, implemented, and verified with 100% test passage (161/161) in a clean (env -i) environment.

## Implemented Fixes

### 1. Wire-Level CAS & First-Write ETag Preservation
- **Preserve ETag on Empty Cloud (server.cjs)**: On an empty RTDB node, initFirebaseSync preserves the received ETag or 'null_etag' instead of returning initialETag: null.
- **Enforced If-Match on All Writes (firebase-pilot-client.cjs)**: setWithETag enforces If-Match: matchTag on the wire across all conditional writes, including the first write on an empty node (If-Match: null_etag). It never allows an unconditional PUT.
- **Fail-Closed on Missing ETag (server.cjs & firebase-pilot-client.cjs)**: Throws FIREBASE_ETAG_MISSING / RTDB_ETAG_MISSING if lastKnownETag is missing before a write or if the cloud response omits the ETag header after a write.

### 2. Simulated HTTP Transport Test Suite (http-transport-cas-audit-1431.test.cjs)
A dedicated HTTP transport suite runs a loopback HTTP Mock RTDB server that inspects actual wire headers:
- **Test 1 (Two parallel instances on empty cloud)**: Instance 1 sends If-Match: null_etag, persists User One. Instance 2 attempts concurrent registration with stale null_etag, receives HTTP 412, and returns 503 FIREBASE_CONFLICT_DETECTED. Cloud state preserves only User One.
- **Test 2 (Missing ETag in PUT response)**: Mock RTDB omits the ETag response header; client fails closed with 503 FIREBASE_ETAG_MISSING.
- **Test 3 (Precondition Failed / Out-of-band conflict)**: Cloud ETag changed externally; client receives 412, rolls back memory, and returns 503 FIREBASE_CONFLICT_DETECTED.
- **Test 4 (Deployment Launcher enforcement)**: Launcher fails closed before listening when variables are missing, and strictly blocks test endpoints (404).

### 3. Mandatory Deployment Launcher (deploy-server.cjs)
- Added deploy-server.cjs exposing launchDeployServer().
- Validates required production variables (SHAS_FIREBASE_SYNC=1, SHAS_PILOT_FIREBASE_KEY, SHAS_PILOT_STAGING_USER, SHAS_PILOT_STAGING_PASSWORD) before opening any network socket.
- Enforces isDeploy: true and enableTestRoutes: false.

### 4. Verification in Clean Environment
- node --test *.test.cjs test.cjs under env -i: 161/161 pass (100%), 0 fail, 0 skipped.
- Removed temporary file artifact undefined by hardening concurrency-conflict-stage-h.test.cjs and server.cjs.

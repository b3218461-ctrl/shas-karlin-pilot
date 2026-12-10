const { processOutboxWorker, schedulePersonalReports } = require('./reports.cjs');
const { SheetsLiveSyncAdapter } = require('./sheets-sync.cjs');
/**
 * Shas Karlin Pilot - HTTP Server with Firebase RTDB Sync Bridge & Strict Serialization
 * Target: https://shas-15ad1-default-rtdb.europe-west1.firebasedatabase.app
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { FirebasePilotClient } = require('./firebase-pilot-client.cjs');

function getCheckpointFile() { return (process.env.SHAS_DEMO_CHECKPOINT && process.env.SHAS_DEMO_CHECKPOINT !== 'undefined') ? process.env.SHAS_DEMO_CHECKPOINT : path.join(os.tmpdir(), 'shas-firebase-state.json'); }

async function initFirebaseSync(customClient) {
  let client = customClient;
  if (!client) {
    if (!process.env.SHAS_PILOT_FIREBASE_KEY) return null;
    client = new FirebasePilotClient();
  }
  
  // Try to load existing state from Firebase RTDB with ETag
  // Fail-closed: if Firebase fails to respond or throws, do NOT continue locally!
  try {
    const { data: remoteState, etag } = await client.getWithETag('pilot_state');
    if (remoteState && remoteState.checkpoint) {
      fs.writeFileSync(getCheckpointFile(), JSON.stringify(remoteState.checkpoint), { mode: 0o600 });
      process.env.SHAS_DEMO_CHECKPOINT = getCheckpointFile();
      console.log('[FirebaseSync] Loaded existing state from Firebase RTDB (v' + (remoteState.version || 1) + ', ETag: ' + etag + ').');
      return { client, initialVersion: remoteState.version || 1, initialETag: etag };
    } else {
      // Cloud is empty: actively remove stale local checkpoint to prevent loading old state
      if (fs.existsSync(getCheckpointFile())) {
        try { fs.unlinkSync(getCheckpointFile()); } catch {}
      }
      process.env.SHAS_DEMO_CHECKPOINT = getCheckpointFile();
      console.log('[FirebaseSync] Cloud is empty. Wiped stale local checkpoint.');
      // Audit Fix 1431: Do NOT return initialETag: null when an ETag is provided! Preserve ETag or 'null_etag'
      const preservedETag = etag || 'null_etag';
      return { client, initialVersion: 0, initialETag: preservedETag };
    }
  } catch (err) {
    console.error('[FirebaseSync] FATAL: Failed to pull state from Firebase RTDB:', err.message);
    throw new Error('FIREBASE_INIT_FAILED: ' + err.message);
  }
}

async function createServerWithSync(options = {}) {
  const openAccess = options.openAccess !== undefined ? options.openAccess : (process.env.SHAS_OPEN_ACCESS === '1');
  const isDeploy = process.env.NODE_ENV === 'production' || 
                   process.env.SHAS_DEPLOY === '1' || 
                   process.env.SHAS_PILOT_MODE === 'production' ||
                   options.isDeploy === true;

  const stagingUser = options.stagingUser !== undefined ? options.stagingUser : (process.env.STAGING_AUTH_USER || process.env.SHAS_PILOT_STAGING_USER);
  const stagingPass = options.stagingPass !== undefined ? options.stagingPass : (process.env.STAGING_AUTH_PASS || process.env.SHAS_PILOT_STAGING_PASSWORD);

  // Startup Fail-Closed: in deployment mode, sync, key AND staging credentials are strictly required at startup!
  const hasFirebase = Boolean(options.fbClient || (process.env.SHAS_FIREBASE_SYNC === '1' && process.env.SHAS_PILOT_FIREBASE_KEY));
  if (isDeploy || process.env.NODE_ENV === 'production') {
    if (!hasFirebase) {
      if (!options.isTest) {
        throw new Error('DEPLOYMENT_SYNC_REQUIRED: In deployment mode, SHAS_FIREBASE_SYNC=1 and SHAS_PILOT_FIREBASE_KEY are strictly required at server startup.');
      }
    }
    if (!openAccess && (!stagingUser || !stagingPass)) {
      throw new Error('DEPLOYMENT_STAGING_AUTH_REQUIRED: In deployment mode, staging credentials (SHAS_PILOT_STAGING_USER and SHAS_PILOT_STAGING_PASSWORD) are strictly required at server startup.');
    }
  }

  let fbClient = options.fbClient || null;
  let currentVersion = 0;
  let lastKnownETag = null;
  const instanceId = crypto.randomUUID();

  if (fbClient || (process.env.SHAS_FIREBASE_SYNC === '1' && process.env.SHAS_PILOT_FIREBASE_KEY)) {
    const initRes = await initFirebaseSync(fbClient);
    if (initRes) {
      fbClient = initRes.client;
      currentVersion = initRes.initialVersion;
      lastKnownETag = initRes.initialETag;
    }
  }

  // Mutex for serializing cloud mutation sync
  let syncQueue = Promise.resolve();
  function serializeSync(fn) {
    const next = syncQueue.then(fn, fn);
    syncQueue = next.catch(() => {});
    return next;
  }

  // State reconciliation to resync local state with cloud and unfreeze system
  async function reconcile() {
    return serializeSync(async () => {
      console.log('[FirebaseSync] Performing state reconciliation with cloud...');
      if (!fbClient) {
        preview.setReconciliationRequired(false);
        return { ok: true, version: 0, etag: null };
      }
      const { data: remoteState, etag } = await fbClient.getWithETag('pilot_state');
      if (remoteState && remoteState.checkpoint) {
        preview.restoreStateFromCheckpoint(remoteState.checkpoint);
        const chkFile = getCheckpointFile();
        fs.writeFileSync(chkFile, JSON.stringify(remoteState.checkpoint), { mode: 0o600 });
        currentVersion = remoteState.version || 1;
        lastKnownETag = etag;
        preview.setReconciliationRequired(false);
        console.log('[FirebaseSync] Successfully reconciled with cloud state v' + currentVersion + ' ETag ' + lastKnownETag);
        return { ok: true, version: currentVersion, etag: lastKnownETag, state: remoteState };
      } else {
        preview.resetStateToEmpty();
        const chkFile = getCheckpointFile();
        if (fs.existsSync(chkFile)) {
          try { fs.unlinkSync(chkFile); } catch {}
        }
        currentVersion = 0;
        lastKnownETag = etag || 'null_etag';
        preview.setReconciliationRequired(false);
        console.log('[FirebaseSync] Reconciled against empty cloud. ETag: ' + lastKnownETag);
        return { ok: true, version: 0, etag: lastKnownETag };
      }
    });
  }

  // Durable synchronous mutation hook with CAS / Conditional PUT
  async function onMutationSync(action, chkFile) {
    if (!fbClient) return;
    return serializeSync(async () => {
      const fileToRead = chkFile || getCheckpointFile();
      if (!fs.existsSync(fileToRead)) {
        throw new Error('CHECKPOINT_MISSING');
      }

      // Fail-closed: cannot perform conditional mutation without a valid known ETag!
      if (!lastKnownETag) {
        throw new Error('FIREBASE_ETAG_MISSING: Cannot mutate state without a valid known ETag');
      }

      const raw = fs.readFileSync(fileToRead, 'utf8');
      const parsed = JSON.parse(raw);
      const nextVersion = currentVersion + 1;

      const payload = {
        version: nextVersion,
        updatedAt: new Date().toISOString(),
        instanceId,
        lastAction: action,
        checkpoint: parsed
      };

      try {
        // Atomic CAS conditional PUT: only succeeds if remote ETag matches lastKnownETag!
        const setRes = await fbClient.setWithETag('pilot_state', payload, lastKnownETag);
        if (!setRes || !setRes.etag) {
          const err = new Error('FIREBASE_ETAG_MISSING: Firebase PUT response missing ETag header');
          err.isUncertain = true;
          err.code = 'UNCERTAIN_COMMIT';
          throw err;
        }
        currentVersion = nextVersion;
        lastKnownETag = setRes.etag;
        console.log('[FirebaseSync] Durably persisted state v' + nextVersion + ' with ETag ' + lastKnownETag + ' for action: ' + action);
      } catch (err) {
        if (err.status === 412 || String(err.message).includes('412') || err.isConflict) {
          const conflictErr = new Error('FIREBASE_CONFLICT_DETECTED: Remote state was modified concurrently (CAS 412 ETag mismatch)');
          conflictErr.isConflict = true;
          conflictErr.status = 412;
          conflictErr.isUncertain = false;
          throw conflictErr;
        }
        if (err.isUncertain || err.code === 'UNCERTAIN_COMMIT' || String(err.message).includes('RTDB_ETAG_MISSING') || String(err.message).includes('FIREBASE_ETAG_MISSING') || String(err.message).includes('RTDB_NETWORK_ERROR') || String(err.message).includes('RTDB_RESPONSE_CORRUPT') || String(err.message).includes('socket hang up') || String(err.message).includes('fetch failed')) {
          err.isUncertain = true;
          err.code = 'UNCERTAIN_COMMIT';
        }
        throw err;
      }
    });
  }

  // Load preview after setting SHAS_DEMO_CHECKPOINT
  const preview = require('./preview.cjs');
  preview.setReconciliationRequired(false);
  if (fbClient && typeof preview.setFbClient === 'function') {
    preview.setFbClient(fbClient);
  }
  if (options.mailTransport && typeof preview.setMailTransport === 'function') {
    preview.setMailTransport(options.transport);
  }
  const baseServer = preview.createServer({
    stagingUser,
    stagingPass,
    openAccess,
    onMutationSync: fbClient ? onMutationSync : null,
    reconcile: fbClient ? reconcile : null
  });
  baseServer.reconcile = reconcile;
  if (fbClient && (isDeploy || options.isDeploy)) {
    await reconcile();
  }
  baseServer.processOutboxWorker = processOutboxWorker;
  baseServer.schedulePersonalReports = schedulePersonalReports;
  baseServer.SheetsLiveSyncAdapter = SheetsLiveSyncAdapter;

  // Active SheetsLiveSyncAdapter lifecycle integration
  const sheetsClient = options.sheetsClient || null;
  const spreadsheetId = options.spreadsheetId || process.env.SHAS_SHEETS_SPREADSHEET_ID || 'shas-pilot-sheets-live';
  let sheetsAdapter = null;
  if (sheetsClient) {
    sheetsAdapter = new SheetsLiveSyncAdapter({
      sheets: sheetsClient,
      spreadsheetId
    });
    preview.setSheetsAdapter(sheetsAdapter);
    sheetsAdapter.startPeriodicSync(options.sheetsSyncIntervalMs || 60000);
    baseServer.sheetsAdapter = sheetsAdapter;
  }

  // Active Report Scheduler Runner
  baseServer.runReportScheduler = async function(now = new Date(), optionsOverride = {}) {
    const { isReportSchedulingTime, processOutboxWorker, isShabbatOrHoliday, getWeekNumber } = require('./reports.cjs');
    if (isShabbatOrHoliday(now)) {
      return { executed: false, reason: 'SHABBAT_OR_HOLIDAY_BLOCKED' };
    }
    const month = now.getMonth();
    const autoSeason = (month >= 3 && month <= 8) ? 'summer' : 'winter';
    const season = optionsOverride.season || autoSeason;
    if (!isReportSchedulingTime(now, season)) {
      return { executed: false, reason: 'NOT_REPORT_DISPATCH_WINDOW' };
    }
    const communityId = optionsOverride.communityId || options.communityId || 'green-park';
    const periodId = optionsOverride.periodId || options.periodId || 'green-park';
    const client = preview.newClient();
    client.communityId = communityId;
    const auth = preview.getAuth();
    auth.provision('system-runner', communityId, 'LOCAL_ADMIN');
    const link = auth.issueLink('system-runner', communityId);
    const sess = auth.consumeLink(link);
    client.owner = 'system-runner';
    client.session = sess;
    const weekNumber = optionsOverride.weekNumber || getWeekNumber(now);
    const scheduleRes = preview.dispatch('adminSchedulePersonalReports', { periodId, weekNumber, now }, client);
    let syncedInWorker = false;
    const workerRes = await processOutboxWorker({
      outbox: preview.getOutbox(),
      transport: optionsOverride.transport || options.transport || null,
      mockBrevo: optionsOverride.mockBrevo || options.mockBrevo || null,
      limit: optionsOverride.limit || 50,
      onMessageProcessing: async (msg) => {
        syncedInWorker = true;
        const activeCp = getCheckpointFile();
        const checkpointModule = require('./checkpoint.cjs');
        checkpointModule.save(preview.getEngine(), activeCp, preview.getAuth(), {
          outbox: preview.getOutbox(),
          auditLog: preview.getAuditLog ? preview.getAuditLog() : [],
          tickets: preview.getTickets ? preview.getTickets() : []
        });
        if (fbClient && onMutationSync) { await onMutationSync('adminReportProcessing', activeCp); }
        if (typeof optionsOverride.onMessageProcessing === 'function') {
          await optionsOverride.onMessageProcessing(msg);
        } else if (typeof options.onMessageProcessing === 'function') {
          await options.onMessageProcessing(msg);
        }
      },
      onMessageDelivered: async (msg) => {
        syncedInWorker = true;
        const activeCp = getCheckpointFile();
        const checkpointModule = require('./checkpoint.cjs');
        checkpointModule.save(preview.getEngine(), activeCp, preview.getAuth(), {
          outbox: preview.getOutbox(),
          auditLog: preview.getAuditLog ? preview.getAuditLog() : [],
          tickets: preview.getTickets ? preview.getTickets() : []
        });
        if (fbClient && onMutationSync) {
          await onMutationSync('adminReportDispatch', activeCp);
        }
      }
    });

    const activeCp = getCheckpointFile();
    const checkpointModule = require('./checkpoint.cjs');
    checkpointModule.save(preview.getEngine(), activeCp, preview.getAuth(), {
      outbox: preview.getOutbox(),
      auditLog: preview.getAuditLog ? preview.getAuditLog() : [],
      tickets: preview.getTickets ? preview.getTickets() : []
    });
    if (!syncedInWorker && fbClient && onMutationSync) {
      await onMutationSync('adminReportDispatch', activeCp);
    }
    const pendingRemaining = preview.getOutbox().getPendingMessages().length;
    return { executed: true, scheduleRes, workerRes, weekNumber, pendingRemaining, currentVersion };
  };

  const oldClose = baseServer.close.bind(baseServer);
  baseServer.close = function(cb) {
    if (sheetsAdapter) sheetsAdapter.stopPeriodicSync();
    return oldClose(cb);
  };

  // Strict Basic Auth validator helper
  function verifyAuth(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (openAccess) return true;
    if (!stagingUser || !stagingPass) {
      res.statusCode = 401;
      res.setHeader('WWW-Authenticate', 'Basic realm="Pilot Staging Area"');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: false, error: 'UNAUTHORIZED_CONFIG', message: 'Staging credentials not configured' }));
      return false;
    }
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Basic ')) {
      res.statusCode = 401;
      res.setHeader('WWW-Authenticate', 'Basic realm="Pilot Staging Area"');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: false, error: 'UNAUTHORIZED' }));
      return false;
    }
    try {
      const creds = Buffer.from(authHeader.slice(6), 'base64').toString('utf8');
      const colonIdx = creds.indexOf(':');
      const user = colonIdx !== -1 ? creds.slice(0, colonIdx) : '';
      const pass = colonIdx !== -1 ? creds.slice(colonIdx + 1) : '';

      const userBuf = Buffer.from(user, 'utf8');
      const passBuf = Buffer.from(pass, 'utf8');
      const expUserBuf = Buffer.from(stagingUser, 'utf8');
      const expPassBuf = Buffer.from(stagingPass, 'utf8');

      const userMatch = userBuf.length === expUserBuf.length && crypto.timingSafeEqual(userBuf, expUserBuf);
      const passMatch = passBuf.length === expPassBuf.length && crypto.timingSafeEqual(passBuf, expPassBuf);

      if (!userMatch || !passMatch) {
        res.statusCode = 401;
        res.setHeader('WWW-Authenticate', 'Basic realm="Pilot Staging Area"');
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: false, error: 'UNAUTHORIZED' }));
        return false;
      }
      return true;
    } catch {
      res.statusCode = 401;
      res.setHeader('WWW-Authenticate', 'Basic realm="Pilot Staging Area"');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: false, error: 'UNAUTHORIZED' }));
      return false;
    }
  }

  // Wrap base server: absolute first middleware is Basic Auth on EVERY path
  const server = http.createServer(async (req, res) => {
    // 0. Health check endpoint (always accessible)
    const reqPath = (req.url || '/').split('?')[0];
    if (reqPath === '/healthz' || reqPath === '/health') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ ok: true, status: 'healthy', version: currentVersion || 1, timestamp: new Date().toISOString() }));
    }

    // 1. ABSOLUTE FIRST GATE: verify auth on ALL requests
    if (!verifyAuth(req, res)) {
      return;
    }

    // Protected runner endpoint (Isolated security gate for Contreal Cron Job / automated runner)
    if (reqPath === '/api/runner' || reqPath === '/api/runner/snapshot') {
      const runnerSecret = options.runnerSecret || process.env.SHAS_RUNNER_SECRET;
      if (!runnerSecret || typeof runnerSecret !== 'string' || runnerSecret.length < 8) {
        res.statusCode = 403;
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ ok: false, error: 'RUNNER_SECRET_NOT_CONFIGURED', message: 'Runner endpoint is strictly fail-closed' }));
      }

      const authHeader = req.headers.authorization || '';
      const customHeader = req.headers['x-runner-secret'] || '';
      let providedToken = customHeader;
      if (!providedToken && authHeader.startsWith('Bearer ')) {
        providedToken = authHeader.slice(7).trim();
      }

      const expectedBuf = Buffer.from(runnerSecret, 'utf8');
      const providedBuf = Buffer.from(providedToken, 'utf8');

      const matches = expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf);
      if (!matches) {
        res.statusCode = 401;
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ ok: false, error: 'UNAUTHORIZED_RUNNER', message: 'Invalid or missing runner secret' }));
      }

      if (req.method === 'GET' && reqPath === '/api/runner/snapshot') {
        try {
          const engine = preview.getEngine();
          const auth = preview.getAuth();
          const catalogList = require('./catalog.cjs');
          const items = preview.getItems ? preview.getItems() : Object.fromEntries(catalogList);
          const { TRACTATE_SEDER } = require('./sheets-sync.cjs');
          const snap = engine.snapshot();
          const rows = [];
          const obligations = snap.obligations || [];
          const urlObj = new URL(req.url, 'http://127.0.0.1');
          const reqPeriodId = urlObj.searchParams.get('periodId') || req.headers['x-period-id'] || 'green-park';
          for (const [k, obl] of obligations) {
            if (!obl || typeof obl !== 'object') {
              throw new Error('MALFORMED_OBLIGATION_RECORD');
            }
            const cId = obl.communityId;
            if (cId !== 'green-park') continue;
            const pId = obl.periodId;
            if (reqPeriodId && pId !== reqPeriodId) continue;
            const itemId = obl.itemId;
            const cycle = obl.cycleNumber;
            const actorId = obl.actorId;
            const participant = (auth && typeof auth.getMember === 'function') ? (auth.getMember(actorId, cId) || {}) : {};
            const name = participant.name || actorId;
            const phone = participant.phone || '';
            const email = participant.email || '';
            const prog = obl.progress || [];
            const totalUnits = items[itemId] || 60;
            const seder = (TRACTATE_SEDER && TRACTATE_SEDER[itemId]) || obl.seder || '';
            rows.push({
              communityId: cId,
              periodId: pId,
              itemId,
              cycle,
              actorId,
              name,
              phone,
              email,
              seder,
              totalUnits,
              progressCount: prog.length,
              status: obl.status || (prog.length >= totalUnits ? 'COMPLETED' : 'COMMITTED'),
              completed: obl.status === 'COMPLETED' || prog.length >= totalUnits
            });
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          return res.end(JSON.stringify({
            ok: true,
            rows,
            count: rows.length,
            version: currentVersion,
            snapshot: rows,
            scope: {
              communityId: 'green-park',
              periodId: reqPeriodId,
              verified: true
            }
          }));
        } catch (snapErr) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          return res.end(JSON.stringify({
            ok: false,
            error: 'SNAPSHOT_FAIL_CLOSED',
            message: snapErr.message
          }));
        }
      }

      if (req.method === 'POST' && reqPath === '/api/runner') {
        try {
          let body = {};
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          if (chunks.length > 0) {
            try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
          }
          // In production, ignore arbitrary caller overrides for time/period/community
          const isTestRun = (process.env.NODE_ENV === 'test' || options.isTest);
          const now = (isTestRun && body.now) ? new Date(body.now) : new Date();
          const communityId = (isTestRun && body.communityId) ? body.communityId : 'green-park';
          const periodId = (isTestRun && body.periodId) ? body.periodId : 'green-park';
          const weekNumber = (isTestRun && body.weekNumber) ? body.weekNumber : undefined;

          const schedRes = await baseServer.runReportScheduler(now, {
            communityId,
            periodId,
            weekNumber,
            limit: body.limit || 50
          });
          let flushRes = null;
          let reconcileRes = null;
          if (sheetsAdapter) {
            if (body.reconcile) {
              reconcileRes = await sheetsAdapter.reconcile({
                engine: preview.getEngine(),
                auth: preview.getAuth(),
                items: preview.getItems ? preview.getItems() : {}
              });
            }
            flushRes = await sheetsAdapter.flush();
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          return res.end(JSON.stringify({ ok: true, schedRes, flushRes, reconcileRes }));
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          return res.end(JSON.stringify({ ok: false, error: err.message }));
        }
      }
    }

    // 2. Test routes: BLOCKED (404) by default in ALL modes.
    // Opened ONLY if SHAS_ENABLE_TEST_ROUTES === '1' or options.enableTestRoutes === true, AND NOT in deployment mode!
    const enableTestRoutes = (process.env.SHAS_ENABLE_TEST_ROUTES === '1' || options.enableTestRoutes === true) && !isDeploy;
    if (req.url.startsWith('/_test/')) {
      if (!enableTestRoutes) {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ ok: false, error: 'NOT_FOUND' }));
      }
      if (req.url.startsWith('/_test/token')) {
        const email = req.headers['x-test-email'];
        const mail = preview.getTestMailbox(email);
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ ok: true, token: mail ? mail.token : null }));
      }
      if (req.url.startsWith('/_test/wait-sync')) {
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ ok: true, synced: true, version: currentVersion }));
      }
    }

    // 3. Delegate to base server
    baseServer.emit('request', req, res);
  });

  server.reconcile = reconcile;
  server.sheetsAdapter = sheetsAdapter;
  server.runReportScheduler = baseServer.runReportScheduler;
  return { server, fbClient, waitForSync: () => Promise.resolve(), getCurrentVersion: () => currentVersion, getLastKnownETag: () => lastKnownETag, reconcile };
}

if (require.main === module) {
  const port = parseInt(process.env.PORT || '8765', 10);
  createServerWithSync().then(({ server }) => {
    server.listen(port, '127.0.0.1', () => {
      console.log('Shas Pilot Server running on http://127.0.0.1:' + port);
    });
  }).catch(err => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = { createServerWithSync, initFirebaseSync };

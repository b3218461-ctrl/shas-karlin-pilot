/**
 * Shas Karlin Pilot - Mandatory Deployment Launcher
 * Enforces strict fail-closed deployment guarantees before starting HTTP listener.
 */

const { createServerWithSync } = require("./server.cjs");
const { MockSheets, MockBrevo } = require("./adapters.cjs");

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

function getJerusalemDate() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
}

function readDurableQuota(quotaFilePath, defaultLimit, fbClient = null) {
  const today = getJerusalemDate();
  let localData = { date: today, sentToday: 0, limit: defaultLimit, lastUpdated: new Date().toISOString() };
  try {
    if (quotaFilePath && fs.existsSync(quotaFilePath)) {
      const raw = fs.readFileSync(quotaFilePath, "utf8");
      const data = JSON.parse(raw);
      if (data && data.date === today && typeof data.sentToday === "number") {
        localData = data;
      }
    }
  } catch {}

  if (fbClient) {
    try {
      if (fbClient._mockStore) {
        const remote = fbClient._mockStore.get("quota/brevo");
        if (remote && remote.data && remote.data.date === today && typeof remote.data.sentToday === "number") {
          localData.sentToday = Math.max(localData.sentToday, remote.data.sentToday);
          localData.lastUpdated = remote.data.lastUpdated || localData.lastUpdated;
        }
      }
    } catch {}
  }
  return localData;
}

async function readDurableQuotaAsync(quotaFilePath, defaultLimit, fbClient = null) {
  const localData = readDurableQuota(quotaFilePath, defaultLimit, fbClient);
  if (fbClient && typeof fbClient.getWithETag === "function") {
    try {
      const res = await fbClient.getWithETag("quota/brevo");
      if (res && res.data && res.data.date === localData.date && typeof res.data.sentToday === "number") {
        localData.sentToday = Math.max(localData.sentToday, res.data.sentToday);
        localData.lastUpdated = res.data.lastUpdated || localData.lastUpdated;
        if (quotaFilePath) {
          try { fs.writeFileSync(quotaFilePath, JSON.stringify(localData, null, 2), "utf8"); } catch {}
        }
      }
    } catch (err) {
      // Fallback cleanly to local data
    }
  }
  return localData;
}

async function reserveBrevoQuotaCAS({
  fbClient = null,
  quotaFilePath = null,
  limit = 300,
  isLoginLink = false,
  quotaHeadroom = 20,
  maxRetries = 10
} = {}) {
  const today = getJerusalemDate();
  const isDeploy = process.env.NODE_ENV === "production" || 
                   process.env.SHAS_DEPLOY === "1" || 
                   process.env.SHAS_PILOT_MODE === "production";

  if (fbClient && typeof fbClient.getWithETag === "function") {
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      let remoteEntry;
      try {
        remoteEntry = await fbClient.getWithETag("quota/brevo");
      } catch (getErr) {
        throw new Error("QUOTA_UNKNOWN_FAIL_CLOSED: Failed to read Firebase Brevo quota: " + getErr.message);
      }

      let current = remoteEntry ? remoteEntry.data : null;
      let etag = remoteEntry ? remoteEntry.etag : "null_etag";
      if (!current || typeof current !== "object" || current.date !== today) {
        current = { date: today, limit, sentToday: 0 };
      }

      const effLimit = typeof current.limit === "number" ? current.limit : limit;
      const sent = typeof current.sentToday === "number" ? current.sentToday : 0;
      const remaining = Math.max(0, effLimit - sent);

      if (isLoginLink) {
        if (remaining <= 0) {
          throw new Error("QUOTA_EXHAUSTED: Brevo daily quota exhausted for login links (remaining: " + remaining + ")");
        }
      } else {
        if (remaining <= quotaHeadroom) {
          throw new Error("QUOTA_HEADROOM_PROTECTION: Reserve limit of " + quotaHeadroom + " reached (remaining: " + remaining + ")");
        }
      }

      const nextData = {
        date: today,
        limit: effLimit,
        sentToday: sent + 1,
        lastUpdated: new Date().toISOString()
      };

      try {
        await fbClient.setWithETag("quota/brevo", nextData, etag);
        if (quotaFilePath) {
          try {
            const tmp = quotaFilePath + ".tmp." + process.pid + "." + Date.now();
            fs.writeFileSync(tmp, JSON.stringify(nextData, null, 2), "utf8");
            fs.renameSync(tmp, quotaFilePath);
          } catch {}
        }
        return { success: true, sentToday: nextData.sentToday, remaining: Math.max(0, effLimit - nextData.sentToday), limit: effLimit };
      } catch (setErr) {
        if (setErr.isConflict || setErr.status === 412 || String(setErr.message).includes("412")) {
          continue;
        }
        throw setErr;
      }
    }
    throw new Error("QUOTA_CAS_CONFLICT_MAX_RETRIES: Failed to atomically reserve Brevo quota after " + maxRetries + " attempts");
  }

  if (isDeploy && !fbClient) {
    throw new Error("QUOTA_UNKNOWN_FAIL_CLOSED: Mandatory deployment requires fbClient for CAS quota verification");
  }

  const localData = readDurableQuota(quotaFilePath, limit, null);
  const remaining = Math.max(0, localData.limit - localData.sentToday);

  if (isLoginLink) {
    if (remaining <= 0) {
      throw new Error("QUOTA_EXHAUSTED: Brevo daily quota exhausted for login links (remaining: " + remaining + ")");
    }
  } else {
    if (remaining <= quotaHeadroom) {
      throw new Error("QUOTA_HEADROOM_PROTECTION: Reserve limit of " + quotaHeadroom + " reached (remaining: " + remaining + ")");
    }
  }

  localData.sentToday = (localData.sentToday || 0) + 1;
  localData.lastUpdated = new Date().toISOString();
  if (quotaFilePath) {
    try {
      const tmp = quotaFilePath + ".tmp." + process.pid + "." + Date.now();
      fs.writeFileSync(tmp, JSON.stringify(localData, null, 2), "utf8");
      fs.renameSync(tmp, quotaFilePath);
    } catch {
      try { fs.writeFileSync(quotaFilePath, JSON.stringify(localData, null, 2), "utf8"); } catch {}
    }
  }
  return { success: true, sentToday: localData.sentToday, remaining: Math.max(0, localData.limit - localData.sentToday), limit: localData.limit };
}

function recordDurableSend(quotaFilePath, defaultLimit, fbClient = null) {
  const data = readDurableQuota(quotaFilePath, defaultLimit, fbClient);
  data.sentToday = (data.sentToday || 0) + 1;
  data.lastUpdated = new Date().toISOString();
  if (quotaFilePath) {
    try {
      const tmp = quotaFilePath + ".tmp." + process.pid + "." + Date.now();
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
      fs.renameSync(tmp, quotaFilePath);
    } catch (err) {
      try { fs.writeFileSync(quotaFilePath, JSON.stringify(data, null, 2), "utf8"); } catch {}
    }
  }
  if (fbClient) {
    try {
      if (fbClient._mockStore) {
        fbClient._mockStore.set("quota/brevo", { data: { ...data }, etag: "quota-" + Date.now() });
      } else if (typeof fbClient.setWithETag === "function") {
        fbClient.getWithETag("quota/brevo").then(curr => {
          const etag = curr ? curr.etag : "null_etag";
          return fbClient.setWithETag("quota/brevo", data, etag);
        }).catch(err => {
          console.warn("[DurableQuota] Firebase sync fallback:", err.message);
        });
      }
    } catch {}
  }
  return data;
}

function createBrevoTransport(apiKey, sender = { name: "חלוקת הש״ס", email: "shas.karlin@gmail.com" }, options = {}) {
  if (typeof apiKey === "object" && apiKey !== null) {
    options = apiKey;
    apiKey = options.apiKey;
    sender = options.sender || { name: "חלוקת הש״ס", email: "shas.karlin@gmail.com" };
  }
  const fbClient = options.fbClient || null;
  const limit = options.quotaLimit || (parseInt(process.env.SHAS_BREVO_DAILY_QUOTA || process.env.BREVO_DAILY_QUOTA, 10) || 300);
  const quotaHeadroom = typeof options.quotaHeadroom === "number" ? options.quotaHeadroom : 20;
  const quotaFilePath = options.quotaFilePath || process.env.SHAS_BREVO_QUOTA_FILE || path.join(os.tmpdir(), "shas-brevo-quota.json");
  const mockBrevo = options.mockBrevo || null;

  const transport = async function(msg) {
    const status = transport.getQuotaStatus();
    if (status.isUnknown) {
      throw new Error("QUOTA_UNKNOWN_FAIL_CLOSED: Brevo account quota cannot be verified");
    }

    // Atomic CAS reservation on quota/brevo
    if (!msg || !msg._quotaAlreadyReserved) {
      await reserveBrevoQuotaCAS({
        fbClient,
        quotaFilePath,
        limit,
        isLoginLink: Boolean(msg && msg.isLoginLink),
        quotaHeadroom
      });
    }

    if (mockBrevo && typeof mockBrevo.send === "function") {
      return await mockBrevo.send(msg);
    }

    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "accept": "application/json",
        "api-key": apiKey,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        sender,
        to: [{ email: msg.to }],
        subject: msg.subject,
        htmlContent: msg.htmlContent
      })
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error("BREVO_SEND_FAILED_" + res.status + ": " + errText);
    }
    const data = await res.json();
    return { messageId: data.messageId || "brevo-" + Date.now() };
  };

  transport.getQuotaStatus = function() {
    if (!apiKey && !mockBrevo) {
      return {
        limit: 0,
        sentToday: 0,
        remaining: 0,
        isExceeded: true,
        isUnknown: true,
        reason: "API_KEY_MISSING"
      };
    }
    try {
      const data = readDurableQuota(quotaFilePath, limit, fbClient);
      const remaining = Math.max(0, data.limit - data.sentToday);
      return {
        limit: data.limit,
        sentToday: data.sentToday,
        remaining,
        isExceeded: remaining <= 0,
        isUnknown: false
      };
    } catch (err) {
      return {
        limit: 0,
        sentToday: 0,
        remaining: 0,
        isExceeded: true,
        isUnknown: true,
        error: err.message
      };
    }
  };

  return transport;
}

async function launchDeployServer(options = {}) {
  const openAccess = options.openAccess !== undefined ? options.openAccess : (process.env.SHAS_OPEN_ACCESS === '1');
  const sync = process.env.SHAS_FIREBASE_SYNC;
  const key = process.env.SHAS_PILOT_FIREBASE_KEY;
  const stagingUser = options.stagingUser !== undefined ? options.stagingUser : (process.env.STAGING_AUTH_USER || process.env.SHAS_PILOT_STAGING_USER);
  const stagingPass = options.stagingPass !== undefined ? options.stagingPass : (process.env.STAGING_AUTH_PASS || process.env.SHAS_PILOT_STAGING_PASSWORD);

  // Hard enforcement before any listening:
  if (!options.fbClient && (sync !== '1' || !key)) {
    if (!options.isTest && !options.mockStore) {
      throw new Error('DEPLOY_FATAL: Mandatory deployment requires SHAS_FIREBASE_SYNC=1 and SHAS_PILOT_FIREBASE_KEY');
    }
  }
  if (!openAccess && (!stagingUser || !stagingPass)) {
    throw new Error('DEPLOY_FATAL: Mandatory deployment requires staging credentials (SHAS_PILOT_STAGING_USER / STAGING_AUTH_USER and SHAS_PILOT_STAGING_PASSWORD / STAGING_AUTH_PASS)');
  }

  // Provider resolution via options or environment variables
  let fbClient = options.fbClient || null;
  if (!fbClient) {
    const { FirebasePilotClient } = require('./firebase-pilot-client.cjs');
    if (key || (sync === '1' && process.env.SHAS_PILOT_FIREBASE_KEY)) {
      fbClient = new FirebasePilotClient();
    } else if (options.mockStore) {
      fbClient = new FirebasePilotClient({ mockStore: options.mockStore });
    } else if (options.isTest) {
      fbClient = new FirebasePilotClient({ mockStore: new Map() });
    }
  }

  const preview = require('./preview.cjs');
  if (fbClient && typeof preview.setFbClient === 'function') {
    preview.setFbClient(fbClient);
  }

  let sheetsClient = options.sheetsClient || null;
  if (!sheetsClient && (process.env.SHAS_SHEETS_MOCK === '1' || process.env.NODE_ENV === 'test')) {
    sheetsClient = new MockSheets();
  }

  let transport = options.transport || null;
  let mockBrevo = options.mockBrevo || null;
  if (!transport) {
    // קישורי הכניסה עובדים גם עם השם BREVO_API_KEY. התזכורות השבועיות משתמשות באותו חיבור.
    const mainKey = options.brevoApiKey || process.env.SHAS_BREVO_API_KEY;
    const apiKey = mainKey || process.env.BREVO_API_KEY;
    if (apiKey) {
      const sender = options.brevoSender ||
        (!mainKey && process.env.SHAS_MAIL_SENDER ? { name: 'חלוקת הש״ס', email: process.env.SHAS_MAIL_SENDER } : undefined);
      transport = createBrevoTransport(apiKey, sender, {
        fbClient,
        mockBrevo,
        quotaFilePath: options.quotaFilePath
      });
    } else if (mockBrevo) {
      // keep mockBrevo
    } else if (process.env.SHAS_BREVO_MOCK === '1' || process.env.NODE_ENV === 'test') {
      mockBrevo = new MockBrevo();
    }
  }

  if (!options.isTest || options.mailTransport) {
    if (transport && typeof preview.setMailTransport === 'function') {
      preview.setMailTransport(transport);
    } else if (mockBrevo && typeof preview.setMailTransport === 'function') {
      preview.setMailTransport(mockBrevo);
    }
  }

  // Create server in deployment mode (test routes permanently disabled)
  const serverObj = await createServerWithSync({
    ...options,
    fbClient,
    sheetsClient,
    transport,
    mockBrevo,
    isDeploy: true,
    enableTestRoutes: false,
    stagingUser,
    stagingPass,
    openAccess
  });

  return serverObj;
}

if (require.main === module) {
  const port = parseInt(process.env.PORT || '8765', 10);
  const stagingUser = process.env.STAGING_AUTH_USER || process.env.SHAS_PILOT_STAGING_USER;
  const stagingPass = process.env.STAGING_AUTH_PASS || process.env.SHAS_PILOT_STAGING_PASSWORD;
  const openAccess = process.env.SHAS_OPEN_ACCESS === '1';
  launchDeployServer({ openAccess, stagingUser, stagingPass })
    .then(({ server }) => {
      const host = process.env.HOST || '0.0.0.0';
      server.listen(port, host, () => {
        console.log('[DeployLauncher] Shas Pilot Server running in strict deployment mode on http://' + host + ':' + port);
      });
    })
    .catch((err) => {
      console.error('[DeployLauncher] Startup failed-closed:', err.message);
      process.exit(1);
    });
}

module.exports = { launchDeployServer, createBrevoTransport, readDurableQuota, readDurableQuotaAsync, recordDurableSend, reserveBrevoQuotaCAS, getJerusalemDate };

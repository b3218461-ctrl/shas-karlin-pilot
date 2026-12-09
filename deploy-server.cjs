/**
 * Shas Karlin Pilot - Mandatory Deployment Launcher
 * Enforces strict fail-closed deployment guarantees before starting HTTP listener.
 */

const { createServerWithSync } = require('./server.cjs');
const { MockSheets, MockBrevo } = require('./adapters.cjs');

function createBrevoTransport(apiKey, sender = { name: 'חלוקת הש״ס', email: 'shas.karlin@gmail.com' }) {
  return async function(msg) {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'accept': 'application/json',
        'api-key': apiKey,
        'content-type': 'application/json'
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
      throw new Error('BREVO_SEND_FAILED_' + res.status + ': ' + errText);
    }
    const data = await res.json();
    return { messageId: data.messageId || 'brevo-' + Date.now() };
  };
}

async function launchDeployServer(options = {}) {
  const openAccess = options.openAccess !== undefined ? options.openAccess : (process.env.SHAS_OPEN_ACCESS === '1');
  const sync = process.env.SHAS_FIREBASE_SYNC;
  const key = process.env.SHAS_PILOT_FIREBASE_KEY;
  const stagingUser = options.stagingUser !== undefined ? options.stagingUser : (process.env.STAGING_AUTH_USER || process.env.SHAS_PILOT_STAGING_USER);
  const stagingPass = options.stagingPass !== undefined ? options.stagingPass : (process.env.STAGING_AUTH_PASS || process.env.SHAS_PILOT_STAGING_PASSWORD);

  // Hard enforcement before any listening:
  if (!options.fbClient && (sync !== '1' || !key)) {
    if (!options.isTest) {
      throw new Error('DEPLOY_FATAL: Mandatory deployment requires SHAS_FIREBASE_SYNC=1 and SHAS_PILOT_FIREBASE_KEY');
    }
  }
  if (!openAccess && (!stagingUser || !stagingPass)) {
    throw new Error('DEPLOY_FATAL: Mandatory deployment requires staging credentials (SHAS_PILOT_STAGING_USER / STAGING_AUTH_USER and SHAS_PILOT_STAGING_PASSWORD / STAGING_AUTH_PASS)');
  }

  // Provider resolution via options or environment variables
  let fbClient = options.fbClient || null;
  if (!fbClient && !key && options.isTest) {
    const { FirebasePilotClient } = require('./firebase-pilot-client.cjs');
    fbClient = new FirebasePilotClient({ mockStore: new Map() });
  }

  let sheetsClient = options.sheetsClient || null;
  if (!sheetsClient && (process.env.SHAS_SHEETS_MOCK === '1' || process.env.NODE_ENV === 'test')) {
    sheetsClient = new MockSheets();
  }

  let transport = options.transport || null;
  let mockBrevo = options.mockBrevo || null;
  if (!transport && !mockBrevo) {
    if (process.env.SHAS_BREVO_API_KEY) {
      transport = createBrevoTransport(process.env.SHAS_BREVO_API_KEY);
    } else if (process.env.SHAS_BREVO_MOCK === '1' || process.env.NODE_ENV === 'test') {
      mockBrevo = new MockBrevo();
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

module.exports = { launchDeployServer, createBrevoTransport };

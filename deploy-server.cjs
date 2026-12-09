/**
 * Shas Karlin Pilot - Mandatory Deployment Launcher
 * Enforces strict fail-closed deployment guarantees before starting HTTP listener.
 */

const { createServerWithSync } = require('./server.cjs');

async function launchDeployServer(options = {}) {
  const openAccess = options.openAccess !== undefined ? options.openAccess : (process.env.SHAS_OPEN_ACCESS === '1');
  const sync = process.env.SHAS_FIREBASE_SYNC;
  const key = process.env.SHAS_PILOT_FIREBASE_KEY;
  const stagingUser = options.stagingUser !== undefined ? options.stagingUser : (process.env.STAGING_AUTH_USER || process.env.SHAS_PILOT_STAGING_USER);
  const stagingPass = options.stagingPass !== undefined ? options.stagingPass : (process.env.STAGING_AUTH_PASS || process.env.SHAS_PILOT_STAGING_PASSWORD);

  // Hard enforcement before any listening:
  if (!options.fbClient && (sync !== '1' || !key)) {
    throw new Error('DEPLOY_FATAL: Mandatory deployment requires SHAS_FIREBASE_SYNC=1 and SHAS_PILOT_FIREBASE_KEY');
  }
  if (!openAccess && (!stagingUser || !stagingPass)) {
    throw new Error('DEPLOY_FATAL: Mandatory deployment requires staging credentials (SHAS_PILOT_STAGING_USER / STAGING_AUTH_USER and SHAS_PILOT_STAGING_PASSWORD / STAGING_AUTH_PASS)');
  }

  // Create server in deployment mode (test routes permanently disabled)
  const serverObj = await createServerWithSync({
    ...options,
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

module.exports = { launchDeployServer };

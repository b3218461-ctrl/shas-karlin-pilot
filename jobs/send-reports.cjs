/**
 * jobs/send-reports.cjs
 * Periodic job to schedule and dispatch personal progress reports.
 * Invokes /api/runner on the deploy server with runner authorization.
 */
async function runSendReports(options = {}) {
  const appUrl = options.appUrl || process.env.SHAS_APP_URL || 'http://127.0.0.1:8765';
  const runnerSecret = options.runnerSecret || process.env.SHAS_RUNNER_SECRET;
  const communityId = options.communityId || process.env.SHAS_COMMUNITY_ID || 'green-park';
  const periodId = options.periodId || process.env.SHAS_PERIOD_ID || 'green-park';
  const now = options.now ? new Date(options.now).toISOString() : new Date().toISOString();

  if (!runnerSecret) {
    throw new Error('RUNNER_SECRET_REQUIRED: SHAS_RUNNER_SECRET must be set');
  }

  const res = await fetch(`${appUrl}/api/runner`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-runner-secret': runnerSecret,
      'Authorization': `Bearer ${runnerSecret}`
    },
    body: JSON.stringify({
      communityId,
      periodId,
      now,
      weekNumber: options.weekNumber
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`REPORT_RUNNER_FAILED_${res.status}: ${errText}`);
  }

  const data = await res.json();
  return { success: true, ...data };
}

if (require.main === module) {
  runSendReports()
    .then(res => {
      console.log('[Job:SendReports] Success:', JSON.stringify(res));
      process.exit(0);
    })
    .catch(err => {
      console.error('[Job:SendReports] Failed:', err.message);
      process.exit(1);
    });
}

module.exports = { runSendReports };

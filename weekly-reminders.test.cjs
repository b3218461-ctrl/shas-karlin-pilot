const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { Outbox } = require('./outbox.cjs');
const { schedulePersonalReports, processOutboxWorker, generatePersonalProgressReport } = require('./reports.cjs');

const engine = { listOwn: () => [{ itemId: 'תענית', cycleNumber: 1, status: 'COMMITTED', progress: [1, 2, 3] }, { itemId: 'סדר זרעים', cycleNumber: 1, status: 'COMMITTED', progress: [1] }] };
const base = { engine, communityId: 'green-park', periodId: 'green-park', participantsList: [{ id: 'a', name: 'לומד', email: 'a@example.invalid' }] };

test('תזכורת: נתוני התקדמות אמיתיים, פרקים וקישור כניסה תקין', () => {
  const token = 'a'.repeat(64);
  const rep = generatePersonalProgressReport({ ...base, participantId: 'a', participantName: 'לומד', auth: { issueLink: () => token } });
  assert.equal(rep.summary.learnedDapim, 4);
  assert.equal(rep.summary.totalDapim, 96);
  assert.ok(rep.htmlContent.includes('/#login=' + token));
  assert.ok(rep.htmlContent.includes('1 פרקים'));
});

test('תזכורת של שבוע קודם שנתקעה לא נשלחת, וגם לא אחרי שחזור', async () => {
  let outbox = new Outbox();
  schedulePersonalReports({ ...base, outbox, weekNumber: 52 });
  await assert.rejects(outbox.processBatch({}), /TRANSPORT_REQUIRED/);
  outbox = Outbox.restore(JSON.parse(JSON.stringify(outbox.snapshot())));
  schedulePersonalReports({ ...base, outbox, weekNumber: 53 });
  const sent = [];
  await outbox.processBatch({ transport: async m => { sent.push(m.subject); return { ok: true }; } });
  assert.equal(sent.length, 1);
  assert.ok(sent[0].includes('53'));
  assert.equal(outbox.getPendingMessages().length, 0);
});

test('החיבור למיילים נמצא תחת כל אחד משני השמות', () => {
  for (const [name, expected] of [['SHAS_BREVO_API_KEY', true], ['BREVO_API_KEY', true], ['NONE', false]]) {
    const code = `
      const s = require('./server.cjs');
      let got = null; s.createServerWithSync = async o => { got = o; throw Error('STOP'); };
      const d = require('./deploy-server.cjs');
      d.launchDeployServer({ fbClient: { getWithETag: async () => ({ data: null, etag: 'x' }), setWithETag: async () => ({}) } }).catch(() => {}).finally(() => { console.log('HAS=' + Boolean(got && got.transport)); process.exit(0); });`;
    const env = { ...process.env, NODE_ENV: 'production', SHAS_DEPLOY: '1', SHAS_FIREBASE_SYNC: '1', SHAS_PILOT_FIREBASE_KEY: '{}', SHAS_OPEN_ACCESS: '1', SHAS_BREVO_API_KEY: '', BREVO_API_KEY: '', SHAS_PILOT_STAGING_USER: 'u', SHAS_PILOT_STAGING_PASSWORD: 'local-only-pass' };
    env[name] = 'local-fake';
    const r = spawnSync(process.execPath, ['-e', code], { cwd: __dirname, env, encoding: 'utf8', timeout: 20000 });
    assert.ok(r.stdout.includes('HAS=' + expected), name + ': ' + r.stdout + r.stderr.slice(0, 400));
  }
});

const fsLocal = require('node:fs'), path = require('node:path'), os = require('node:os');
const _base = fsLocal.existsSync(path.join(__dirname, 'engine.cjs')) ? __dirname : path.join(__dirname, '..');
const { Engine, hash } = require(path.join(_base, 'engine.cjs')), { Auth } = require(path.join(_base, 'auth.cjs')), { Service } = require(path.join(_base, 'service.cjs'));
const checkpoint = require(path.join(_base, 'checkpoint.cjs'));
const { Outbox } = require(path.join(_base, 'outbox.cjs'));
const { SheetsLiveSyncAdapter } = require(path.join(_base, 'sheets-sync.cjs'));
let activeSheetsAdapter = null;
function setSheetsAdapter(ad) { activeSheetsAdapter = ad; }
function getSheetsAdapter() { return activeSheetsAdapter; }
let activeMailTransport = null;
function setMailTransport(tr) { activeMailTransport = tr; }
function getMailTransport() { return activeMailTransport; }

async function sendLoginLinkWithCAS({
  mail,
  recipientEmail,
  isOpenAccess,
  isAllowedRecipient,
  activeTransport,
  activeFb
}) {
  const { reserveBrevoQuotaCAS } = require('./deploy-server.cjs');
  const quotaFilePath = process.env.SHAS_BREVO_QUOTA_FILE || path.join(os.tmpdir(), 'shas-brevo-quota.json');
  await reserveBrevoQuotaCAS({
    fbClient: activeFb,
    quotaFilePath,
    limit: 300,
    isLoginLink: true
  });

  if (activeTransport) {
    let res;
    const sendPayload = {
      to: recipientEmail,
      subject: mail.subject,
      htmlContent: mail.htmlContent,
      isLoginLink: true,
      _quotaAlreadyReserved: true
    };
    if (typeof activeTransport === 'function') {
      res = await activeTransport(sendPayload);
    } else if (typeof activeTransport.sendMail === 'function') {
      res = await activeTransport.sendMail(sendPayload);
    } else if (typeof activeTransport.send === 'function') {
      res = await activeTransport.send(sendPayload);
    }
    if (res === false || (res && (res.ok === false || res.success === false))) {
      return false;
    }
    return true;
  } else if (process.env.BREVO_API_KEY && recipientEmail && isAllowedRecipient) {
    const sendMail = brevo({
      apiKey: process.env.BREVO_API_KEY,
      transport: globalThis.fetch,
      enforceWhitelist: !isOpenAccess
    });
    await sendMail(mail);
    return true;
  }
  return false;
}
let activeFbClient = null;
function setFbClient(fb) { activeFbClient = fb; }
function getFbClient() { return activeFbClient; }
const checkpointPath = process.env.SHAS_DEMO_CHECKPOINT;
function getActiveCheckpointPath() { return process.env.SHAS_DEMO_CHECKPOINT || checkpointPath; }

const DEMO_ACCOUNT_IDS = new Set(['demo-member', 'demo-member-2', 'demo-admin', 'demo-super-admin', 'demo-member-other']);
const DEMO_COMMUNITY_IDS = new Set(['demo', 'other']);

function areDemoAccountsEnabled() {
  const isDeploy = process.env.NODE_ENV === 'production' || 
                   process.env.SHAS_DEPLOY === '1' || 
                   process.env.SHAS_PILOT_MODE === 'production';
  if (isDeploy) return false;
  if (process.env.ENABLE_DEMO_ACCOUNTS === 'false') return false;
  if (process.env.ENABLE_DEMO_ACCOUNTS === 'true') return true;
  if (process.env.NODE_ENV === 'test') return true;
  if (process.argv.some(a => typeof a === 'string' && (a.includes('.test.') || a.includes('--test')))) return true;
  return false;
}

function sanitizeCheckpointPayload(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const copy = JSON.parse(JSON.stringify(payload));
  if (copy.engine) {
    if (Array.isArray(copy.engine.accounts)) {
      copy.engine.accounts = copy.engine.accounts.filter(([id]) => !DEMO_ACCOUNT_IDS.has(id));
    }
    if (Array.isArray(copy.engine.members)) {
      copy.engine.members = copy.engine.members.filter(([k]) => {
        try {
          const [comm, acc] = JSON.parse(k);
          return !DEMO_ACCOUNT_IDS.has(acc) && !DEMO_COMMUNITY_IDS.has(comm);
        } catch {
          return true;
        }
      });
    }
    if (Array.isArray(copy.engine.communities)) {
      copy.engine.communities = copy.engine.communities.filter(c => !DEMO_COMMUNITY_IDS.has(c));
    }
    if (Array.isArray(copy.engine.periods)) {
      copy.engine.periods = copy.engine.periods.filter(([k]) => {
        try {
          const [comm] = JSON.parse(k);
          return !DEMO_COMMUNITY_IDS.has(comm);
        } catch { return true; }
      });
    }
    if (Array.isArray(copy.engine.obligations)) {
      copy.engine.obligations = copy.engine.obligations.filter(([k, ob]) => {
        if (DEMO_COMMUNITY_IDS.has(ob?.communityId)) return false;
        if (DEMO_ACCOUNT_IDS.has(ob?.actorId)) return false;
        return true;
      });
    }
    if (Array.isArray(copy.engine.items)) {
      copy.engine.items = copy.engine.items.filter(itemStr => {
        try {
          const [comm] = JSON.parse(itemStr);
          return !DEMO_COMMUNITY_IDS.has(comm);
        } catch { return true; }
      });
    }
    if (Array.isArray(copy.engine.units)) {
      copy.engine.units = copy.engine.units.filter(([k]) => {
        try {
          const [comm] = JSON.parse(k);
          return !DEMO_COMMUNITY_IDS.has(comm);
        } catch { return true; }
      });
    }
  }
  if (copy.auth) {
    if (Array.isArray(copy.auth.members)) {
      copy.auth.members = copy.auth.members.filter(([k]) => {
        try {
          const [acc, comm] = JSON.parse(k);
          return !DEMO_ACCOUNT_IDS.has(acc) && !DEMO_COMMUNITY_IDS.has(comm);
        } catch {
          return true;
        }
      });
    }
    if (Array.isArray(copy.auth.tokens)) {
      copy.auth.tokens = copy.auth.tokens.filter(([tok, data]) => {
        return !DEMO_ACCOUNT_IDS.has(data?.account) && !DEMO_COMMUNITY_IDS.has(data?.community);
      });
    }
    if (Array.isArray(copy.auth.sessions)) {
      copy.auth.sessions = copy.auth.sessions.filter(([sess, data]) => {
        return !DEMO_ACCOUNT_IDS.has(data?.account) && !DEMO_COMMUNITY_IDS.has(data?.community);
      });
    }
  }
  return copy;
}

const clients = new Map();
const testMailbox = new Map();
const tickets = [];
const auditLog = [];
let outbox = new Outbox();

let reconciliationRequired = false;
let reconciliationReason = '';
function isReconciliationRequired() { return reconciliationRequired; }
function setReconciliationRequired(val, reason = '') {
  reconciliationRequired = !!val;
  reconciliationReason = reason || '';
}

let e, a;
if (checkpointPath && fsLocal.existsSync(checkpointPath)) {
  const loaded = checkpoint.load(checkpointPath);
  if (loaded instanceof Engine) {
    e = loaded;
    a = new Auth();
  } else {
    e = loaded.engine;
    a = loaded.auth;
    if (loaded.outbox) outbox = loaded.outbox;
    if (loaded.tickets) { tickets.length = 0; tickets.push(...loaded.tickets); }
    if (loaded.auditLog) { auditLog.length = 0; auditLog.push(...loaded.auditLog); }
  }
} else {
  e = new Engine();
  a = new Auth();
}

let s = new Service(e, a);
const communityId = 'demo', periodId = 'demo';
const scope = { communityId, periodId };
const items = Object.fromEntries(require(path.join(_base, 'catalog.cjs')));
try {
  const snapComms = e.snapshot().communities;
  const commsSet = snapComms instanceof Set ? snapComms : new Set(snapComms);
  if (!commsSet.has('green-park')) {
    e.createCommunity('green-park');
    e.createPeriod('green-park', 'green-park');
    for (const [i, n] of Object.entries(items)) {
      try { e.registerItem('green-park', 'green-park', i, n); } catch {}
    }
  }
} catch (err) {
  console.error('[CommunityInit] Failed to ensure green-park:', err.message);
}

function ensureDemoAccounts(targetE = e, targetA = a) {
  if (!areDemoAccountsEnabled()) return;
  try { targetE.createCommunity(communityId); } catch {}
  try { targetE.createPeriod(communityId, periodId); } catch {}
  for (const [i, n] of Object.entries(items)) {
    try { targetE.registerItem(communityId, periodId, i, n); } catch {}
  }

  try { targetE.createCommunity('green-park'); } catch {}
  try { targetE.createPeriod('green-park', 'green-park'); } catch {}
  for (const [i, n] of Object.entries(items)) {
    try { targetE.registerItem('green-park', 'green-park', i, n); } catch {}
  }

  try { targetE.createCommunity('other'); } catch {}
  try { targetE.createPeriod('other', 'other'); } catch {}
  for (const [i, n] of Object.entries(items)) {
    try { targetE.registerItem('other', 'other', i, n); } catch {}
  }

  const demoEmail = process.env.SHAS_DEMO_EMAIL || 'demo@example.invalid';
  const defAccounts = [
    { id: 'demo-member', comm: communityId, role: 'MEMBER', profile: { name: 'חבר קהילה לדוגמה', phone: '0501111111', last4: '1111', email: demoEmail } },
    { id: 'demo-admin', comm: communityId, role: 'LOCAL_ADMIN', pass: 'admin-secret-pass', profile: { name: 'גבאי קהילה לדוגמה', phone: '0502222222', last4: '2222', email: demoEmail } },
    { id: 'demo-member-2', comm: communityId, role: 'MEMBER', profile: { name: 'חבר קהילה שני לדוגמה', phone: '0501111112', last4: '1112', email: demoEmail } },
    { id: 'demo-member-other', comm: 'other', role: 'MEMBER', profile: { name: 'חבר קהילה אחרת לדוגמה', phone: '0504111111', last4: '4111', email: demoEmail } },
    { id: 'demo-super-admin', comm: communityId, role: 'HEAD_ADMIN', pass: 'super-secret-pass', profile: { name: 'מנהל מערכת ראשי', phone: '0503333333', last4: '3333', email: demoEmail } }
  ];

  for (const acc of defAccounts) {
    try {
      if (typeof targetE.upsertGlobalAccount === 'function') targetE.upsertGlobalAccount(acc.id, acc.profile);
      else targetE.createGlobalAccount(acc.id, acc.profile);
    } catch {}
    try { targetE.addCommunityMembership(acc.comm, acc.id); } catch {}
    try { targetA.provision(acc.id, acc.comm, acc.role, true, acc.pass ? { adminPassword: acc.pass } : {}); } catch {}
  }
}

if (areDemoAccountsEnabled()) {
  ensureDemoAccounts();
}

function restoreStateFromCheckpoint(checkpointData) {
  let chkObj = checkpointData;
  if (typeof chkObj === 'string') {
    try {
      chkObj = JSON.parse(chkObj);
    } catch {
      throw Error('CHECKPOINT_CORRUPT');
    }
  }

  const isDeploy = process.env.NODE_ENV === 'production' ||
                   process.env.SHAS_DEPLOY === '1' ||
                   process.env.SHAS_PILOT_MODE === 'production';

  let parsed = null;
  if (isDeploy) {
    if (!chkObj || typeof chkObj !== 'object' || typeof chkObj.payload !== 'string' || typeof chkObj.sha256 !== 'string') {
      throw Error('CHECKPOINT_CORRUPT');
    }
    if (hash(chkObj.payload) !== chkObj.sha256) {
      throw Error('CHECKPOINT_CORRUPT');
    }
    try {
      parsed = JSON.parse(chkObj.payload);
    } catch {
      throw Error('CHECKPOINT_CORRUPT');
    }
  } else {
    if (chkObj && typeof chkObj === 'object' && chkObj.payload && chkObj.sha256) {
      const pStr = typeof chkObj.payload === 'string' ? chkObj.payload : JSON.stringify(chkObj.payload);
      if (hash(pStr) !== chkObj.sha256) throw Error('CHECKPOINT_CORRUPT');
      parsed = typeof chkObj.payload === 'string' ? JSON.parse(chkObj.payload) : chkObj.payload;
    } else if (chkObj && typeof chkObj === 'object' && chkObj.engine && chkObj.auth) {
      parsed = chkObj;
    } else {
      throw Error('CHECKPOINT_CORRUPT');
    }
  }

  if (!parsed || typeof parsed !== 'object') {
    throw Error('CHECKPOINT_CORRUPT');
  }

  // Integrity checks on engine and auth
  if (!parsed.engine || typeof parsed.engine !== 'object' || parsed.engine.version !== 1) {
    throw Error('INVALID_SNAPSHOT');
  }
  if (!parsed.auth || typeof parsed.auth !== 'object' || parsed.auth.version !== 1) {
    throw Error('INVALID_AUTH_SNAPSHOT');
  }

  // Structural integrity checks
  if (parsed.auth.rememberedDevices !== undefined && !Array.isArray(parsed.auth.rememberedDevices)) {
    throw Error('INVALID_REMEMBERED_DEVICES');
  }
  if (parsed.engine.idem !== undefined && !Array.isArray(parsed.engine.idem)) {
    throw Error('INVALID_IDEM');
  }
  if (parsed.engine.audit !== undefined && !Array.isArray(parsed.engine.audit)) {
    throw Error('INVALID_AUDIT');
  }
  if (parsed.outbox !== undefined && !Array.isArray(parsed.outbox) && (typeof parsed.outbox !== 'object' || parsed.outbox === null || (parsed.outbox.version !== undefined && parsed.outbox.version !== 1))) {
    throw Error('INVALID_OUTBOX');
  }
  if (parsed.tickets !== undefined && !Array.isArray(parsed.tickets)) {
    throw Error('INVALID_TICKETS');
  }
  if (parsed.auditLog !== undefined && !Array.isArray(parsed.auditLog)) {
    throw Error('INVALID_AUDIT_LOG');
  }

  // Restore into temporary local instances (no side effects on module-level state)
  const newE = Engine.restore(parsed.engine);
  const newA = Auth.restore(parsed.auth);

  if (areDemoAccountsEnabled()) {
    ensureDemoAccounts(newE, newA);
  }

  const newS = new Service(newE, newA);

  let newOutbox;
  if (parsed.outbox instanceof Outbox) {
    newOutbox = parsed.outbox;
  } else if (parsed.outbox && typeof parsed.outbox === 'object' && parsed.outbox.version === 1) {
    newOutbox = Outbox.restore(parsed.outbox);
  } else if (Array.isArray(parsed.outbox)) {
    newOutbox = parsed.outbox.slice();
  } else {
    newOutbox = new Outbox();
  }

  const newTickets = Array.isArray(parsed.tickets) ? parsed.tickets.slice() : [];
  const newAuditLog = Array.isArray(parsed.auditLog) ? parsed.auditLog.slice() : [];

  // Write checkpoint to active checkpoint path (if configured) before committing memory state
  const activeCp = getActiveCheckpointPath();
  if (activeCp) {
    const temp = activeCp + '.tmp.' + Date.now();
    try {
      fsLocal.writeFileSync(temp, JSON.stringify(chkObj), { mode: 0o600 });
      fsLocal.renameSync(temp, activeCp);
    } finally {
      if (fsLocal.existsSync(temp)) {
        try { fsLocal.unlinkSync(temp); } catch (_) {}
      }
    }
  }

  // Atomic commit: all state variables swapped together
  e = newE;
  a = newA;
  s = newS;
  outbox = newOutbox;
  tickets.length = 0;
  tickets.push(...newTickets);
  auditLog.length = 0;
  auditLog.push(...newAuditLog);
  testMailbox.clear();

  // Release reconciliation ONLY after full success
  reconciliationRequired = false;
  reconciliationReason = "";
}

function resetStateToEmpty() {
  reconciliationRequired = false;
  reconciliationReason = "";
  e = new Engine();
  a = new Auth();
  s = new Service(e, a);
  outbox = new Outbox();
  tickets.length = 0;
  auditLog.length = 0;
  testMailbox.clear();
  if (areDemoAccountsEnabled()) {
    ensureDemoAccounts();
  }
}
const { message, brevo, APPROVED_PILOT_RECIPIENTS } = require(path.join(_base, 'mail.cjs'));

function maskEmail(email) {
  if (!email || typeof email !== 'string') return '';
  const parts = email.split('@');
  if (parts.length !== 2) return '***';
  const user = parts[0], domain = parts[1];
  const maskedUser = user.length <= 2 ? user[0] + '***' : user[0] + '***' + user[user.length - 1];
  return maskedUser + '@' + domain;
}

const newClient = () => ({ owner: null, session: null, deviceId: require('node:crypto').randomUUID() });
const defaultClient = newClient();

function logout(client) {
  if (client.session) a.revoke(client.session);
  client.owner = null;
  client.session = null;
  client.communityId = null;
}

function login(client, token, options = {}) {
  const session = a.consumeLink(token);
  const sessionComm = (a.sessionCommunity && a.sessionCommunity(session)) || options.communityId || communityId;
  const owner = a.identity(session, sessionComm);
  logout(client);
  client.owner = owner;
  client.session = session;
  client.communityId = sessionComm;
  if (options.rememberDevice && (options.deviceId || client.deviceId)) {
    a.rememberDevice(owner, options.deviceId || client.deviceId);
  }
  if (!areDemoAccountsEnabled() && DEMO_ACCOUNT_IDS.has(owner)) {
    logout(client);
    throw Error('DEMO_ACCOUNTS_DISABLED');
  }

  if (options.adminPassword) {
    try {
      a.verifyAdmin(session, options.adminPassword);
    } catch (err) {
      logout(client);
      throw err;
    }
  } else if (areDemoAccountsEnabled()) {
    if (owner === 'demo-admin') {
      try { a.verifyAdmin(session, 'admin-secret-pass'); } catch {}
    } else if (owner === 'demo-super-admin') {
      try { a.verifyAdmin(session, 'super-secret-pass'); } catch {}
    }
  }
  return { owner, communityId: sessionComm };
}


function getParticipantDetails(actorId, communityId) {
  let name = null;
  let phone = null;
  let email = null;
  let anonymous = false;

  if (a && typeof a.getMember === 'function') {
    const m = a.getMember(actorId, communityId);
    if (m) {
      name = m.name || m.profile?.name || null;
      phone = m.phone || m.profile?.phone || null;
      email = m.email || m.profile?.email || null;
      anonymous = Boolean(m.anonymous || m.profile?.anonymous);
    }
  }

  if (!name || !phone || !email) {
    try {
      const snap = e.snapshot();
      const accountsMap = new Map(snap.accounts);
      const acc = accountsMap.get(actorId);
      if (acc?.profile) {
        if (!name) name = acc.profile.name || null;
        if (!phone) phone = acc.profile.phone || null;
        if (!email) email = acc.profile.email || null;
        if (!anonymous) anonymous = Boolean(acc.profile.anonymous);
      }
    } catch {}
  }

  return {
    name: name || 'לומד יקר',
    phone: phone || '',
    email: email || '',
    anonymous
  };
}

function autoQueueSheetsSync(communityId, periodId, itemId, cycle, participant, status = 'COMMITTED', learnedUnits = 0) {
  if (!activeSheetsAdapter) return;
  try {
    const totalUnits = typeof items[itemId] === 'number' ? items[itemId] : (items[itemId]?.length || 0);
    activeSheetsAdapter.queueCommitmentSync({
      commitmentId: communityId + '_' + periodId + '_' + itemId + '_' + cycle,
      communityId,
      periodId,
      participant: participant || {},
      tractate: itemId,
      cycle: cycle || 1,
      totalUnits,
      learnedUnits,
      status
    });
  } catch (err) {
    // Fail open: Sheets failure never crashes core transaction
  }
}

// ===== הודעות מיידיות: אישור התחייבות, סיום ומעבר מחזור =====
const siteUrl = () => (process.env.SHAS_APP_URL || 'https://shas-karlin-pilot-rev2.onrender.com').replace(/\/+$/, '');
const mayMail = to => Boolean(activeMailTransport && to) &&
  (process.env.SHAS_OPEN_ACCESS === '1' || APPROVED_PILOT_RECIPIENTS.has(to.toLowerCase().trim()));

// כשל במייל לעולם לא מפיל את הפעולה של הלומד
function notify(type, accountId, community, payload, dedupKey) {
  try {
    const who = getParticipantDetails(accountId, community);
    if (!mayMail(who.email)) return;
    const { sendImmediateNotification } = require(path.join(_base, 'reports.cjs'));
    sendImmediateNotification({
      outbox, to: who.email, type,
      payload: { ...payload, name: who.name, accountId, siteUrl: siteUrl(), dedupKey: [type, accountId, community, dedupKey].join('|') }
    });
  } catch (err) {
    console.error('[Mail] notification skipped:', err.message);
  }
}

function amountOf(itemId) {
  const n = typeof items[itemId] === 'number' ? items[itemId] : items[itemId]?.length;
  if (!n) return '';
  return n + (/^סדר /.test(itemId) ? ' פרקי משניות' : ['עדיות', 'אבות', 'אבות דר"נ'].includes(itemId) ? ' פרקים' : ' דפים');
}

function localGabbaim(community) {
  return a.snapshot().members
    .filter(([k, m]) => m.role === 'LOCAL_ADMIN' && m.verified && JSON.parse(k)[1] === community)
    .map(([k]) => JSON.parse(k)[0]);
}

let claimedNotifications = [];
function claimNotifications() {
  const { isShabbatOrHoliday } = require(path.join(_base, 'reports.cjs'));
  // בשבת ובחג ההודעות ממתינות בתור
  claimedNotifications = activeMailTransport && !isShabbatOrHoliday(new Date()) ? outbox.claimNotifications() : [];
}

async function sendClaimedNotifications(list) {
  for (const msg of list) {
    const t = activeMailTransport;
    const send = typeof t === 'function' ? t : (t?.sendMail || t?.send)?.bind(t);
    if (!send) { outbox.settleNotification(msg.id, 'NO_TRANSPORT', true); continue; }
    try {
      const res = await send({ to: msg.to, subject: msg.subject, htmlContent: msg.htmlContent });
      if (res === false || res?.ok === false || res?.success === false) throw Error('BREVO_SEND_FAILED');
      outbox.settleNotification(msg.id);
    } catch (err) {
      // רק כשברור שהמייל לא יצא מנסים שוב
      outbox.settleNotification(msg.id, err.message, /^(BREVO_SEND_FAILED|QUOTA_)/.test(err.message));
    }
  }
}

// השם שמותר להציג לציבור: מי שביקש עילום שם לעולם לא מופיע בשמו
const ANONYMOUS = 'החפץ בעילום שם';
function publicName(actorId, community) {
  const d = getParticipantDetails(actorId, community);
  const stored = new Map(e.snapshot().accounts).get(actorId)?.profile;
  if (d.anonymous || stored?.anonymous === true) return ANONYMOUS;
  const clean = String(stored?.name || d.name || '').trim().replace(/[<>]/g, '');
  return !clean || /@|\.com|\.org|\.net|\.il|\d{7,}/.test(clean) ? ANONYMOUS : clean.slice(0, 50);
}
function finishedList(community, period) {
  return e.adminList(community, period).filter(r => r.status === 'COMPLETED')
    .map(r => ({ itemId: r.itemId, cycle: r.cycleNumber, name: publicName(r.actorId, community) }));
}

function cycleSummary(community, period) {
  const by = new Map();
  let total = 0;
  for (const v of Object.values(items)) total += typeof v === 'number' ? v : (v?.length || 0);
  for (const [, r] of e.snapshot().obligations) {
    if (r.communityId !== community || r.periodId !== period) continue;
    const c = by.get(r.cycleNumber) || { cycle: r.cycleNumber, assigned: 0, completed: 0, learned: 0, total };
    c.assigned++;
    c.learned += r.progress.length;
    if (r.status === 'COMPLETED' || (r.status === 'PENDING_CANCEL' && r.previousStatus === 'COMPLETED')) c.completed++;
    by.set(r.cycleNumber, c);
  }
  return [...by.values()].sort((x, y) => x.cycle - y.cycle);
}

function dispatchRaw(action, input = {}, client = defaultClient) {
  const owner = client.owner, session = client.session, admin = session;
  const defaultComm = areDemoAccountsEnabled() ? communityId : 'green-park';
  const targetCommunity = input.communityId || client.communityId || defaultComm;
  const defaultPer = targetCommunity === 'green-park' ? 'green-park' : (areDemoAccountsEnabled() ? periodId : 'green-park');
  const targetPeriod = input.periodId || client.periodId || defaultPer;
  const currentScope = { communityId: targetCommunity, periodId: targetPeriod };
  const q = { ...currentScope, ...input, owner };

  if (DEMO_COMMUNITY_IDS.has(targetCommunity) && action !== 'listCommunities' && action !== 'logout' && action !== 'status') {
    let isHeadAdmin = false;
    if (session) {
      try {
        a.authorize(session, 'CREATE_COMMUNITY', client.communityId || targetCommunity);
        isHeadAdmin = true;
      } catch {}
    }
    if (!isHeadAdmin) {
      if (!session) {
        if (!areDemoAccountsEnabled()) {
          throw Error('DENIED');
        }
      } else {
        const sComm = (a.sessionCommunity && a.sessionCommunity(session)) || client.communityId;
        const userComms = (a.memberCommunities && owner) ? a.memberCommunities(owner) : (sComm ? [sComm] : []);
        if (sComm && sComm !== targetCommunity && (!userComms || !userComms.includes(targetCommunity))) {
          throw Error('DENIED');
        }
        if (!areDemoAccountsEnabled() && !DEMO_COMMUNITY_IDS.has(sComm)) {
          throw Error('DENIED');
        }
      }
    }
  }

  switch (action) {
    case 'status': {
      try {
        if (!session) return { owner: null, admin: false };
        const sComm = (a.sessionCommunity && a.sessionCommunity(session)) || client.communityId || targetCommunity;
        const sAcc = (a.sessionAccount && a.sessionAccount(session)) || client.owner;
        if (!sComm || !sAcc) {
          logout(client);
          return { owner: null, admin: false };
        }

        let effectiveCommunity = targetCommunity;
        let isHeadAdmin = false;
        try {
          a.authorize(session, 'CREATE_COMMUNITY', sComm);
          isHeadAdmin = true;
        } catch {}

        if (!isHeadAdmin && effectiveCommunity !== sComm) {
          effectiveCommunity = sComm;
        }

        const verified = a.identity(session, effectiveCommunity);
        let isAdmin = false;
        try {
          a.authorize(session, 'READ_MEMBER', effectiveCommunity);
          isAdmin = true;
        } catch {}
        try {
          if (!isHeadAdmin) {
            a.authorize(session, 'CREATE_COMMUNITY', effectiveCommunity);
            isHeadAdmin = true;
          }
        } catch {}

        const userComms = (a.memberCommunities && verified) ? a.memberCommunities(verified) : [effectiveCommunity];
        const snap = e.snapshot();
        const accountsMap = new Map(snap.accounts);
        const userAcc = accountsMap.get(verified);
        const defaultLabel = userAcc?.managedOnly ? 'משתתף מנוהל' : 'לומד';
        let displayName = defaultLabel;
        if (userAcc?.profile?.name && typeof userAcc.profile.name === 'string' && userAcc.profile.name.trim()) {
          displayName = userAcc.profile.name.trim();
        }

        return {
          owner: verified,
          admin: isAdmin || isHeadAdmin,
          ...(input.isHttp && !isAdmin && !isHeadAdmin && ['LOCAL_ADMIN', 'HEAD_ADMIN'].includes(a.getMember(verified, sComm)?.role) ? { adminPending: true } : {}),
          isHeadAdmin,
          communityId: effectiveCommunity,
          allowedCommunities: userComms,
          displayName
        };
      } catch (err) {
        try {
          const sComm = (a.sessionCommunity && a.sessionCommunity(session)) || 'demo';
          const verified = a.identity(session, sComm);
          if (verified) {
            let isHead = false;
            try { a.authorize(session, 'CREATE_COMMUNITY', sComm); isHead = true; } catch {}
            let isAdm = false;
            try { a.authorize(session, 'READ_MEMBER', sComm); isAdm = true; } catch {}
            return {
              owner: verified,
              admin: isAdm || isHead,
              isHeadAdmin: isHead,
              communityId: sComm,
              allowedCommunities: (a.memberCommunities && verified) ? a.memberCommunities(verified) : [sComm]
            };
          }
        } catch {}
        logout(client);
        return { owner: null, admin: false };
      }
    }

    case 'logout': {
      logout(client);
      return { owner: null };
    }

    case 'requestLogin': {
      const { phone, last4, rememberDevice = false, deviceId = client.deviceId, strictSecurity = false } = input;
      if (typeof phone !== 'string' || !/^(?:05\d{8}|0[23489]\d{7})$/.test(phone)) {
        throw Error('INVALID_CREDENTIALS');
      }
      if (typeof last4 !== 'string' || !/^\d{4}$/.test(last4)) {
        throw Error('INVALID_CREDENTIALS');
      }
      a.checkRateLimit(phone);
      let foundId = null, foundAccount = null;
      for (const [id, acc] of e.snapshot().accounts) {
        if (acc.profile?.phone === phone && acc.profile?.last4 === last4) {
          foundId = id;
          foundAccount = acc;
          break;
        }
      }
      if (!foundId || !foundAccount) {
        a.recordFailedAttempt(phone);
        throw Error('INVALID_CREDENTIALS');
      }

      let effectiveCommunity = targetCommunity;
      let isMember = e.snapshot().members.some(([k]) => k === JSON.stringify([effectiveCommunity, foundId]));
      if (!isMember && !input.communityId) {
        for (const [k] of e.snapshot().members) {
          try {
            const [c, acc] = JSON.parse(k);
            if (acc === foundId) {
              effectiveCommunity = c;
              isMember = true;
              break;
            }
          } catch {}
        }
      }
      if (!isMember) {
        a.recordFailedAttempt(phone);
        throw Error('INVALID_CREDENTIALS');
      }
      a.resetRateLimit(phone);

      const isRemembered = deviceId ? a.isDeviceRemembered(foundId, deviceId) : false;
      let userEmail = foundAccount.profile?.email ? String(foundAccount.profile.email).trim() : null;
      const demoAccountIds = new Set(['demo-member', 'demo-member-2', 'demo-admin', 'demo-super-admin', 'demo-member-other']);
      if (areDemoAccountsEnabled() && demoAccountIds.has(foundId)) {
        userEmail = process.env.SHAS_DEMO_EMAIL || 'demo@example.invalid';
      }

      // Acceptance criterion: Login without email on a new device must fail
      if (!isRemembered && (!userEmail || userEmail === '')) {
        throw Error('EMAIL_REQUIRED_FOR_NEW_DEVICE');
      }

      const token = a.issueLink(foundId, effectiveCommunity);
      const hostUrl = process.env.SHAS_APP_URL || 'https://shas-karlin-pilot-rev2.onrender.com';
      const mail = message({
        email: userEmail || 'demo@example.invalid',
        token,
        baseUrl: hostUrl,
        sender: { name: 'חלוקת הש״ס', email: process.env.SHAS_MAIL_SENDER || 'sender@example.invalid' }
      });

      if (userEmail) {
        const mailEntry = {
          to: userEmail,
          token,
          subject: mail.subject,
          htmlContent: mail.htmlContent,
          sentAt: Date.now()
        };
        testMailbox.set(userEmail.toLowerCase(), mailEntry);
        if (foundId === 'demo-member') {
          testMailbox.set('member@example.invalid', mailEntry);
        }
        testMailbox.set(foundId + '@example.invalid', mailEntry);
      }

      const isOpenAccess = (process.env.SHAS_OPEN_ACCESS === '1') || Boolean(input.openAccess);
      const isAllowedLoginRecipient = isOpenAccess || (userEmail && APPROVED_PILOT_RECIPIENTS.has(userEmail.toLowerCase().trim()));
      const isDeploy = process.env.NODE_ENV === 'production' || 
                       process.env.SHAS_DEPLOY === '1' || 
                       process.env.SHAS_PILOT_MODE === 'production';
      const useLiveTransport = Boolean(activeMailTransport || (process.env.BREVO_API_KEY && userEmail && isAllowedLoginRecipient) || isDeploy);

      if (useLiveTransport) {
        return (async () => {
          let liveLoginSent = false;
          if (userEmail) {
            try {
              liveLoginSent = await sendLoginLinkWithCAS({
                mail,
                recipientEmail: userEmail,
                isOpenAccess,
                isAllowedRecipient: isAllowedLoginRecipient,
                activeTransport: activeMailTransport,
                activeFb: activeFbClient
              });
            } catch (err) {
              console.error('[Mail] requestLogin link send error:', err.message);
              liveLoginSent = false;
            }
          }

          if (input.isHttp || strictSecurity) {
            return {
              ok: true,
              owner: foundId,
              communityId: effectiveCommunity,
              newDevice: !isRemembered,
              emailSent: liveLoginSent,
              maskedEmail: userEmail ? maskEmail(userEmail) : null,
              message: liveLoginSent ? 'קישור כניסה נשלח לכתובת המייל הרשומה במערכת' : 'שגיאה בהנפקת הודעת הדואר'
            };
          }

          return {
            ok: true,
            owner: foundId,
            communityId: effectiveCommunity,
            newDevice: !isRemembered,
            emailSent: liveLoginSent,
            maskedEmail: userEmail ? maskEmail(userEmail) : null,
            token,
            mailPreview: mail.htmlContent
          };
        })();
      }

      const wasLoginEmailIssued = Boolean(userEmail && testMailbox.has(userEmail.toLowerCase()));

      if (input.isHttp || strictSecurity) {
        return {
          ok: true,
          owner: foundId,
          communityId: effectiveCommunity,
          newDevice: !isRemembered,
          emailSent: wasLoginEmailIssued,
          maskedEmail: userEmail ? maskEmail(userEmail) : null,
          message: wasLoginEmailIssued ? 'קישור כניסה נשלח לכתובת המייל הרשומה במערכת' : 'שגיאה בהנפקת הודעת הדואר'
        };
      }

      return {
        ok: true,
        owner: foundId,
        communityId: effectiveCommunity,
        newDevice: !isRemembered,
        emailSent: Boolean(userEmail),
        maskedEmail: userEmail ? maskEmail(userEmail) : null,
        token,
        mailPreview: mail.htmlContent
      };
    }

    case 'login': {
      const res = login(client, input.token, {
        rememberDevice: input.rememberDevice,
        deviceId: input.deviceId || client.deviceId,
        adminPassword: input.adminPassword
      });
      return {
        ok: true,
        owner: res.owner,
        communityId: res.communityId,
        periodId: res.communityId === 'other' ? 'other' : (res.communityId === 'demo' ? 'demo' : 'green-park')
      };
    }

    case 'adminSafeCleanup': {
      a.authorize(session, 'CREATE_COMMUNITY', targetCommunity);
      if (input.confirmation !== 'CONFIRM_CLEANUP_CHECKPOINT_4') {
        throw Error('CONFIRMATION_REQUIRED: Explicit confirmation token required');
      }
      resetStateToEmpty();
      return { ok: true, message: 'CLEANUP_COMPLETED', timestamp: new Date().toISOString() };
    }

    case 'adminVerify': {
      if (!client.session) throw Error('DENIED');
      a.verifyAdmin(client.session, input.password);
      return { success: true };
    }

    case 'selfRegister': {
      const isStrict = Boolean(input.isHttp || input.strictValidation || (input.phone && input.email));
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name || name.length > 80) throw Error('INVALID_PROFILE: name required');
      if (isStrict && name.length < 2) throw Error('INVALID_PROFILE: INVALID_NAME required (minimum 2 characters)');
      let phone, last4, email;
      if (isStrict) {
        phone = typeof input.phone === 'string' ? input.phone.trim() : '';
        if (!/^(?:05\d{8}|0[23489]\d{7})$/.test(phone)) throw Error('INVALID_PHONE');

        last4 = typeof input.last4 === 'string' ? input.last4.trim() : '';
        if (!/^\d{4}$/.test(last4)) throw Error('INVALID_LAST4');

        email = typeof input.email === 'string' ? input.email.trim() : '';
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Error('INVALID_EMAIL');
      } else {
        phone = typeof input.phone === 'string' && input.phone ? input.phone : '050' + Math.floor(1000000 + Math.random() * 9000000);
        last4 = typeof input.last4 === 'string' && /^\d{4}$/.test(input.last4) ? input.last4 : String(Math.floor(1000 + Math.random() * 9000));
        email = typeof input.email === 'string' && input.email ? input.email : 'demo-' + Math.floor(1000000 + Math.random() * 9000000) + '@example.invalid';
      }

      const anonymous = Boolean(input.anonymous);
      const sharedPhone = Boolean(input.sharedPhone);
      const sharedEmail = Boolean(input.sharedEmail);
      const registeringForOther = Boolean(input.registeringForOther);
      const otherConsent = Boolean(input.otherConsent);

      if (registeringForOther && !otherConsent) {
        throw Error('CONSENT_REQUIRED_FOR_OTHER');
      }

      for (const [accId, acc] of e.snapshot().accounts) {
        if (acc.profile?.phone === phone && !sharedPhone && phone !== '0000000000') {
          throw Error('DUPLICATE_PHONE');
        }
        if (acc.profile?.email && acc.profile.email.toLowerCase() === email.toLowerCase() && !sharedEmail) {
          throw Error('DUPLICATE_EMAIL');
        }
      }

      const id = 'self-' + require('node:crypto').randomUUID();
      e.createGlobalAccount(id, {
        name,
        email,
        phone,
        last4,
        anonymous,
        sharedPhone,
        sharedEmail,
        registeringForOther,
        otherConsent
      });
      e.addCommunityMembership(targetCommunity, id);
      a.provision(id, targetCommunity, 'MEMBER', true, {
        name,
        phone,
        email,
        anonymous,
        profile: { name, phone, email, anonymous }
      });

      const token = a.issueLink(id, targetCommunity);
      const hostUrl = process.env.SHAS_APP_URL || 'https://shas-karlin-pilot-rev2.onrender.com';
      const mail = message({
        email,
        token,
        baseUrl: hostUrl,
        sender: { name: 'חלוקת הש״ס', email: process.env.SHAS_MAIL_SENDER || 'sender@example.invalid' }
      });

      testMailbox.set(email.toLowerCase(), {
        to: email,
        token,
        subject: mail.subject,
        htmlContent: mail.htmlContent,
        sentAt: Date.now()
      });

      const isOpenAccessReg = (process.env.SHAS_OPEN_ACCESS === '1') || Boolean(input.openAccess);
      const isAllowedRegRecipient = isOpenAccessReg || (email && APPROVED_PILOT_RECIPIENTS.has(email.toLowerCase().trim()));
      const isDeploy = process.env.NODE_ENV === 'production' || 
                       process.env.SHAS_DEPLOY === '1' || 
                       process.env.SHAS_PILOT_MODE === 'production';
      const useLiveTransport = Boolean(activeMailTransport || (process.env.BREVO_API_KEY && email && isAllowedRegRecipient) || isDeploy);

      if (useLiveTransport) {
        return (async () => {
          let liveRegSent = false;
          if (email) {
            try {
              liveRegSent = await sendLoginLinkWithCAS({
                mail,
                recipientEmail: email,
                isOpenAccess: isOpenAccessReg,
                isAllowedRecipient: isAllowedRegRecipient,
                activeTransport: activeMailTransport,
                activeFb: activeFbClient
              });
            } catch (err) {
              console.error('[Mail] selfRegister link send error:', err.message);
              liveRegSent = false;
            }
          }

          if (input.isHttp || input.strictSecurity) {
            return {
              ok: true,
              owner: id,
              communityId: targetCommunity,
              emailSent: liveRegSent,
              maskedEmail: email ? maskEmail(email) : null,
              message: liveRegSent
                ? 'ההרשמה נקלטה בהצלחה. קישור כניסה נשלח לכתובת המייל שהוזנה'
                : 'ההרשמה נקלטה, אך לא הונפקה הודעת דואר'
            };
          }

          return {
            owner: id,
            communityId: targetCommunity,
            token,
            mailPreview: mail.htmlContent,
            phone,
            last4
          };
        })();
      }

      const wasRegEmailIssued = Boolean(email && testMailbox.has(email.toLowerCase()));

      if (input.isHttp || input.strictSecurity) {
        return {
          ok: true,
          owner: id,
          communityId: targetCommunity,
          emailSent: wasRegEmailIssued,
          maskedEmail: email ? maskEmail(email) : null,
          message: wasRegEmailIssued
            ? 'ההרשמה נקלטה בהצלחה. קישור כניסה נשלח לכתובת המייל שהוזנה'
            : 'ההרשמה נקלטה, אך לא הונפקה הודעת דואר'
        };
      }

      return {
        owner: id,
        communityId: targetCommunity,
        token,
        mailPreview: mail.htmlContent,
        phone,
        last4
      };
    }

    case 'catalog': {
      const snap = e.snapshot();
      const accountsMap = new Map(snap.accounts);
      return Object.entries(items).map(([itemId, units]) => {
        const freeCycle = e.findFirstFreeCycle(targetCommunity, targetPeriod, itemId);
        const holders = [];
        for (let cycleNum = 1; cycleNum < freeCycle; cycleNum++) {
          const ob = e.getObligation(targetCommunity, targetPeriod, itemId, cycleNum);
          if (ob && ob.actorId) {
            const acc = accountsMap.get(ob.actorId);
            const isAnon = acc?.profile?.anonymous === true;
            let name = 'החפץ בעילום שם';
            if (!isAnon && acc?.profile?.name && typeof acc.profile.name === 'string' && acc.profile.name.trim()) {
              const clean = acc.profile.name.trim().replace(/[<>]/g, '');
              if (!(/@|\.com|\.org|\.net|\.il|\d{7,}/.test(clean)) && clean.length > 0) {
                name = clean.slice(0, 50);
              }
            }
            holders.push(name);
          }
        }
        return { itemId, units, cycle: freeCycle, holders };
      });
    }
    case 'stats': {
      const st = s.publicStats(currentScope);
      return input.isHttp ? { ...st, byCycle: cycleSummary(targetCommunity, targetPeriod), finished: finishedList(targetCommunity, targetPeriod), plan: require(path.join(_base, 'reports.cjs')).studyWeeks() } : st;
    }
    case 'commit': {
      const freeCycle = e.findFirstFreeCycle(targetCommunity, targetPeriod, input.itemId);
      const inputIdem = input.idempotencyKey || ('idem-' + require('node:crypto').randomUUID());
      const res = s.create(session, { ...q, requestedCycle: input.requestedCycle || freeCycle, consentedCycle: input.consentedCycle ?? null, idempotencyKey: inputIdem });
      if (res && res.success) {
        const participant = getParticipantDetails(owner, targetCommunity);
        const assignedCycle = res.assignedCycle || input.requestedCycle || freeCycle;
        autoQueueSheetsSync(targetCommunity, targetPeriod, input.itemId, assignedCycle, participant, 'COMMITTED', 0);
        if (input.isHttp) notify('OBLIGATION_CONFIRMED', owner, targetCommunity, { tractateName: input.itemId, cycle: assignedCycle, amount: amountOf(input.itemId) }, inputIdem);
      }
      return {
        success: res.success,
        status: res.status,
        itemId: input.itemId,
        cycle: res.assignedCycle,
        suggestedCycle: res.suggestedCycle,
        record: res.record
      };
    }
    case 'create': {
      const res = s.create(session, q);
      if (res && res.success) {
        const participant = getParticipantDetails(owner, targetCommunity);
        const assignedCycle = res.assignedCycle || res.cycle || q.requestedCycle;
        autoQueueSheetsSync(targetCommunity, targetPeriod, q.itemId, assignedCycle, participant, 'COMMITTED', 0);
        if (input.isHttp) notify('OBLIGATION_CONFIRMED', owner, targetCommunity, { tractateName: q.itemId, cycle: assignedCycle, amount: amountOf(q.itemId) }, input.idempotencyKey);
      }
      return res;
    }
    case 'list': {
      try {
        return s.list(session, q);
      } catch (err) {
        if (err.message === 'UNKNOWN_SCOPE' || err.message === 'UNAUTHORIZED' || err.message === 'UNKNOWN_MEMBERSHIP') {
          return [];
        }
        throw err;
      }
    }
    case 'progress': {
      const res = s.progress(session, q);
      if (res) {
        const participant = getParticipantDetails(res.actorId || owner, targetCommunity);
        const totalUnits = typeof items[res.itemId || q.itemId] === 'number' ? items[res.itemId || q.itemId] : (items[res.itemId || q.itemId]?.length || 0);
        const learned = res.progress ? res.progress.length : 0;
        const status = (learned >= totalUnits && totalUnits > 0) ? 'COMPLETED' : 'בתהליך';
        autoQueueSheetsSync(targetCommunity, targetPeriod, res.itemId || q.itemId, res.cycleNumber || q.cycle, participant, status, learned);
      }
      return res;
    }
    case 'complete': {
      const res = s.complete(session, q);
      if (res) {
        const participant = getParticipantDetails(res.actorId || owner, targetCommunity);
        const totalUnits = typeof items[res.itemId || q.itemId] === 'number' ? items[res.itemId || q.itemId] : (items[res.itemId || q.itemId]?.length || 0);
        autoQueueSheetsSync(targetCommunity, targetPeriod, res.itemId || q.itemId, res.cycleNumber || q.cycle, participant, 'הושלם', totalUnits);
        if (input.isHttp) notify('COMPLETION_MILESTONE', res.actorId || owner, targetCommunity, { tractateName: res.itemId || q.itemId }, [targetPeriod, q.itemId, q.cycle, res.revision].join('|'));
      }
      return res;
    }
    case 'cancel': {
      const res = s.requestCancel(session, q);
      if (res) {
        const participant = getParticipantDetails(res.actorId || owner, targetCommunity);
        const learned = res.progress ? res.progress.length : 0;
        autoQueueSheetsSync(targetCommunity, targetPeriod, res.itemId || q.itemId, res.cycleNumber || q.cycle, participant, 'בוטל', learned);
      }
      return res;
    }
    case 'adminRegister': {
      const res = s.adminRegister(admin, { ...currentScope, ...input, owner: input.owner, profile: input.profile });
      auditLog.push({ action: 'ADMIN_REGISTER', actorId: owner, communityId: targetCommunity, owner: input.owner, timestamp: new Date().toISOString() });
      return res;
    }
    case 'adminCommit': {
      const res = s.adminCommit(admin, { ...q, owner: input.owner });
      if (res && res.success) {
        const participant = getParticipantDetails(input.owner, targetCommunity);
        const assignedCycle = res.assignedCycle || res.cycle || input.requestedCycle;
        autoQueueSheetsSync(targetCommunity, targetPeriod, input.itemId, assignedCycle, participant, 'COMMITTED', 0);
        if (input.isHttp) notify('OBLIGATION_CONFIRMED', input.owner, targetCommunity, { tractateName: input.itemId, cycle: assignedCycle, amount: amountOf(input.itemId) }, input.idempotencyKey);
      }
      auditLog.push({ action: 'ADMIN_COMMIT', actorId: owner, communityId: targetCommunity, owner: input.owner, itemId: input.itemId, timestamp: new Date().toISOString() });
      return res;
    }
    case 'adminProgress': {
      const res = s.adminProgress(admin, { ...q, owner: input.owner });
      if (res) {
        const participant = getParticipantDetails(res.actorId || input.owner, targetCommunity);
        const totalUnits = typeof items[res.itemId || q.itemId] === 'number' ? items[res.itemId || q.itemId] : (items[res.itemId || q.itemId]?.length || 0);
        const learned = res.progress ? res.progress.length : 0;
        const status = (learned >= totalUnits && totalUnits > 0) ? 'COMPLETED' : 'בתהליך';
        autoQueueSheetsSync(targetCommunity, targetPeriod, res.itemId || q.itemId, res.cycleNumber || q.cycle, participant, status, learned);
      }
      auditLog.push({ action: 'ADMIN_PROGRESS', actorId: owner, communityId: targetCommunity, owner: input.owner, itemId: input.itemId, timestamp: new Date().toISOString() });
      return res;
    }
    case 'transfer':
    case 'adminTransfer': {
      const res = s.adminTransfer(admin, { ...q, owner: input.owner || owner, target: input.target });
      if (res) {
        const newParticipant = getParticipantDetails(res.actorId || input.target, targetCommunity);
        const learned = res.progress ? res.progress.length : 0;
        const status = res.status === 'COMPLETED' ? 'הושלם' : (learned > 0 ? 'בתהליך' : 'נלקח');
        autoQueueSheetsSync(targetCommunity, targetPeriod, res.itemId || q.itemId, res.cycleNumber || q.cycle, newParticipant, status, learned);
      }
      auditLog.push({ action: 'ADMIN_TRANSFER', actorId: owner, communityId: targetCommunity, owner: input.owner || owner, target: input.target, timestamp: new Date().toISOString() });
      return res;
    }
    // הגבאי מסיים במקום הלומד, למשל לומד בלי מייל שלא יכול להיכנס בעצמו
    case 'adminComplete': {
      a.authorize(session, 'UPDATE_MEMBER', targetCommunity, input.owner);
      const res = e.complete(targetCommunity, targetPeriod, q.itemId, q.cycle, input.owner, input.revision);
      autoQueueSheetsSync(targetCommunity, targetPeriod, res.itemId, res.cycleNumber, getParticipantDetails(res.actorId, targetCommunity), 'הושלם', res.progress.length);
      auditLog.push({ action: 'ADMIN_COMPLETE', actorId: owner, communityId: targetCommunity, owner: input.owner, itemId: input.itemId, timestamp: new Date().toISOString() });
      if (input.isHttp) notify('COMPLETION_MILESTONE', res.actorId, targetCommunity, { tractateName: res.itemId }, [targetPeriod, q.itemId, q.cycle, res.revision].join('|'));
      return res;
    }
    case 'adminSendSamples': {
      a.authorize(session, 'READ_MEMBER', targetCommunity);
      const me = getParticipantDetails(owner, targetCommunity);
      if (!mayMail(me.email)) throw Error('NO_ADMIN_EMAIL');
      const at = new Date().toISOString();
      if (auditLog.some(x => x.action === 'SEND_SAMPLES' && x.actorId === owner && Date.now() - Date.parse(x.timestamp) < 600000)) throw Error('SAMPLES_LIMIT');
      const { sampleMails, isShabbatOrHoliday } = require(path.join(_base, 'reports.cjs'));
      const mails = sampleMails({ name: me.name, siteUrl: siteUrl() });
      mails.forEach((m, i) => outbox.enqueue({ to: me.email, subject: 'דוגמה: ' + m.subject, htmlContent: m.htmlContent, type: 'SAMPLE', category: 'NOTIFICATIONS', priority: 'HIGH', critical: true, dedupKey: ['SAMPLE', owner, at, i].join('|') }));
      auditLog.push({ action: 'SEND_SAMPLES', actorId: owner, communityId: targetCommunity, timestamp: at });
      return { count: mails.length, maskedEmail: maskEmail(me.email), held: isShabbatOrHoliday(new Date()) };
    }
    case 'adminReopen': {
      const res = s.adminReopen(admin, { ...q, owner: input.owner });
      if (res) {
        const participant = getParticipantDetails(res.actorId || input.owner, targetCommunity);
        const learned = res.progress ? res.progress.length : 0;
        autoQueueSheetsSync(targetCommunity, targetPeriod, res.itemId || q.itemId, res.cycleNumber || q.cycle, participant, 'COMMITTED', learned);
      }
      auditLog.push({ action: 'ADMIN_REOPEN', actorId: owner, communityId: targetCommunity, owner: input.owner, itemId: input.itemId, timestamp: new Date().toISOString() });
      return res;
    }
    case 'adminList': {
      const rows = s.adminList(admin, currentScope);
      const snap = e.snapshot();
      const accountsMap = new Map(snap.accounts);
      return rows.map(r => {
        const acc = accountsMap.get(r.actorId);
        const isAnon = acc?.profile?.anonymous === true;
        const defaultLabel = acc?.managedOnly ? 'משתתף מנוהל' : 'לומד';
        let displayName = defaultLabel;
        if (acc?.profile?.name && typeof acc.profile.name === 'string' && acc.profile.name.trim()) {
          displayName = acc.profile.name.trim() + (isAnon ? ' (אנונימי לציבור)' : '');
        } else if (isAnon) {
          displayName += ' (אנונימי לציבור)';
        }
        return { ...r, displayName };
      });
    }
    case 'approve': {
      const later = [];
      for (let c = q.cycle + 1, r; input.isHttp && (r = e.getObligation(targetCommunity, targetPeriod, q.itemId, c)); c++) later.push(r);
      const res = s.approveCancel(admin, { ...q, owner: input.owner });
      for (const r of later) {
        const move = { tractateName: r.itemId, fromCycle: r.cycleNumber, toCycle: r.cycleNumber - 1 };
        const id = [targetPeriod, r.itemId, r.actorId, r.cycleNumber, r.revision].join('|');
        notify('OBLIGATION_MOVED', r.actorId, targetCommunity, move, id);
        const learnerName = getParticipantDetails(r.actorId, targetCommunity).name;
        for (const g of localGabbaim(targetCommunity)) notify('OBLIGATION_MOVED', g, targetCommunity, { ...move, forGabbai: true, learnerName }, 'gabbai|' + id);
      }
      if (res && res.cancelled) {
        const participant = getParticipantDetails(res.cancelled.actorId || input.owner, targetCommunity);
        const learned = res.cancelled.progress ? res.cancelled.progress.length : 0;
        autoQueueSheetsSync(targetCommunity, targetPeriod, res.cancelled.itemId || q.itemId, res.cancelled.cycleNumber || q.cycle, participant, 'בוטל', learned);
      }
      if (res && res.moved) {
        const movedParticipant = getParticipantDetails(res.moved.actorId, targetCommunity);
        const movedLearned = res.moved.progress ? res.moved.progress.length : 0;
        const movedStatus = res.moved.status === 'COMPLETED' ? 'הושלם' : (movedLearned > 0 ? 'בתהליך' : 'נלקח');
        autoQueueSheetsSync(targetCommunity, targetPeriod, res.moved.itemId, res.moved.cycleNumber, movedParticipant, movedStatus, movedLearned);
      }
      auditLog.push({ action: 'ADMIN_APPROVE_CANCEL', actorId: owner, communityId: targetCommunity, owner: input.owner, itemId: input.itemId, timestamp: new Date().toISOString() });
      return res;
    }
    case 'adminCreateCommunity': {
      a.authorize(session, 'CREATE_COMMUNITY', targetCommunity);
      if (!input.newCommunityId || typeof input.newCommunityId !== 'string') throw Error('INVALID_ID');
      e.createCommunity(input.newCommunityId);
      auditLog.push({
        action: 'CREATE_COMMUNITY',
        actorId: owner,
        communityId: input.newCommunityId,
        timestamp: new Date().toISOString()
      });
      return { communityId: input.newCommunityId };
    }
    case 'adminCreatePeriod': {
      a.authorize(session, 'CREATE_PERIOD', targetCommunity);
      e.createPeriod(targetCommunity, input.newPeriodId, input.status || 'OPEN');
      for (const [i, n] of Object.entries(items)) e.registerItem(targetCommunity, input.newPeriodId, i, n);
      auditLog.push({
        action: 'CREATE_PERIOD',
        actorId: owner,
        communityId: targetCommunity,
        periodId: input.newPeriodId,
        timestamp: new Date().toISOString()
      });
      return { communityId: targetCommunity, periodId: input.newPeriodId };
    }
    case 'adminSetPeriodStatus': {
      a.authorize(session, 'SET_PERIOD_STATUS', targetCommunity);
      const res = e.setPeriodStatus(targetCommunity, input.targetPeriodId || targetPeriod, input.status);
      auditLog.push({
        action: 'SET_PERIOD_STATUS',
        actorId: owner,
        communityId: targetCommunity,
        periodId: input.targetPeriodId || targetPeriod,
        status: input.status,
        timestamp: new Date().toISOString()
      });
      return res;
    }
    case 'adminSchedulePersonalReports': {
      a.authorize(session, 'READ_MEMBER', targetCommunity);
      const { schedulePersonalReports } = require(path.join(_base, 'reports.cjs'));
      const participants = e.snapshot().members
        .filter(([k]) => {
          try {
            const [c] = JSON.parse(k);
            return c === targetCommunity;
          } catch { return false; }
        })
        .map(([k]) => {
          try {
            const [c, accId] = JSON.parse(k);
            let name = null;
            let email = null;
            if (a && typeof a.getMember === 'function') {
              const m = a.getMember(accId, targetCommunity);
              if (m) {
                name = m.name || m.profile?.name;
                email = m.email || m.profile?.email;
              }
            }
            if (!email) {
              const snap = e.snapshot();
              const acc = new Map(snap.accounts).get(accId);
              if (acc?.profile) {
                name = name || acc.profile.name;
                email = acc.profile.email;
              }
            }
            return { id: accId, name: name || 'לומד יקר', email: email || null };
          } catch { return null; }
        })
        .filter(Boolean);
      const res = schedulePersonalReports({
        outbox,
        engine: e,
        auth: a,
        communityId: targetCommunity,
        periodId: input.periodId || targetPeriod,
        participantsList: participants,
        nameOf: id => publicName(id, targetCommunity),
        weekNumber: input.weekNumber || null, now: input.now || new Date(),
        baseUrl: input.baseUrl || process.env.SHAS_APP_URL || 'https://shas-karlin-pilot-rev2.onrender.com'
      });
      auditLog.push({ action: 'SCHEDULE_PERSONAL_REPORTS', actorId: owner, communityId: targetCommunity, enqueued: res.totalEnqueued, timestamp: new Date().toISOString() });
      return res;
    }
    case 'adminProcessOutboxWorker': {
      a.authorize(session, 'READ_MEMBER', targetCommunity);
      const { processOutboxWorker } = require(path.join(_base, 'reports.cjs'));
      const transport = input.transport || (input.mockBrevo ? null : async (msg) => ({ messageId: 'm-' + Date.now() }));
      const res = processOutboxWorker({
        outbox,
        mockBrevo: input.mockBrevo || null,
        transport,
        limit: input.limit || 20
      });
      auditLog.push({ action: 'PROCESS_OUTBOX_WORKER', actorId: owner, communityId: targetCommunity, processed: res.processed, timestamp: new Date().toISOString() });
      return res;
    }
    case 'adminWeeklyReport': {
      a.authorize(session, 'READ_MEMBER', targetCommunity);
      const { generateWeeklyReport } = require(path.join(_base, 'reports.cjs'));
      const rep = generateWeeklyReport({ engine: e, communityId: targetCommunity, periodId: targetPeriod, weekNumber: input.weekNumber || 1 });
      auditLog.push({ action: 'WEEKLY_REPORT', actorId: owner, communityId: targetCommunity, periodId: targetPeriod, weekNumber: input.weekNumber || null, now: input.now || new Date(), timestamp: new Date().toISOString() });
      return rep;
    }
    case 'adminExportCsv': {
      a.authorize(session, 'READ_MEMBER', targetCommunity);
      const rows = e.adminList(targetCommunity, targetPeriod);
      let csv = 'community,period,itemId,cycleNumber,actorId,status,progress,revision\n';
      for (const r of rows) {
        csv += r.communityId + ',' + r.periodId + ',' + r.itemId + ',' + r.cycleNumber + ',' + r.actorId + ',' + r.status + ',"' + (r.progress||[]).join(';') + '",' + r.revision + '\n';
      }
      auditLog.push({ action: 'EXPORT_CSV', actorId: owner, communityId: targetCommunity, periodId: targetPeriod, rowsCount: rows.length, timestamp: new Date().toISOString() });
      return { csv };
    }
    case 'adminOutboxStats': {
      a.authorize(session, 'READ_MEMBER', targetCommunity);
      const metrics = (typeof outbox.stats === 'function') ? outbox.stats() : outbox.getMetrics();
      return { ok: true, ...metrics };
    }
    case 'adminFlushOutbox': {
      a.authorize(session, 'READ_MEMBER', targetCommunity);
      const flushRes = (typeof outbox.flush === 'function') ? outbox.flush() : { flushed: 0 };
      auditLog.push({ action: 'FLUSH_OUTBOX', actorId: owner, communityId: targetCommunity, flushed: flushRes.flushed, timestamp: new Date().toISOString() });
      return flushRes;
    }
    case 'unsubscribe': {
      // מהאתר מסירים רק לפי מזהה החשבון שבקישור האישי, ולא לפי כתובת מייל של אחר
      if (input.isHttp) {
        const hit = e.snapshot().accounts.find(([id]) => id === input.account);
        if (!hit?.[1]?.profile?.email) throw Error('DENIED');
        outbox.optOut(hit[1].profile.email, 'ALL');
        return { ok: true };
      }
      const email = input.email;
      if (!email || typeof email !== 'string') throw Error('INVALID_EMAIL');
      outbox.optOut(email, input.category || 'ALL');
      return { ok: true, email };
    }
    // נתונים מלאים לגבאי: קובץ אקסל עם שמות, או גיבוי שיורד למחשב. בלי 4 ספרות, סיסמאות וקישורי כניסה.
    case 'adminExportFull': {
      a.authorize(session, 'READ_MEMBER', targetCommunity);
      const backup = input.kind === 'backup';
      const accounts = new Map(e.snapshot().accounts);
      const person = id => {
        const pr = accounts.get(id)?.profile || {};
        return { id, name: pr.name || '', phone: pr.phone || '', email: pr.email || '', anonymous: pr.anonymous === true };
      };
      const rows = e.adminList(targetCommunity, targetPeriod).map(r => {
        const who = person(r.actorId);
        const total = typeof items[r.itemId] === 'number' ? items[r.itemId] : (items[r.itemId]?.length || 0);
        return { itemId: r.itemId, cycle: r.cycleNumber, ...(backup ? { participantId: r.actorId, progress: r.progress } : {}), name: who.name, phone: who.phone, email: who.email, status: r.status, learned: r.progress.length, total };
      });
      const timestamp = new Date().toISOString();
      auditLog.push({ action: backup ? 'DOWNLOAD_BACKUP' : 'EXPORT_CSV', actorId: owner, communityId: targetCommunity, periodId: targetPeriod, rowsCount: rows.length, timestamp });
      if (!backup) return { rows };
      const participants = e.snapshot().members.map(([k]) => JSON.parse(k)).filter(([c]) => c === targetCommunity).map(([, id]) => person(id));
      return { version: 1, createdAt: timestamp, communityId: targetCommunity, periodId: targetPeriod, participants, commitments: rows, tickets: tickets.filter(t => t.communityId === targetCommunity) };
    }
    case 'adminCreateBackup': {
      a.authorize(session, 'READ_MEMBER', targetCommunity);
      const backupsDir = path.resolve(__dirname, 'backups');
      if (!fsLocal.existsSync(backupsDir)) {
        try { fsLocal.mkdirSync(backupsDir, { recursive: true }); } catch {}
      }
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupId = 'bck-' + targetCommunity + '-' + timestamp;
      const backupFileName = backupId + '.json';
      const backupPath = (!input.isHttp && input.backupPath) || path.join(backupsDir, backupFileName);
      checkpoint.save(e, backupPath, a, { outbox, auditLog, tickets });
      let isVerified = false;
      try {
        const loaded = checkpoint.load(backupPath);
        isVerified = !!(loaded && (loaded.engine || loaded.auth));
      } catch {}
      auditLog.push({
        action: 'CREATE_BACKUP',
        actorId: owner,
        communityId: targetCommunity,
        backupId,
        backupPath,
        verified: isVerified,
        timestamp: new Date().toISOString()
      });
      return { success: true, backupId, backupPath, verified: isVerified, timestamp: new Date().toISOString() };
    }
    case 'ticketSubmit': {
      const { subject, details } = input;
      if (!subject || typeof subject !== 'string' || !subject.trim()) throw Error('INVALID_TICKET');
      let actor = null, contact = {};
      try { actor = a.identity(session, targetCommunity); } catch (err) { if (!input.isHttp) throw err; }
      if (input.isHttp) {
        if (subject.length > 120 || String(details || '').length > 1500) throw Error('TICKET_TOO_LONG');
        const phone = typeof input.phone === 'string' ? input.phone.trim() : '';
        const name = typeof input.name === 'string' ? input.name.trim().slice(0, 80) : '';
        if (!actor && !e.snapshot().communities.includes(targetCommunity)) throw Error('DENIED');
        if (!actor && !/^(?:05\d{8}|0[23489]\d{7})$/.test(phone)) throw Error('INVALID_PHONE');
        // הגנה מהצפה: עד 5 פניות בשעה ללומד מחובר, ועד 20 בשעה לכל מי שלא מחובר
        const recent = tickets.filter(t => (t.actorId || null) === (actor || null) && Date.now() - Date.parse(t.createdAt) < 3600000);
        if (recent.length >= (actor ? 5 : 20)) throw Error('TICKET_LIMIT');
        contact = actor ? {} : { name, phone };
      }
      const ticketId = 'tkt-' + require('node:crypto').randomUUID().slice(0, 8);
      const t = { ticketId, communityId: targetCommunity, actorId: actor, subject: subject.trim(), details: String(details || ''), ...contact, status: 'OPEN', createdAt: new Date().toISOString() };
      tickets.push(t);
      return { success: true, ticketId };
    }
    case 'adminListTickets': {
      a.authorize(session, 'READ_MEMBER', targetCommunity);
      return tickets.filter(t => t.communityId === targetCommunity).map(t => {
        if (!input.isHttp || !t.actorId) return t;
        const who = getParticipantDetails(t.actorId, targetCommunity);
        return { ...t, name: who.name, phone: who.phone };
      });
    }
    case 'adminResolveTicket': {
      a.authorize(session, 'UPDATE_MEMBER', targetCommunity);
      const ticket = tickets.find(t => t.ticketId === input.ticketId && t.communityId === targetCommunity);
      if (!ticket) throw Error('NOT_FOUND');
      ticket.status = 'RESOLVED';
      ticket.resolvedAt = new Date().toISOString();
      ticket.resolution = input.resolution || 'טופל';
      auditLog.push({ action: 'RESOLVE_TICKET', actorId: owner, communityId: targetCommunity, timestamp: ticket.resolvedAt });
      return { success: true, ticket };
    }
    case 'getTestMailbox': {
      throw Error('DENIED: Test mailbox is an internal test interface and cannot be accessed via dispatch or HTTP');
    }
    case 'listCommunities': {
      const all = [...e.snapshot().communities];
      if (owner && session) {
        let isHeadAdmin = false;
        try {
          a.authorize(session, 'CREATE_COMMUNITY', client.communityId || communityId);
          isHeadAdmin = true;
        } catch {}
        if (isHeadAdmin) return all;
        if (a.memberCommunities) {
          const userComms = a.memberCommunities(owner);
          if (userComms && userComms.length > 0) {
            return userComms;
          }
        }
      }
      if (areDemoAccountsEnabled()) return all;
      return all.filter(c => !DEMO_COMMUNITY_IDS.has(c) && !c.startsWith("test-") && !c.startsWith("test_"));
    }
    case 'listPeriods': {
      const res = [];
      for (const [k, status] of e.snapshot().periods) {
        const [c, p] = JSON.parse(k);
        if (c === targetCommunity) res.push({ periodId: p, status });
      }
      return res;
    }
    case 'adminAuditLog': {
      a.authorize(session, 'READ_MEMBER', targetCommunity);
      return auditLog.filter(x => !x.communityId || x.communityId === targetCommunity);
    }
    default: throw Error('UNKNOWN_ACTION');
  }
}

const mutations = new Set([
  'requestLogin', 'selfRegister', 'adminCreateCommunity', 'adminCreatePeriod', 'adminSetPeriodStatus',
  'create', 'commit', 'progress', 'complete', 'cancel', 'adminRegister', 'adminCommit',
  'adminProgress', 'adminTransfer', 'adminReopen', 'adminComplete', 'adminSendSamples', 'approve', 'login', 'logout',
  'adminVerify', 'ticketSubmit', 'adminResolveTicket', 'adminSchedulePersonalReports', 'unsubscribe'
]);

// Full Snapshot & Rollback engine for all state components
function captureFullSnapshot(client) {
  return {
    engine: e.snapshot(),
    auth: a.snapshot(),
    outbox: outbox.snapshot(),
    tickets: JSON.parse(JSON.stringify(tickets)),
    auditLog: JSON.parse(JSON.stringify(auditLog)),
    testMailbox: new Map(Array.from(testMailbox.entries()).map(([k, v]) => [k, { ...v }])),
    client: client ? { owner: client.owner, session: client.session, communityId: client.communityId, deviceId: client.deviceId } : null
  };
}

function restoreFullSnapshot(snapshot, client) {
  if (!snapshot) return;
  const currentRateLimits = (a && a.getRateLimitsMap) ? a.getRateLimitsMap() : null;
  e = Engine.restore(snapshot.engine);
  a = Auth.restore(snapshot.auth);
  if (currentRateLimits && a.setRateLimitsMap) a.setRateLimitsMap(currentRateLimits);
  s = new Service(e, a);
  outbox = Outbox.restore(snapshot.outbox);
  tickets.length = 0;
  if (snapshot.tickets) tickets.push(...snapshot.tickets);
  auditLog.length = 0;
  if (snapshot.auditLog) auditLog.push(...snapshot.auditLog);
  testMailbox.clear();
  if (snapshot.testMailbox) {
    for (const [k, v] of snapshot.testMailbox.entries()) {
      testMailbox.set(k, v);
    }
  }
  if (client && snapshot.client) {
    client.owner = snapshot.client.owner;
    client.session = snapshot.client.session;
    client.communityId = snapshot.client.communityId;
    client.deviceId = snapshot.client.deviceId;
  }
}

// Global serial mutex for state-changing mutations
let mutationQueue = Promise.resolve();
function serializeMutation(fn) {
  const next = mutationQueue.then(fn, fn);
  mutationQueue = next.catch(() => {});
  return next;
}

function dispatch(action, input = {}, client = defaultClient) {
  const isDeploy = process.env.NODE_ENV === 'production' || 
                   process.env.SHAS_DEPLOY === '1' || 
                   process.env.SHAS_PILOT_MODE === 'production';

  if (mutations.has(action)) {
    // Fail closed in deployment if sync or key missing
    if (isDeploy) {
      if (process.env.SHAS_FIREBASE_SYNC !== '1' || !process.env.SHAS_PILOT_FIREBASE_KEY) {
        throw new Error('DEPLOYMENT_SYNC_REQUIRED: In deployment, SHAS_FIREBASE_SYNC=1 and SHAS_PILOT_FIREBASE_KEY are strictly required. Local-only mutations are forbidden.');
      }
    }
    const snap = captureFullSnapshot(client);
    try {
      const result = dispatchRaw(action, input, client);
      if (result && typeof result.then === "function") {
        return result.then(async (res) => {
          if (input?.isHttp) claimNotifications();
          const activeCp = getActiveCheckpointPath();
          if (activeCp) {
            checkpoint.save(e, activeCp, a, { outbox, auditLog, tickets });
          }
          return res;
        }).catch((err) => {
          restoreFullSnapshot(snap, client);
          throw err;
        });
      }
      if (input?.isHttp) claimNotifications();
      const activeCp = getActiveCheckpointPath();
      if (activeCp) {
        checkpoint.save(e, activeCp, a, { outbox, auditLog, tickets });
      }
      return result;
    } catch (err) {
      restoreFullSnapshot(snap, client);
      throw err;
    }
  }
  return dispatchRaw(action, input, client);
}

function createServer(opts = {}) {
  const options = opts;
  setReconciliationRequired(false);
  const stagingUser = opts.stagingUser !== undefined ? opts.stagingUser : process.env.SHAS_PILOT_STAGING_USER;
  const stagingPass = opts.stagingPass !== undefined ? opts.stagingPass : process.env.SHAS_PILOT_STAGING_PASSWORD;
  const openAccess = opts.openAccess !== undefined ? opts.openAccess : (process.env.SHAS_OPEN_ACCESS === '1');
  const onMutationSync = opts.onMutationSync || null;
  const http = require('node:http'), fs = require('node:fs'), crypto = require('node:crypto');

  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    
    // Staging gate (bypassed if openAccess)
    if (!openAccess) {
    if (!stagingUser || !stagingPass) {
      res.statusCode = 401;
      res.setHeader('WWW-Authenticate', 'Basic realm="Pilot Staging Area"');
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ ok: false, error: 'UNAUTHORIZED_CONFIG', message: 'Staging credentials not configured' }));
    }

    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Basic ')) {
      res.statusCode = 401;
      res.setHeader('WWW-Authenticate', 'Basic realm="Pilot Staging Area"');
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ ok: false, error: 'UNAUTHORIZED' }));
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
        return res.end(JSON.stringify({ ok: false, error: 'UNAUTHORIZED' }));
      }
    } catch {
      res.statusCode = 401;
      res.setHeader('WWW-Authenticate', 'Basic realm="Pilot Staging Area"');
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ ok: false, error: 'UNAUTHORIZED' }));
    }
    }

    const parsedPathname = (req.url || '/').split('?')[0];
    if (parsedPathname === '/healthz' || parsedPathname === '/health') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ ok: true, status: 'healthy', version: 1 }));
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && parsedPathname === '/') {
      await serializeMutation(async () => {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Content-Security-Policy', "default-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://fonts.gstatic.com; font-src 'self' https://fonts.gstatic.com data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; connect-src 'self'; frame-ancestors 'none';");
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Referrer-Policy', 'no-referrer');
        if (req.method === 'HEAD') {
          return res.end();
        }
        const fullUiPath = fs.existsSync(path.join(__dirname, 'index.html')) ? path.join(__dirname, 'index.html') : (fs.existsSync('/home/user/work/shas_site/index.html') ? '/home/user/work/shas_site/index.html' : null);
        const isHarness = typeof req.url === 'string' && req.url.includes('harness=1');
        const targetFile = (isHarness || !fullUiPath) ? path.join(__dirname, 'preview.html') : fullUiPath;
        res.end(fs.readFileSync(targetFile));
      });
      return;
    }
    if (req.method !== 'POST' || parsedPathname !== '/api') {
      res.statusCode = 404;
      return res.end();
    }
    try {
      let body = '';
      for await (const c of req) {
        body += c;
        if (body.length > 16000) throw Error('TOO_LARGE');
      }
      const { action, input } = JSON.parse(body);
      let key = (req.headers.cookie || '').match(/(?:^|; )demo_client=([a-f0-9]{64})(?:;|$)/)?.[1];
      if (!clients.has(key)) {
        key = crypto.randomBytes(32).toString('hex');
        clients.set(key, newClient());
        res.setHeader('Set-Cookie', 'demo_client=' + key + '; HttpOnly; SameSite=Strict; Path=/; Secure');
      }
      const client = clients.get(key);

      const isMutation = mutations.has(action);

      const executeRequest = async () => {
        const isDeploy = process.env.NODE_ENV === 'production' || 
                         process.env.SHAS_DEPLOY === '1' || 
                         process.env.SHAS_PILOT_MODE === 'production';

        if (reconciliationRequired && action !== 'reconcile' && action !== 'adminReconcile') {
          res.statusCode = 503;
          res.setHeader('Content-Type', 'application/json');
          return res.end(JSON.stringify({
            ok: false,
            error: 'RECONCILIATION_REQUIRED',
            message: 'System is frozen in fail-closed state pending cloud reconciliation: ' + (reconciliationReason || 'Uncertain mutation commit.')
          }));
        }

        if (action === 'reconcile' || action === 'adminReconcile') {
          if (options.openAccess) {
            const requestOrigin = req.headers.origin;
            if (requestOrigin) {
              let originHost = '';
              try { originHost = new URL(requestOrigin).host; } catch {}
              if (!originHost || originHost !== req.headers.host) {
                res.statusCode = 403;
                res.setHeader('Content-Type', 'application/json');
                return res.end(JSON.stringify({ ok: false, error: 'ORIGIN_DENIED', message: 'Cross-origin reconciliation is forbidden' }));
              }
            }
            if (!client || !client.session) {
              res.statusCode = 401;
              res.setHeader('Content-Type', 'application/json');
              return res.end(JSON.stringify({ ok: false, error: 'UNAUTHORIZED', message: 'Authentication required for reconciliation in open access mode' }));
            }
            try {
              const actor = a.authorize(client.session, 'ADMIN_RECONCILE', input.communityId || communityId, client.owner);
              auditLog.push({ at: new Date().toISOString(), actor, action: 'ADMIN_RECONCILE', communityId: input.communityId || communityId });
            } catch (authErr) {
              res.statusCode = 403;
              res.setHeader('Content-Type', 'application/json');
              return res.end(JSON.stringify({ ok: false, error: 'DENIED', message: 'Admin authorization required for reconciliation' }));
            }
          }
          if (options.reconcile) {
            try {
              const syncRes = await options.reconcile();
              res.setHeader('Content-Type', 'application/json');
              return res.end(JSON.stringify({ ok: true, data: syncRes }));
            } catch (reconErr) {
              res.statusCode = 503;
              res.setHeader('Content-Type', 'application/json');
              return res.end(JSON.stringify({ ok: false, error: 'RECONCILIATION_FAILED', message: reconErr.message }));
            }
          } else {
            setReconciliationRequired(false);
            res.setHeader('Content-Type', 'application/json');
            return res.end(JSON.stringify({ ok: true, data: { reconciled: true } }));
          }
        }

        if (isMutation && isDeploy && (!onMutationSync || process.env.SHAS_FIREBASE_SYNC !== '1' || !process.env.SHAS_PILOT_FIREBASE_KEY)) {
          res.statusCode = 503;
          res.setHeader('Content-Type', 'application/json');
          return res.end(JSON.stringify({
            ok: false,
            error: 'DEPLOYMENT_SYNC_REQUIRED',
            message: 'In deployment, SHAS_FIREBASE_SYNC=1 and SHAS_PILOT_FIREBASE_KEY are strictly required. Local-only mutations are forbidden.'
          }));
        }

        const fullSnapshot = isMutation ? captureFullSnapshot(client) : null;
        claimedNotifications = [];
        let result;
        try {
          result = await dispatch(action, { ...input, isHttp: true }, client);
        } catch (dispatchErr) {
          if (fullSnapshot) restoreFullSnapshot(fullSnapshot, client);
          res.setHeader('Content-Type', 'application/json');
          return res.end(JSON.stringify({ ok: false, error: dispatchErr.message }));
        }

        if (onMutationSync && isMutation) {
          try {
            const activeCp = getActiveCheckpointPath();
            await onMutationSync(action, activeCp);
          } catch (syncErr) {
            const isUncertain = syncErr.isUncertain ||
                                syncErr.code === 'UNCERTAIN_COMMIT' ||
                                String(syncErr.message).includes('RTDB_ETAG_MISSING') ||
                                String(syncErr.message).includes('FIREBASE_ETAG_MISSING') ||
                                String(syncErr.message).includes('RTDB_NETWORK_ERROR') ||
                                String(syncErr.message).includes('RTDB_RESPONSE_CORRUPT') ||
                                String(syncErr.message).includes('socket hang up') ||
                                String(syncErr.message).includes('UNCERTAIN');

            if (isUncertain) {
              // UNCERTAIN OUTCOME: Cloud write may have succeeded.
              // Local in-memory rollback creates split-brain.
              // Enter frozen Fail-Closed state until cloud reconciliation.
              setReconciliationRequired(true, syncErr.message);
              res.statusCode = 503;
              res.setHeader('Content-Type', 'application/json');
              return res.end(JSON.stringify({
                ok: false,
                error: 'RECONCILIATION_REQUIRED',
                message: syncErr.message
              }));
            }

            // Certain pre-commit failure (CAS 412 or local constraint): safe to rollback
            restoreFullSnapshot(fullSnapshot, client);
            const activeCp = getActiveCheckpointPath();
            if (activeCp && fsLocal.existsSync(activeCp)) {
              checkpoint.save(e, activeCp, a, { outbox, auditLog, tickets });
            }
            res.statusCode = 503;
            res.setHeader('Content-Type', 'application/json');
            return res.end(JSON.stringify({ ok: false, error: 'FIREBASE_SYNC_FAILED', message: syncErr.message }));
          }
        }

        if (result && typeof result === 'object') {
          delete result.token;
          delete result.mailPreview;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, data: result }));
        // המיילים יוצאים רק אחרי שהפעולה נשמרה, בלי לעכב את הלומד
        const toSend = claimedNotifications;
        claimedNotifications = [];
        if (toSend.length) sendClaimedNotifications(toSend).catch(err => console.error('[Mail] notifications:', err.message));
      };

      // Read Isolation: ALL requests (mutations and queries) are serialized through serializeMutation.
      await serializeMutation(executeRequest);
    } catch (e) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: false, error: e.message }));
    }
  });
}

module.exports = {
  SheetsLiveSyncAdapter,
  setSheetsAdapter,
  getSheetsAdapter,
  dispatch,
  newClient,
  getItems: () => items,
  getParticipantDetails,
  getTestMailbox: email => testMailbox.get((email || '').toLowerCase().trim()) || null,
  clearTestMailbox: () => testMailbox.clear(),
  isReconciliationRequired,
  setReconciliationRequired,
  restoreStateFromCheckpoint,
  resetStateToEmpty,
  createServer,
  areDemoAccountsEnabled,
  ensureDemoAccounts,
  sanitizeCheckpointPayload,
  getEngine: () => e,
  getAuth: () => a,
  getTickets: () => tickets,
  getAuditLog: () => auditLog,
  getOutbox: () => outbox,
  setFbClient,
  getFbClient,
  setMailTransport,
  getMailTransport
};

if (require.main === module) {
  createServer().listen(8765, '127.0.0.1', () => console.log('http://127.0.0.1:8765'));
}




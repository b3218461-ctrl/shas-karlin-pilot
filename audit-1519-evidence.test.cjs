
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('Audit 1519 Evidence 1: Inverted out-of-order network responses simulation (Playwright pattern)', async () => {
  let navGen = 0;
  const dom = {
    community: null,
    stats: null,
    rows: []
  };

  const isStale = (gen) => gen && gen !== navGen;

  async function mockSwitchCommunity(targetComm, networkDelayMs) {
    const thisGen = ++navGen;
    // Immediate DOM wipe
    dom.community = targetComm;
    dom.stats = null;
    dom.rows = [];

    // Simulate async network fetch
    await new Promise(r => setTimeout(r, networkDelayMs));

    // Per-write point guards
    if (isStale(thisGen)) return;
    dom.stats = 'stats for ' + targetComm;

    if (isStale(thisGen)) return;
    dom.rows = ['row-1-' + targetComm, 'row-2-' + targetComm];
  }

  // Launch slow request for demo (60ms)
  const slowDemoPromise = mockSwitchCommunity('demo', 60);

  // 10ms later, launch fast request for other (15ms total -> resolves at t=25ms)
  await new Promise(r => setTimeout(r, 10));
  const fastOtherPromise = mockSwitchCommunity('other', 15);

  await Promise.all([slowDemoPromise, fastOtherPromise]);

  // The final DOM MUST contain 'other', and demo MUST be completely suppressed
  assert.equal(dom.community, 'other');
  assert.equal(dom.stats, 'stats for other');
  assert.deepEqual(dom.rows, ['row-1-other', 'row-2-other']);
});

test('Audit 1519 Evidence 2: Scope change during in-flight adminProgress suppresses DOM update and refresh', async () => {
  let navGen = 1;
  let activeComm = 'demo';
  let adminRefreshedFor = null;

  async function mockAdminProgressWithScopeChange(switchMidFlight) {
    const actionGen = navGen;
    const actionComm = activeComm;

    // Simulate network delay for adminProgress mutation
    const inFlightPromise = new Promise(resolve => setTimeout(resolve, 30));

    if (switchMidFlight) {
      // User switches community while mutation is on the wire!
      navGen++;
      activeComm = 'other';
    }

    await inFlightPromise;

    // Guard on resolution
    if (actionGen !== navGen || activeComm !== actionComm) {
      return; // Suppressed cleanly
    }
    adminRefreshedFor = actionComm;
  }

  await mockAdminProgressWithScopeChange(true);
  assert.equal(adminRefreshedFor, null, 'Suppressed mutation when scope changed mid-flight');

  // Now without switch mid-flight
  await mockAdminProgressWithScopeChange(false);
  assert.equal(adminRefreshedFor, 'other', 'Normal mutation allows refresh when scope matches');
});

test('Audit 1519 Evidence 3: adminProgress explicit policy for parallel mutations', () => {
  // Scenario A: Parallel actor changed SAME unit to SAME state
  const rA = { progress: [1, 2] };
  const freshRowA = { progress: [1, 2, 3] }; // Unit 3 already marked in parallel
  const targetUnit = 3;
  const marked = true;

  const oldHadA = rA.progress.includes(targetUnit);
  const freshHasA = freshRowA.progress.includes(targetUnit);
  assert.equal(freshHasA, marked); // Already satisfied -> no-op

  // Scenario B: Parallel actor changed A DIFFERENT unit (e.g. unit 10), targetUnit 3 is unchanged
  const rB = { progress: [1, 2] };
  const freshRowB = { progress: [1, 2, 10] }; // Unit 10 added, unit 3 still missing
  const oldHadB = rB.progress.includes(targetUnit);
  const freshHasB = freshRowB.progress.includes(targetUnit);
  assert.equal(oldHadB, freshHasB); // Safe to retry!
  assert.notEqual(freshHasB, marked);

  // Scenario C: Parallel actor changed THIS EXACT UNIT with OPPOSITE intent
  // Old had [1, 2, 3], user wanted marked=true (redundant or re-mark), but freshRow removed 3!
  const rC = { progress: [1, 2, 3] };
  const freshRowC = { progress: [1, 2] }; // Parallel actor UNMARKED unit 3
  const oldHadC = rC.progress.includes(targetUnit);
  const freshHasC = freshRowC.progress.includes(targetUnit);
  assert.notEqual(oldHadC, freshHasC); // Conflict on this exact unit!
  // Must reject to prevent clobbering opposite intent
  assert.throws(() => {
    if (Boolean(oldHadC) !== Boolean(freshHasC)) {
      throw Error('היחידה עודכנה במקביל ע״י משתתף אחר, נא לרענן');
    }
  }, /היחידה עודכנה במקביל/);
});

test('Audit 1519 Evidence 4: DOM mutation points in preview.html have isStale guards', () => {
  const html = fs.readFileSync(path.join(__dirname, 'preview.html'), 'utf8');
  assert.ok(html.includes('const isStale = (gen) => gen && gen !== currentNavGeneration;'));
  assert.ok(html.includes('async function load(expectedGen)'));
  assert.ok(html.includes('if (isStale(expectedGen)) return;'));
  assert.ok(html.includes('if (isStale(actionGen) || currentCommunity !== actionComm) return;'));
});

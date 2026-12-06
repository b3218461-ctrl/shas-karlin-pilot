const test = require('node:test');
const assert = require('node:assert/strict');
const catalog = require('./catalog.cjs');
const {
  mountRegistration,
  toGematria,
  unitToDaf,
  dafToUnit,
  filterCatalog,
  createPageGridState,
  SaveStatusTracker,
  PersonalArea,
  AdminReports
} = require('./ui.cjs');

test('Stage C: 1. Gematria and Daf conversion (Daf 2 anchor, special ט״ו / ט״ז, unit round-trip)', () => {
  assert.equal(toGematria(1), 'א׳');
  assert.equal(toGematria(2), 'ב׳');
  assert.equal(toGematria(14), 'י״ד');
  assert.equal(toGematria(15), 'ט״ו');
  assert.equal(toGematria(16), 'ט״ז');
  assert.equal(toGematria(63), 'ס״ג');
  assert.equal(toGematria(156), 'קנ״ו');

  // unit 1 is daf 2
  const d1 = unitToDaf(1);
  assert.equal(d1.unit, 1);
  assert.equal(d1.dafNumber, 2);
  assert.equal(d1.hebrew, 'ב׳');
  assert.equal(d1.label, 'דף ב׳');

  // unit 14 is daf 15 (ט"ו)
  const d14 = unitToDaf(14);
  assert.equal(d14.dafNumber, 15);
  assert.equal(d14.hebrew, 'ט״ו');
  assert.equal(d14.label, 'דף ט״ו');

  // dafToUnit round-trip
  assert.equal(dafToUnit(2), 1);
  assert.equal(dafToUnit(15), 14);
  assert.equal(dafToUnit(64), 63);

  assert.throws(() => unitToDaf(0), /INVALID_UNIT/);
  assert.throws(() => unitToDaf(-5), /INVALID_UNIT/);
  assert.throws(() => dafToUnit(1), /INVALID_DAF/);
});

test('Stage C: 2. Catalog filtering and search (query, unit bounds, cycle)', () => {
  const sample = [
    { itemId: 'ברכות', units: 63, cycle: 1 },
    { itemId: 'שבת', units: 156, cycle: 1 },
    { itemId: 'עירובין', units: 104, cycle: 2 },
    { itemId: 'פסחים', units: 120, cycle: 1 }
  ];

  // query search
  const qRes = filterCatalog(sample, { query: 'בת' });
  assert.equal(qRes.length, 1);
  assert.equal(qRes[0].itemId, 'שבת');

  // unit bounds
  const bounded = filterCatalog(sample, { minUnits: 100, maxUnits: 130 });
  assert.equal(bounded.length, 2);
  assert.deepEqual(bounded.map(b => b.itemId), ['עירובין', 'פסחים']);

  // cycle filter
  const cycle2 = filterCatalog(sample, { cycle: 2 });
  assert.equal(cycle2.length, 1);
  assert.equal(cycle2[0].itemId, 'עירובין');

  // works with raw catalog.cjs array format [name, units]
  const fromRaw = filterCatalog(catalog, { query: 'בבא' });
  assert.equal(fromRaw.length, 3);
  assert.deepEqual(fromRaw.map(r => r[0]), ['בבא קמא', 'בבא מציעא', 'בבא בתרא']);
});

test('Stage C: 3. Page grid state: toggling, ranges, and stats', () => {
  const grid = createPageGridState({ units: 63, progress: [1, 2, 3] });
  let stats = grid.getStats();
  assert.equal(stats.totalUnits, 63);
  assert.equal(stats.markedCount, 3);
  assert.equal(stats.remainingCount, 60);
  assert.equal(stats.percentage, 5); // 3/63 = 4.76% -> 5%
  assert.equal(stats.isCompleted, false);

  // toggle unit off and on
  grid.toggleUnit(2);
  assert.deepEqual(grid.getProgress(), [1, 3]);
  grid.toggleUnit(2);
  assert.deepEqual(grid.getProgress(), [1, 2, 3]);

  // mark range
  grid.markRange(4, 10, true);
  assert.equal(grid.getStats().markedCount, 10);
  assert.equal(grid.getProgress().length, 10);

  // unmark range
  grid.markRange(1, 5, false);
  assert.deepEqual(grid.getProgress(), [6, 7, 8, 9, 10]);

  // mark until
  grid.markUntil(10);
  assert.deepEqual(grid.getProgress(), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  // full completion
  grid.markUntil(63);
  stats = grid.getStats();
  assert.equal(stats.markedCount, 63);
  assert.equal(stats.percentage, 100);
  assert.equal(stats.isCompleted, true);

  // getPages structure
  const pages = grid.getPages();
  assert.equal(pages.length, 63);
  assert.equal(pages[0].unit, 1);
  assert.equal(pages[0].dafNumber, 2);
  assert.equal(pages[0].dafLabel, 'דף ב׳');
  assert.equal(pages[0].isMarked, true);

  // invalid bounds
  assert.throws(() => grid.toggleUnit(0), /INVALID_UNIT/);
  assert.throws(() => grid.toggleUnit(64), /INVALID_UNIT/);
  assert.throws(() => grid.markRange(10, 5), /INVALID_RANGE/);
});

test('Stage C: 4. Real save status tracking and offline queueing (clause 43)', async () => {
  const tracker = new SaveStatusTracker();
  assert.equal(tracker.getStatus(), 'SAVED');
  assert.equal(tracker.getStatusText(), 'נשמר');

  const transitions = [];
  tracker.subscribe((status, text, pending) => {
    transitions.push({ status, text, pending });
  });

  // Successful save
  let callCount = 0;
  const successfulSave = async (data) => {
    callCount++;
    return { ok: true, data };
  };

  const r1 = await tracker.executeSave(successfulSave, { daf: 5 });
  assert.equal(r1.success, true);
  assert.equal(tracker.getStatus(), 'SAVED');
  assert.equal(tracker.getPendingCount(), 0);

  // Failed save (network error/offline)
  let failMode = true;
  const failingSave = async (data) => {
    if (failMode) throw Error('NETWORK_TIMEOUT');
    return { ok: true, data };
  };

  const r2 = await tracker.executeSave(failingSave, { daf: 6 });
  assert.equal(r2.success, false);
  assert.equal(r2.queued, true);
  assert.equal(tracker.getStatus(), 'OFFLINE');
  assert.equal(tracker.getStatusText(), 'ממתין לחיבור / לא נשמר');
  assert.equal(tracker.getPendingCount(), 1);

  // Another failing save adds to queue
  const r3 = await tracker.executeSave(failingSave, { daf: 7 });
  assert.equal(r3.success, false);
  assert.equal(tracker.getPendingCount(), 2);

  // Retry when still offline
  const retryFail = await tracker.retryPending();
  assert.equal(retryFail.flushed, 0);
  assert.equal(retryFail.failed, 2);
  assert.equal(tracker.getPendingCount(), 2);
  assert.equal(tracker.getStatus(), 'OFFLINE');

  // Network recovered: retryPending flushes
  failMode = false;
  const retrySuccess = await tracker.retryPending();
  assert.equal(retrySuccess.flushed, 2);
  assert.equal(retrySuccess.failed, 0);
  assert.equal(retrySuccess.remaining, 0);
  assert.equal(tracker.getPendingCount(), 0);
  assert.equal(tracker.getStatus(), 'SAVED');
  assert.equal(tracker.getStatusText(), 'נשמר');

  // Verify transition events were fired
  assert(transitions.some(t => t.status === 'SAVING'));
  assert(transitions.some(t => t.status === 'OFFLINE'));
  assert(transitions.some(t => t.status === 'SAVED'));
});

test('Stage C: 5. Personal Area management and user statistics', () => {
  const personal = new PersonalArea();
  const catMap = new Map([
    ['ברכות', 63],
    ['שבת', 156]
  ]);

  personal.setObligations([
    { itemId: 'ברכות', cycleNumber: 1, progress: [1, 2, 3], status: 'ACTIVE' },
    { itemId: 'שבת', cycleNumber: 1, progress: Array.from({ length: 156 }, (_, i) => i + 1), status: 'COMPLETED' }
  ]);

  const obligations = personal.getObligations();
  assert.equal(obligations.length, 2);

  const stats = personal.getStats(catMap);
  assert.equal(stats.totalCommitted, 2);
  assert.equal(stats.completedCount, 1);
  assert.equal(stats.learnedUnits, 159); // 3 + 156
  assert.equal(stats.totalUnits, 219); // 63 + 156
  assert.equal(stats.percentage, 73); // 159/219 = 72.6% -> 73%
});

test('Stage C: 6. Admin reports, filters, and tractate breakdowns', () => {
  const catMap = new Map([
    ['ברכות', 63],
    ['שבת', 156],
    ['פסחים', 120]
  ]);

  const obligations = [
    { actorId: 'usr-1', itemId: 'ברכות', cycleNumber: 1, progress: [1, 2], status: 'ACTIVE' },
    { actorId: 'usr-2', itemId: 'ברכות', cycleNumber: 2, progress: [1], status: 'ACTIVE' },
    { actorId: 'usr-1', itemId: 'שבת', cycleNumber: 1, progress: [1, 2, 3], status: 'ACTIVE' },
    { actorId: 'usr-3', itemId: 'פסחים', cycleNumber: 1, progress: Array.from({ length: 120 }, (_, i) => i + 1), status: 'COMPLETED' }
  ];

  // Summarize
  const summary = AdminReports.summarize(obligations, catMap);
  assert.equal(summary.participants, 3);
  assert.equal(summary.commitments, 4);
  assert.equal(summary.completed, 1);
  assert.equal(summary.learnedUnits, 126); // 2 + 1 + 3 + 120
  assert.equal(summary.totalUnits, 402); // 63 + 63 + 156 + 120

  // Filter by participant
  const usr1List = AdminReports.filterObligations(obligations, { actorId: 'usr-1' });
  assert.equal(usr1List.length, 2);

  // Filter by status
  const completedList = AdminReports.filterObligations(obligations, { status: 'COMPLETED' });
  assert.equal(completedList.length, 1);
  assert.equal(completedList[0].itemId, 'פסחים');

  // Breakdown by tractate
  const breakdown = AdminReports.breakdownByTractate(obligations);
  assert.equal(breakdown.length, 3);
  const berachot = breakdown.find(b => b.itemId === 'ברכות');
  assert.equal(berachot.activeCycles, 2);
  assert.equal(berachot.completedCycles, 0);
  assert.equal(berachot.totalProgressUnits, 3);

  const pesachim = breakdown.find(b => b.itemId === 'פסחים');
  assert.equal(pesachim.activeCycles, 1);
  assert.equal(pesachim.completedCycles, 1);
  assert.equal(pesachim.totalProgressUnits, 120);
});

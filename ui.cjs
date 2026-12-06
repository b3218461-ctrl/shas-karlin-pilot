// Local DOM adapter and Stage C UI state components; service and session remain outside the DOM.
const { Registration } = require('./registration.cjs');

function mountRegistration(doc, { submit, preview, makeKey, scope }) {
  const item = doc.getElementById('item'), choose = doc.getElementById('choose'), send = doc.getElementById('send'), confirm = doc.getElementById('confirm'), status = doc.getElementById('status');
  const controller = new Registration(submit); let selected = false, busy = false, proposal = null;
  function controls() { choose.disabled = busy; item.disabled = busy; send.disabled = busy || !selected || proposal !== null; confirm.disabled = busy || proposal === null; confirm.hidden = proposal === null; confirm.textContent = proposal === null ? '' : 'אישור מחזור ' + proposal; }
  function reset() { selected = false; proposal = null; status.textContent = 'יש לבחור מסכת ומחזור'; controls() }
  item.addEventListener('change', reset);
  choose.addEventListener('click', async () => { if (busy) return; busy = true; controls(); try { const itemId = item.value; const requestedCycle = await preview(itemId); if (!Number.isSafeInteger(requestedCycle) || requestedCycle < 1) throw Error('INVALID_CYCLE'); controller.select({ ...scope, itemId, requestedCycle, idempotencyKey: makeKey() }); selected = true; proposal = null; status.textContent = 'המחזור שנבחר: ' + requestedCycle } catch { selected = false; proposal = null; status.textContent = 'לא ניתן לבדוק זמינות' } finally { busy = false; controls() } });
  async function commit(consent) { if (busy || !selected) return; busy = true; controls(); try { const r = await controller.submit(consent); if (r.success) { selected = false; proposal = null; status.textContent = 'ההתחייבות נשמרה במחזור ' + r.assignedCycle } else { proposal = controller.proposal; status.textContent = 'המחזור השתנה. נדרש אישור מפורש למחזור ' + proposal } } catch { status.textContent = 'השמירה לא אומתה. אפשר לנסות שוב' } finally { busy = false; controls() } }
  send.addEventListener('click', () => commit(null)); confirm.addEventListener('click', () => commit(proposal)); reset();
}

function toGematria(num) {
  if (!Number.isSafeInteger(num) || num <= 0) return '';
  const letters = [
    [400, 'ת'], [300, 'ש'], [200, 'ר'], [100, 'ק'],
    [90, 'צ'], [80, 'פ'], [70, 'ע'], [60, 'ס'],
    [50, 'נ'], [40, 'מ'], [30, 'ל'], [20, 'כ'],
    [10, 'י'], [9, 'ט'], [8, 'ח'], [7, 'ז'],
    [6, 'ו'], [5, 'ה'], [4, 'ד'], [3, 'ג'],
    [2, 'ב'], [1, 'א']
  ];
  let res = '';
  let n = num;
  while (n > 0) {
    if (n === 15) { res += 'טו'; break; }
    if (n === 16) { res += 'טז'; break; }
    for (const [val, char] of letters) {
      if (n >= val) {
        res += char;
        n -= val;
        break;
      }
    }
  }
  return res.length === 1 ? res + '׳' : res.slice(0, -1) + '״' + res.slice(-1);
}

function unitToDaf(unit) {
  if (!Number.isSafeInteger(unit) || unit < 1) throw Error('INVALID_UNIT');
  const dafNumber = unit + 1;
  const hebrew = toGematria(dafNumber);
  return {
    unit,
    dafNumber,
    hebrew,
    label: 'דף ' + hebrew
  };
}

function dafToUnit(dafNumber) {
  if (!Number.isSafeInteger(dafNumber) || dafNumber < 2) throw Error('INVALID_DAF');
  return dafNumber - 1;
}

function filterCatalog(catalog, { query = '', minUnits = 1, maxUnits = Infinity, cycle = null } = {}) {
  if (!Array.isArray(catalog)) return [];
  const q = typeof query === 'string' ? query.trim() : '';
  return catalog.filter(item => {
    const name = item.itemId || item.name || (Array.isArray(item) ? item[0] : '');
    const units = item.units || (Array.isArray(item) ? item[1] : 0);
    const itemCycle = item.cycle ?? null;

    if (q && !name.includes(q)) return false;
    if (units < minUnits || units > maxUnits) return false;
    if (cycle !== null && itemCycle !== null && itemCycle !== cycle) return false;
    return true;
  });
}

function createPageGridState({ units, progress = [] }) {
  if (!Number.isSafeInteger(units) || units < 1) throw Error('INVALID_UNITS');
  const set = new Set(Array.isArray(progress) ? progress.filter(u => Number.isSafeInteger(u) && u >= 1 && u <= units) : []);

  function getPages() {
    const pages = [];
    for (let u = 1; u <= units; u++) {
      pages.push({
        unit: u,
        dafNumber: u + 1,
        dafLabel: 'דף ' + toGematria(u + 1),
        isMarked: set.has(u)
      });
    }
    return pages;
  }

  function getStats() {
    const markedCount = set.size;
    const percentage = units > 0 ? Math.round((markedCount / units) * 100) : 0;
    const isCompleted = markedCount === units;
    return {
      totalUnits: units,
      markedCount,
      remainingCount: units - markedCount,
      percentage,
      isCompleted
    };
  }

  function toggleUnit(u) {
    if (!Number.isSafeInteger(u) || u < 1 || u > units) throw Error('INVALID_UNIT');
    if (set.has(u)) set.delete(u);
    else set.add(u);
    return getProgress();
  }

  function markRange(from, to, marked = true) {
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from || to > units) {
      throw Error('INVALID_RANGE');
    }
    for (let j = from; j <= to; j++) {
      if (marked) set.add(j);
      else set.delete(j);
    }
    return getProgress();
  }

  function markUntil(to) {
    return markRange(1, to, true);
  }

  function getProgress() {
    return [...set].sort((a, b) => a - b);
  }

  return {
    getPages,
    getStats,
    toggleUnit,
    markRange,
    markUntil,
    getProgress
  };
}

class SaveStatusTracker {
  #status = 'SAVED';
  #pendingQueue = [];
  #listeners = new Set();

  getStatus() {
    return this.#status;
  }

  getStatusText() {
    switch (this.#status) {
      case 'SAVING': return 'שומר...';
      case 'SAVED': return 'נשמר';
      case 'OFFLINE': return 'ממתין לחיבור / לא נשמר';
      default: return '';
    }
  }

  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify() {
    for (const listener of this.#listeners) {
      try { listener(this.#status, this.getStatusText(), this.#pendingQueue.length); } catch {}
    }
  }

  async executeSave(saveFn, payload) {
    this.#status = 'SAVING';
    this.#notify();
    try {
      const result = await saveFn(payload);
      this.#status = 'SAVED';
      this.#notify();
      return { success: true, result };
    } catch (err) {
      this.#status = 'OFFLINE';
      this.#pendingQueue.push({ saveFn, payload, queuedAt: Date.now() });
      this.#notify();
      return { success: false, error: err.message, queued: true };
    }
  }

  getPendingCount() {
    return this.#pendingQueue.length;
  }

  async retryPending() {
    if (this.#pendingQueue.length === 0) return { flushed: 0, failed: 0 };
    this.#status = 'SAVING';
    this.#notify();
    const remaining = [];
    let flushed = 0, failed = 0;
    while (this.#pendingQueue.length > 0) {
      const item = this.#pendingQueue.shift();
      try {
        await item.saveFn(item.payload);
        flushed++;
      } catch (err) {
        failed++;
        remaining.push(item);
      }
    }
    this.#pendingQueue = remaining;
    this.#status = remaining.length === 0 ? 'SAVED' : 'OFFLINE';
    this.#notify();
    return { flushed, failed, remaining: remaining.length };
  }
}

class PersonalArea {
  #obligations = [];

  setObligations(list) {
    this.#obligations = Array.isArray(list) ? structuredClone(list) : [];
  }

  getObligations() {
    return structuredClone(this.#obligations);
  }

  getStats(catalogMap = new Map()) {
    let totalCommitted = this.#obligations.length;
    let completedCount = 0;
    let learnedUnits = 0;
    let totalUnits = 0;

    for (const ob of this.#obligations) {
      const units = catalogMap.get(ob.itemId) || ob.units || 1;
      totalUnits += units;
      learnedUnits += ob.progress ? ob.progress.length : 0;
      if (ob.status === 'COMPLETED') completedCount++;
    }

    const percentage = totalUnits > 0 ? Math.round((learnedUnits / totalUnits) * 100) : 0;
    return {
      totalCommitted,
      completedCount,
      learnedUnits,
      totalUnits,
      percentage
    };
  }
}

class AdminReports {
  static summarize(obligations, catalogMap = new Map()) {
    if (!Array.isArray(obligations)) return { participants: 0, commitments: 0, completed: 0, totalUnits: 0, learnedUnits: 0, percentage: 0 };
    const participants = new Set();
    let completed = 0;
    let totalUnits = 0;
    let learnedUnits = 0;

    for (const ob of obligations) {
      if (ob.actorId) participants.add(ob.actorId);
      if (ob.status === 'COMPLETED') completed++;
      learnedUnits += ob.progress ? ob.progress.length : 0;
      const u = catalogMap.get(ob.itemId) || ob.units || 0;
      totalUnits += u;
    }

    const commitments = obligations.length;
    const percentage = totalUnits > 0 ? Math.round((learnedUnits / totalUnits) * 100) : 0;

    return {
      participants: participants.size,
      commitments,
      completed,
      learnedUnits,
      totalUnits,
      percentage
    };
  }

  static filterObligations(obligations, { actorId = '', itemId = '', status = '', cycle = null } = {}) {
    if (!Array.isArray(obligations)) return [];
    return obligations.filter(ob => {
      if (actorId && !ob.actorId?.includes(actorId)) return false;
      if (itemId && !ob.itemId?.includes(itemId)) return false;
      if (status && ob.status !== status) return false;
      if (cycle !== null && ob.cycleNumber !== cycle) return false;
      return true;
    });
  }

  static breakdownByTractate(obligations) {
    if (!Array.isArray(obligations)) return [];
    const map = new Map();
    for (const ob of obligations) {
      if (!map.has(ob.itemId)) {
        map.set(ob.itemId, { itemId: ob.itemId, cycles: new Set(), completedCycles: new Set(), totalProgressUnits: 0 });
      }
      const entry = map.get(ob.itemId);
      entry.cycles.add(ob.cycleNumber);
      entry.totalProgressUnits += ob.progress ? ob.progress.length : 0;
      if (ob.status === 'COMPLETED') entry.completedCycles.add(ob.cycleNumber);
    }
    return [...map.values()].map(e => ({
      itemId: e.itemId,
      activeCycles: e.cycles.size,
      completedCycles: e.completedCycles.size,
      totalProgressUnits: e.totalProgressUnits
    }));
  }
}

module.exports = {
  mountRegistration,
  toGematria,
  unitToDaf,
  dafToUnit,
  filterCatalog,
  createPageGridState,
  SaveStatusTracker,
  PersonalArea,
  AdminReports
};

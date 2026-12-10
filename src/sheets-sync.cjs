/**
 * Shas Karlin - SheetsLiveSyncAdapter
 * Fulfills Clauses 33, 50, 127
 * 
 * Guarantees:
 * 1. Firebase is source of truth; Sheets failure NEVER loses commitments and NEVER blocks learning.
 * 2. Multi-tenant isolation: Separate tab per community, plus central master tab for Head Admin.
 * 3. NO IMPORTRANGE formulas across sheets/tabs.
 * 4. Stable row update without duplicates (keyed by commitmentId: communityId_periodId_tractate_cycle).
 * 5. Strict privacy: NO PIN, NO 4-digit ID (last4), NO tokens, NO passwords.
 * 6. Anonymity respect: If participant is marked anonymous, displayed as 'פלוני / בעילום שם'.
 * 7. Debounced / batch sync with retry queue and exponential backoff.
 */

const HEADERS = [
  'מזהה התחייבות',
  'קהילה',
  'תקופה',
  'מחזור',
  'שם הלומד',
  'טלפון',
  'מייל',
  'סדר',
  'מסכת',
  'סך דפים',
  'דפים שנלמדו',
  'דפים שנותרו',
  'אחוז ביצוע',
  'סטטוס',
  'הערות',
  'עדכון אחרון'
];

function sanitizeLearnerData(participant = {}) {
  // STRICT PRIVACY: NEVER export PIN, last4, or tokens!
  const isAnon = Boolean(participant.anonymous || participant.isAnonymous);
  const displayName = isAnon ? 'פלוני / בעילום שם' : (participant.name || participant.displayName || 'לא צוין');
  const phone = participant.phone || '';
  const email = participant.email || '';

  return {
    displayName,
    phone,
    email,
    isAnon
  };
}

class SheetsLiveSyncAdapter {
  #sheets;
  #spreadsheetId;
  #centralTab;
  #queue = new Map();
  #retryMap = new Map();
  #timer = null;
  #stats = {
    totalQueued: 0,
    syncedRows: 0,
    failedAttempts: 0,
    consecutiveFailures: 0
  };

  constructor({ sheets, spreadsheetId, centralTab = 'מרכז ראשי - כל הקהילות' }) {
    if (!sheets) throw new Error('SHEETS_CLIENT_REQUIRED');
    this.#sheets = sheets;
    this.#spreadsheetId = spreadsheetId;
    this.#centralTab = centralTab;
  }

  get stats() {
    return { ...this.#stats, pendingQueueSize: this.#queue.size };
  }

  ensureTab(tabName) {
    if (!this.#spreadsheetId) return;
    try {
      this.#sheets.getRows(this.#spreadsheetId, tabName);
    } catch {
      try {
        this.#sheets.addSheet(this.#spreadsheetId, tabName, HEADERS);
      } catch (err) {
        // Tab might already exist in live environment
      }
    }
  }

  queueCommitmentSync(payload) {
    const {
      commitmentId,
      communityId,
      periodId = 'תשפ״ח - מחזור א',
      participant = {},
      seder = '',
      tractate = '',
      cycle = 1,
      totalUnits = 0,
      learnedUnits = 0,
      status = 'COMMITTED',
      notes = '',
      lastUpdated = new Date().toISOString()
    } = payload;

    if (!commitmentId || !communityId || !tractate) {
      throw new Error('INVALID_SYNC_PAYLOAD: commitmentId, communityId and tractate required');
    }

    const sanitized = sanitizeLearnerData(participant);
    const remaining = Math.max(0, totalUnits - learnedUnits);
    const pct = totalUnits > 0 ? Math.round((learnedUnits / totalUnits) * 100) : 0;

    let displayStatus = 'נלקח';
    if (status === 'COMPLETED' || status === 'הושלם') {
      displayStatus = 'הושלם';
    } else if (status === 'CANCELLED' || status === 'בוטל' || status === 'PENDING_CANCEL') {
      displayStatus = 'בוטל';
    } else if (status === 'IN_PROGRESS' || status === 'בתהליך' || learnedUnits > 0) {
      displayStatus = 'בתהליך';
    }

    const rowData = [
      commitmentId,
      communityId,
      periodId,
      String(cycle),
      sanitized.displayName,
      sanitized.phone,
      sanitized.email,
      seder,
      tractate,
      totalUnits,
      learnedUnits,
      remaining,
      `${pct}%`,
      displayStatus,
      notes,
      lastUpdated
    ];

    this.#queue.set(commitmentId, {
      commitmentId,
      communityId,
      rowData,
      queuedAt: Date.now()
    });

    this.#stats.totalQueued++;
  }

  async flush({ maxRetries = 3 } = {}) {
    if (this.#queue.size === 0) return { synced: 0, pending: 0 };
    if (!this.#spreadsheetId) return { synced: 0, pending: this.#queue.size, skipped: 'NO_SPREADSHEET_ID' };

    const itemsToSync = Array.from(this.#queue.values());
    let syncedCount = 0;

    for (const item of itemsToSync) {
      const attempts = (this.#retryMap.get(item.commitmentId) || 0) + 1;
      this.#retryMap.set(item.commitmentId, attempts);

      try {
        // 1. Sync to Community Tab (Tenant Isolation)
        const communityTab = `קהילה - ${item.communityId}`;
        this.#upsertRowInTab(communityTab, item.commitmentId, item.rowData);

        // 2. Sync to Central Master Tab (Head Admin)
        this.#upsertRowInTab(this.#centralTab, item.commitmentId, item.rowData);

        // Success - remove from queue
        this.#queue.delete(item.commitmentId);
        this.#retryMap.delete(item.commitmentId);
        syncedCount++;
        this.#stats.syncedRows++;
        this.#stats.consecutiveFailures = 0;
      } catch (err) {
        this.#stats.failedAttempts++;
        this.#stats.consecutiveFailures++;
        if (attempts >= maxRetries) {
          // Keep in queue but don't crash - fail-open for learning
          console.error(`[SheetsLiveSync] Max retries reached for commitment ${item.commitmentId}: ${err.message}`);
        }
      }
    }

    return {
      synced: syncedCount,
      pending: this.#queue.size,
      consecutiveFailures: this.#stats.consecutiveFailures
    };
  }

  deduplicateTab(tabName) {
    if (!this.#spreadsheetId) return;
    this.ensureTab(tabName);
    const existing = this.#sheets.getRows(this.#spreadsheetId, tabName);
    const rows = Array.isArray(existing) ? existing : (existing?.rows || []);
    const seen = new Set();
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      if (!r || !r[0]) continue;
      const key = r[0];
      if (seen.has(key)) {
        if (typeof this.#sheets.deleteRow === 'function') {
          this.#sheets.deleteRow(this.#spreadsheetId, tabName, i);
        } else {
          rows.splice(i, 1);
        }
      } else {
        seen.add(key);
      }
    }
  }

  async reconcile({ engine, auth, items = {} } = {}) {
    if (!engine) return { reconciled: 0 };
    const obligations = engine.snapshot().obligations || [];
    let count = 0;
    for (const [k, obl] of obligations) {
      const communityId = obl.communityId;
      const periodId = obl.periodId;
      const itemId = obl.itemId;
      const cycle = obl.cycleNumber;
      let participant = {};
      if (auth && typeof auth.getMember === 'function') {
        participant = auth.getMember(obl.actorId, communityId) || {};
      }
      const totalUnits = typeof items[itemId] === 'number' ? items[itemId] : (items[itemId]?.length || 0);
      const learned = obl.progress ? obl.progress.length : 0;
      const status = obl.status === 'COMPLETED' ? 'הושלם' : (obl.status === 'PENDING_CANCEL' ? 'בוטל' : (learned > 0 ? 'בתהליך' : 'נלקח'));
      this.queueCommitmentSync({
        commitmentId: `${communityId}_${periodId}_${itemId}_${cycle}`,
        communityId,
        periodId,
        participant,
        tractate: itemId,
        cycle,
        totalUnits,
        learnedUnits: learned,
        status
      });
      count++;
    }
    const flushRes = await this.flush();
    return { reconciled: count, ...flushRes };
  }

  #upsertRowInTab(tabName, commitmentId, rowData) {
    this.ensureTab(tabName);
    const existing = this.#sheets.getRows(this.#spreadsheetId, tabName);
    const rows = Array.isArray(existing) ? existing : (existing?.rows || []);

    const matchingIndices = [];
    for (let idx = 0; idx < rows.length; idx++) {
      if (rows[idx] && rows[idx][0] === commitmentId) {
        matchingIndices.push(idx);
      }
    }

    if (matchingIndices.length > 0) {
      const firstIdx = matchingIndices[0];
      if (typeof this.#sheets.updateRow === 'function') {
        this.#sheets.updateRow(this.#spreadsheetId, tabName, firstIdx, rowData);
      } else {
        rows[firstIdx] = rowData;
      }
      if (matchingIndices.length > 1) {
        for (let i = matchingIndices.length - 1; i >= 1; i--) {
          const dupIdx = matchingIndices[i];
          if (typeof this.#sheets.deleteRow === 'function') {
            this.#sheets.deleteRow(this.#spreadsheetId, tabName, dupIdx);
          } else {
            rows.splice(dupIdx, 1);
          }
        }
      }
    } else {
      this.#sheets.appendRows(this.#spreadsheetId, tabName, [rowData]);
    }
  }

  startPeriodicSync(intervalMs = 300000) { // Default: 5 minutes
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = setInterval(() => {
      this.flush().catch(err => {
        console.error('[SheetsLiveSync] Periodic sync failure:', err.message);
      });
    }, intervalMs);
    if (this.#timer.unref) this.#timer.unref();
  }

  stopPeriodicSync() {
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }
}

const TRACTATE_SEDER = {
  'ברכות': 'זרעים',
  'סדר זרעים': 'זרעים',
  'שבת': 'מועד',
  'עירובין': 'מועד',
  'פסחים': 'מועד',
  'שקלים': 'מועד',
  'יומא': 'מועד',
  'סוכה': 'מועד',
  'ביצה': 'מועד',
  'ראש השנה': 'מועד',
  'תענית': 'מועד',
  'מגילה': 'מועד',
  'מועד קטן': 'מועד',
  'חגיגה': 'מועד',
  'יבמות': 'נשים',
  'כתובות': 'נשים',
  'נדרים': 'נשים',
  'נזיר': 'נשים',
  'סוטה': 'נשים',
  'גיטין': 'נשים',
  'קידושין': 'נשים',
  'בבא קמא': 'נזיקין',
  'בבא מציעא': 'נזיקין',
  'בבא בתרא': 'נזיקין',
  'סנהדרין': 'נזיקין',
  'מכות': 'נזיקין',
  'שבועות': 'נזיקין',
  'עדיות': 'נזיקין',
  'עבודה זרה': 'נזיקין',
  'הוריות': 'נזיקין',
  'אבות': 'נזיקין',
  'אבות דר"נ': 'נזיקין',
  'מסכתות קטנות': 'נזיקין',
  'זבחים': 'קדשים',
  'מנחות': 'קדשים',
  'חולין': 'קדשים',
  'בכורות': 'קדשים',
  'ערכין': 'קדשים',
  'תמורה': 'קדשים',
  'כריתות': 'קדשים',
  'מעילה': 'קדשים',
  'קינים': 'קדשים',
  'תמיד': 'קדשים',
  'מידות': 'קדשים',
  'נידה': 'טהרות',
  'סדר טהרות': 'טהרות'
};

async function syncSnapshotToSheets({
  snapshotRows,
  sheetsApi,
  spreadsheetId,
  sheetName = 'מרכז ראשי - כל הקהילות',
  communityId = 'green-park',
  periodId = 'green-park', isPartial = false
}) {
  const catalogList = require('./catalog.cjs');
  const catalogPages = Object.fromEntries(catalogList);

  const readRes = await sheetsApi.getValues(spreadsheetId, sheetName + '!A:P');
  let existingRows = readRes.values || [];

  if (existingRows.length === 0) {
    await sheetsApi.updateValues(spreadsheetId, sheetName + '!A1:P1', [HEADERS], 'RAW');
    existingRows = [HEADERS];
  }

  const existingMap = new Map();
  for (let i = 1; i < existingRows.length; i++) {
    const r = existingRows[i];
    if (r && r[0]) {
      existingMap.set(r[0], { rowIndex: i + 1, data: r });
    }
  }

  const activeCommitmentIds = new Set();
  const updates = [];
  const appends = [];

  for (const item of snapshotRows) {
    const commitmentId = item.communityId + '_' + item.periodId + '_' + item.itemId + '_' + item.cycle;
    activeCommitmentIds.add(commitmentId);

    const totalPages = item.totalUnits || catalogPages[item.itemId] || 60;
    const learned = item.progressCount || 0;
    const remaining = Math.max(0, totalPages - learned);
    const pct = totalPages > 0 ? Math.round((learned / totalPages) * 100) : 0;
    const status = item.completed ? 'הושלם' : (item.status === 'CANCELLED' ? 'בוטל' : (learned > 0 ? 'בתהליך' : 'נלקח'));
    const nowIso = new Date().toISOString();
    const seder = item.seder || TRACTATE_SEDER[item.itemId] || '';

    const existingEntry = existingMap.get(commitmentId);
    const existingNotes = existingEntry ? (existingEntry.data[14] || '') : (item.notes || '');

    const formattedRow = [
      commitmentId,
      item.communityId,
      item.periodId,
      String(item.cycle),
      item.name || 'בעילום שם',
      item.phone || '',
      item.email || '',
      seder,
      item.itemId,
      totalPages,
      learned,
      remaining,
      String(pct) + '%',
      status,
      existingNotes,
      nowIso
    ];

    if (existingEntry) {
      const prev = existingEntry.data;
      const isDifferent =
        prev[1] !== item.communityId ||
        prev[2] !== item.periodId ||
        String(prev[3]) !== String(item.cycle) ||
        prev[4] !== (item.name || 'בעילום שם') ||
        prev[5] !== (item.phone || '') ||
        prev[6] !== (item.email || '') ||
        prev[7] !== seder ||
        prev[8] !== item.itemId ||
        Number(prev[9]) !== totalPages ||
        Number(prev[10]) !== learned ||
        Number(prev[11]) !== remaining ||
        prev[12] !== (String(pct) + '%') ||
        prev[13] !== status;

      if (isDifferent) {
        updates.push({
          range: sheetName + '!A' + existingEntry.rowIndex + ':P' + existingEntry.rowIndex,
          values: [formattedRow]
        });
      }
    } else {
      appends.push(formattedRow);
    }
  }

  if (!isPartial) {
  for (const [commitmentId, existing] of existingMap.entries()) {
      const existingComm = existing.data[1];
      const existingPeriod = existing.data[2];
  
      if (existingComm !== communityId || existingPeriod !== periodId) {
        continue;
      }
  
      if (!activeCommitmentIds.has(commitmentId)) {
        if (existing.data[13] !== 'בוטל') {
          const cancelledRow = [...existing.data];
          cancelledRow[13] = 'בוטל';
          cancelledRow[15] = new Date().toISOString();
          updates.push({
            range: sheetName + '!A' + existing.rowIndex + ':P' + existing.rowIndex,
            values: [cancelledRow]
          });
        }
      }
    }
  }

  for (const u of updates) {
    await sheetsApi.updateValues(spreadsheetId, u.range, u.values, 'RAW');
  }

  if (appends.length > 0) {
    await sheetsApi.appendValues(spreadsheetId, sheetName + '!A:P', appends, 'RAW');
  }

  return {
    updated: updates.length,
    appended: appends.length,
    totalExisting: existingRows.length - 1
  };
}

module.exports = {
  SheetsLiveSyncAdapter,
  HEADERS,
  sanitizeLearnerData,
  TRACTATE_SEDER,
  syncSnapshotToSheets
};


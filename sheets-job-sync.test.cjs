const test = require('node:test');
const assert = require('node:assert/strict');

// Implementation of the exact Sync Logic used in the Contreal Sheets Sync Job
async function syncSnapshotToSheets({ snapshotRows, sheetsApi, spreadsheetId, sheetName = 'מרכז ראשי - כל הקהילות' }) {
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

  // 1. Read existing rows from Sheet
  const readRes = await sheetsApi.getValues(spreadsheetId, `${sheetName}!A:P`);
  let existingRows = readRes.values || [];

  if (existingRows.length === 0) {
    // Write headers
    await sheetsApi.updateValues(spreadsheetId, `${sheetName}!A1:P1`, [HEADERS], 'RAW');
    existingRows = [HEADERS];
  }

  // 2. Map existing rows by commitmentId (col 0)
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

  // Total pages lookup for tractates
  const TRACTATE_PAGES = { 'ברכות': 63, 'שבת': 156, 'עירובין': 104, 'פסחים': 120 };

  for (const item of snapshotRows) {
    const commitmentId = `${item.communityId}_${item.periodId}_${item.itemId}_${item.cycle}`;
    activeCommitmentIds.add(commitmentId);

    const totalPages = TRACTATE_PAGES[item.itemId] || 60;
    const learned = item.progressCount || 0;
    const remaining = Math.max(0, totalPages - learned);
    const pct = totalPages > 0 ? Math.round((learned / totalPages) * 100) : 0;
    const status = item.completed ? 'הושלם' : (learned > 0 ? 'בתהליך' : 'נלקח');
    const nowIso = new Date().toISOString();

    const formattedRow = [
      commitmentId,
      item.communityId,
      item.periodId,
      String(item.cycle),
      item.name || 'בעילום שם',
      item.phone || '',
      item.email || '',
      'זרעים',
      item.itemId,
      totalPages,
      learned,
      remaining,
      `${pct}%`,
      status,
      '',
      nowIso
    ];

    if (existingMap.has(commitmentId)) {
      const existing = existingMap.get(commitmentId);
      // Check if progress or status changed
      const prevLearned = existing.data[10];
      const prevStatus = existing.data[13];
      if (prevLearned !== learned || prevStatus !== status) {
        updates.push({
          range: `${sheetName}!A${existing.rowIndex}:P${existing.rowIndex}`,
          values: [formattedRow]
        });
      }
    } else {
      appends.push(formattedRow);
    }
  }

  // 3. Handle removed / cancelled commitments: rows that exist in sheet but are NOT in active snapshot
  for (const [commitmentId, existing] of existingMap.entries()) {
    if (!activeCommitmentIds.has(commitmentId)) {
      if (existing.data[13] !== 'בוטל') {
        const cancelledRow = [...existing.data];
        cancelledRow[13] = 'בוטל';
        cancelledRow[15] = new Date().toISOString();
        updates.push({
          range: `${sheetName}!A${existing.rowIndex}:P${existing.rowIndex}`,
          values: [cancelledRow]
        });
      }
    }
  }

  // Apply updates with RAW valueInputOption
  for (const u of updates) {
    await sheetsApi.updateValues(spreadsheetId, u.range, u.values, 'RAW');
  }

  // Apply appends with RAW valueInputOption
  if (appends.length > 0) {
    await sheetsApi.appendValues(spreadsheetId, `${sheetName}!A:P`, appends, 'RAW');
  }

  return {
    updated: updates.length,
    appended: appends.length,
    totalExisting: existingRows.length - 1
  };
}

test('Google Sheets Sync Job: Upsert with RAW, Dedup, Progress Update and Cancellation', async () => {
  // Mock Google Sheets API store
  const mockSheetStore = {
    'shas-central-prod': {
      'מרכז ראשי - כל הקהילות': []
    }
  };

  const sheetsApi = {
    async getValues(ssId, range) {
      const [sheetName] = range.split('!');
      const rows = mockSheetStore[ssId]?.[sheetName] || [];
      return { values: JSON.parse(JSON.stringify(rows)) };
    },
    async updateValues(ssId, range, values, valueInputOption) {
      assert.equal(valueInputOption, 'RAW', 'Must use RAW valueInputOption');
      const [sheetName, cellRange] = range.split('!');
      if (!mockSheetStore[ssId][sheetName]) mockSheetStore[ssId][sheetName] = [];
      const match = cellRange.match(/A([0-9]+):P([0-9]+)/);
      
      if (match) {
        const rowIdx = parseInt(match[1], 10) - 1;
        mockSheetStore[ssId][sheetName][rowIdx] = values[0];
      }
      return { updatedRows: values.length };
    },
    async appendValues(ssId, range, values, valueInputOption) {
      assert.equal(valueInputOption, 'RAW', 'Must use RAW valueInputOption');
      const [sheetName] = range.split('!');
      if (!mockSheetStore[ssId][sheetName]) mockSheetStore[ssId][sheetName] = [];
      mockSheetStore[ssId][sheetName].push(...values);
      return { appendedRows: values.length };
    }
  };

  const snapshot1 = [
    {
      communityId: 'green-park',
      periodId: 'green-park',
      itemId: 'ברכות',
      cycle: 1,
      actorId: 'user-1',
      name: 'משה כהן',
      phone: '0501234567',
      email: 'moshe@example.invalid',
      progressCount: 5,
      completed: false
    }
  ];

  // Run 1: Initial Sync
  const res1 = await syncSnapshotToSheets({
    snapshotRows: snapshot1,
    sheetsApi,
    spreadsheetId: 'shas-central-prod'
  });
  assert.equal(res1.appended, 1, 'Run 1 must append 1 row');
  assert.equal(res1.updated, 0);

  const rowsAfter1 = mockSheetStore['shas-central-prod']['מרכז ראשי - כל הקהילות'];
  
  assert.equal(rowsAfter1[1][0], 'green-park_green-park_ברכות_1');
  assert.equal(rowsAfter1[1][4], 'משה כהן');
  assert.equal(rowsAfter1[1][10], 5);
  assert.equal(rowsAfter1[1][13], 'בתהליך');

  // Run 2: Identical run 30 minutes later (NO duplicate rows!)
  const res2 = await syncSnapshotToSheets({
    snapshotRows: snapshot1,
    sheetsApi,
    spreadsheetId: 'shas-central-prod'
  });
  assert.equal(res2.appended, 0, 'Run 2 must NOT append duplicate rows');
  assert.equal(res2.updated, 0, 'Run 2 must NOT update unchanged rows');
  assert.equal(mockSheetStore['shas-central-prod']['מרכז ראשי - כל הקהילות'].length, 2, 'Still exactly 2 rows');

  // Run 3: Progress change (learner advanced from 5 to 15 pages)
  const snapshotProgress = [
    {
      ...snapshot1[0],
      progressCount: 15
    }
  ];
  const res3 = await syncSnapshotToSheets({
    snapshotRows: snapshotProgress,
    sheetsApi,
    spreadsheetId: 'shas-central-prod'
  });
  assert.equal(res3.appended, 0, 'Run 3 must NOT append');
  assert.equal(res3.updated, 1, 'Run 3 must update existing row in-place');
  assert.equal(mockSheetStore['shas-central-prod']['מרכז ראשי - כל הקהילות'].length, 2, 'Row count unchanged');
  assert.equal(mockSheetStore['shas-central-prod']['מרכז ראשי - כל הקהילות'][1][10], 15, 'Pages updated to 15');

  // Run 4: Commitment removed / cancelled from active snapshot
  const snapshotCancelled = []; // Learner transferred or cancelled
  const res4 = await syncSnapshotToSheets({
    snapshotRows: snapshotCancelled,
    sheetsApi,
    spreadsheetId: 'shas-central-prod'
  });
  assert.equal(res4.appended, 0);
  assert.equal(res4.updated, 1, 'Run 4 must mark row cancelled');
  assert.equal(mockSheetStore['shas-central-prod']['מרכז ראשי - כל הקהילות'].length, 2, 'Row preserved');
  assert.equal(mockSheetStore['shas-central-prod']['מרכז ראשי - כל הקהילות'][1][13], 'בוטל', 'Status updated to בוטל');
});

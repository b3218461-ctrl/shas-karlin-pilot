const test = require('node:test');
const assert = require('node:assert/strict');
const { syncSnapshotToSheets, HEADERS, TRACTATE_SEDER } = require('./sheets-sync.cjs');

test('Google Sheets Sync Job: Upsert with RAW, Dedup, Progress Update and Cancellation', async () => {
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
  assert.equal(rowsAfter1[1][7], 'זרעים');
  assert.equal(rowsAfter1[1][9], 63, 'Exact pages from catalog');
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
  const snapshotCancelled = [];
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

test('Google Sheets Sync Job Fixture: Multi-tenant, Historical Cycles and Manual Notes Preservation', async () => {
  // Fixture sheet with:
  // - Row 1: Headers
  // - Row 2: Another community ('other') with user notes
  // - Row 3: Historical period in green-park ('demo') with user notes
  // - Row 4: Managed active row in green-park with user manual notes
  const mockSheetStore = {
    'shas-central-prod': {
      'מרכז ראשי - כל הקהילות': [
        HEADERS,
        ['other_other_ברכות_1', 'other', 'other', '1', 'יוסף אחר', '0500000000', 'other@test', 'זרעים', 'ברכות', 63, 10, 53, '16%', 'בתהליך', 'הערה סודית לקהילה אחרת', '2026-12-01T00:00:00.000Z'],
        ['green-park_demo_שבת_1', 'green-park', 'demo', '1', 'לומד היסטורי', '0521111111', 'hist@test', 'מועד', 'שבת', 156, 156, 0, '100%', 'הושלם', 'הערה ממחזור תשפ״ד', '2026-12-01T00:00:00.000Z'],
        ['green-park_green-park_ברכות_1', 'green-park', 'green-park', '1', 'משה המקורי', '0542222222', 'orig@test', 'זרעים', 'ברכות', 63, 0, 63, '0%', 'נלקח', 'הערה ידנית של הגבאי', '2026-12-08T00:00:00.000Z']
      ]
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
      mockSheetStore[ssId][sheetName].push(...values);
      return { appendedRows: values.length };
    }
  };

  // Scenario 1: Learner transferred (name + phone changed, progress still 0) + New commitment taken
  const snapshotLive = [
    {
      communityId: 'green-park',
      periodId: 'green-park',
      itemId: 'ברכות',
      cycle: 1,
      actorId: 'user-new',
      name: 'שלמה הועבר',
      phone: '0553333333',
      email: 'new@example.invalid',
      progressCount: 0,
      completed: false
    },
    {
      communityId: 'green-park',
      periodId: 'green-park',
      itemId: 'שבת',
      cycle: 1,
      actorId: 'user-2',
      name: 'לוי חדש',
      phone: '0584444444',
      email: 'levi@example.invalid',
      progressCount: 20,
      completed: false
    }
  ];

  const res = await syncSnapshotToSheets({
    snapshotRows: snapshotLive,
    sheetsApi,
    spreadsheetId: 'shas-central-prod',
    communityId: 'green-park',
    periodId: 'green-park'
  });

  assert.equal(res.updated, 1, 'Transferred learner must trigger an update even with 0 progress');
  assert.equal(res.appended, 1, 'New commitment must be appended');

  const rows = mockSheetStore['shas-central-prod']['מרכז ראשי - כל הקהילות'];

  // Verification 1: Other community row is 100% untouched!
  assert.equal(rows[1][0], 'other_other_ברכות_1');
  assert.equal(rows[1][13], 'בתהליך', 'Other community row status must remain untouched');
  assert.equal(rows[1][14], 'הערה סודית לקהילה אחרת', 'Other community note must remain untouched');

  // Verification 2: Historical period row is 100% untouched!
  assert.equal(rows[2][0], 'green-park_demo_שבת_1');
  assert.equal(rows[2][13], 'הושלם', 'Historical row status must remain untouched');
  assert.equal(rows[2][14], 'הערה ממחזור תשפ״ד', 'Historical row note must remain untouched');

  // Verification 3: Transferred learner in green-park row was updated, but MANUAL NOTE PRESERVED!
  assert.equal(rows[3][0], 'green-park_green-park_ברכות_1');
  assert.equal(rows[3][4], 'שלמה הועבר', 'Name updated to new learner');
  assert.equal(rows[3][5], '0553333333', 'Phone updated to new learner');
  assert.equal(rows[3][7], 'זרעים', 'Exact Seder');
  assert.equal(rows[3][9], 63, 'Exact total pages from catalog');
  assert.equal(rows[3][14], 'הערה ידנית של הגבאי', 'CRITICAL: User manual notes PRESERVED intact!');

  // Verification 4: Newly appended row
  assert.equal(rows[4][0], 'green-park_green-park_שבת_1');
  assert.equal(rows[4][4], 'לוי חדש');
  assert.equal(rows[4][7], 'מועד');
  assert.equal(rows[4][9], 156, 'Shabbat exact 156 pages');
  assert.equal(rows[4][10], 20);

  // Scenario 2: Cancellation of active green-park obligation
  const snapshotCancelled = [snapshotLive[1]]; // ברכות removed
  const resCancel = await syncSnapshotToSheets({
    snapshotRows: snapshotCancelled,
    sheetsApi,
    spreadsheetId: 'shas-central-prod',
    communityId: 'green-park',
    periodId: 'green-park'
  });

  assert.equal(resCancel.updated, 1, 'Only the active green-park removed commitment marked בוטל');
  assert.equal(rows[3][13], 'בוטל', 'green-park commitment status set to בוטל');
  assert.equal(rows[3][14], 'הערה ידנית של הגבאי', 'Manual note still preserved after cancellation');

  // Crucial: other and demo are STILL untouched!
  assert.equal(rows[1][13], 'בתהליך', 'Other community STILL untouched');
  assert.equal(rows[2][13], 'הושלם', 'Demo period STILL untouched');
});

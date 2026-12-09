/**
 * jobs/sync-sheets.cjs
 * Periodic job to synchronize current commitments snapshot to Google Sheets.
 * Uses /api/runner/snapshot on the deploy server, then calls syncSnapshotToSheets.
 */
const { syncSnapshotToSheets } = require('../sheets-sync.cjs');

async function runSyncSheets(options = {}) {
  const appUrl = options.appUrl || process.env.SHAS_APP_URL || 'http://127.0.0.1:8765';
  const runnerSecret = options.runnerSecret || process.env.SHAS_RUNNER_SECRET;
  const spreadsheetId = options.spreadsheetId || process.env.SHAS_SHEETS_SPREADSHEET_ID || 'shas-central-prod';
  const sheetName = options.sheetName || process.env.SHAS_SHEETS_TAB_NAME || 'מרכז ראשי - כל הקהילות';
  const communityId = options.communityId || process.env.SHAS_COMMUNITY_ID || 'green-park';
  const periodId = options.periodId || process.env.SHAS_PERIOD_ID || 'green-park';
  let sheetsApi = options.sheetsApi || null;

  let snapshotRows = options.snapshotRows || null;

  if (!snapshotRows) {
    if (!runnerSecret) {
      throw new Error('RUNNER_SECRET_REQUIRED: SHAS_RUNNER_SECRET must be set');
    }
    const res = await fetch(`${appUrl}/api/runner/snapshot`, {
      headers: {
        'x-runner-secret': runnerSecret,
        'Authorization': `Bearer ${runnerSecret}`
      }
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`SNAPSHOT_FETCH_FAILED_${res.status}: ${errText}`);
    }
    const data = await res.json();
    snapshotRows = data.rows || [];
  }

  if (!sheetsApi) {
    if (process.env.SHAS_SHEETS_MOCK === '1' || process.env.NODE_ENV === 'test') {
      const mockStore = new Map();
      sheetsApi = {
        _store: mockStore,
        async getValues(ssId, range) {
          return { values: mockStore.get(`${ssId}!${range}`) || [] };
        },
        async updateValues(ssId, range, values, valueInputOption) {
          mockStore.set(`${ssId}!${range}`, values);
          return { updatedRows: values.length };
        },
        async appendValues(ssId, range, values, valueInputOption) {
          const key = `${ssId}!${range}`;
          const curr = mockStore.get(key) || [];
          curr.push(...values);
          mockStore.set(key, curr);
          return { appendedRows: values.length };
        }
      };
    } else {
      const token = process.env.SHAS_GOOGLE_ACCESS_TOKEN || process.env.GOOGLE_OAUTH_TOKEN;
      if (!token) {
        throw new Error('GOOGLE_SHEETS_AUTH_MISSING: SHAS_GOOGLE_ACCESS_TOKEN or credentials required in production');
      }
      sheetsApi = {
        async getValues(ssId, range) {
          const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(ssId)}/values/${encodeURIComponent(range)}`;
          const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
          if (!r.ok) throw new Error(`SHEETS_GET_FAILED_${r.status}: ${await r.text()}`);
          return await r.json();
        },
        async updateValues(ssId, range, values, valueInputOption = 'RAW') {
          const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(ssId)}/values/${encodeURIComponent(range)}?valueInputOption=${valueInputOption}`;
          const r = await fetch(url, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ values })
          });
          if (!r.ok) throw new Error(`SHEETS_UPDATE_FAILED_${r.status}: ${await r.text()}`);
          return await r.json();
        },
        async appendValues(ssId, range, values, valueInputOption = 'RAW') {
          const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(ssId)}/values/${encodeURIComponent(range)}:append?valueInputOption=${valueInputOption}`;
          const r = await fetch(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ values })
          });
          if (!r.ok) throw new Error(`SHEETS_APPEND_FAILED_${r.status}: ${await r.text()}`);
          return await r.json();
        }
      };
    }
  }

  const result = await syncSnapshotToSheets({
    snapshotRows,
    sheetsApi,
    spreadsheetId,
    sheetName,
    communityId,
    periodId
  });

  return { success: true, count: snapshotRows.length, result };
}

if (require.main === module) {
  runSyncSheets()
    .then(res => {
      console.log('[Job:SyncSheets] Success:', JSON.stringify(res));
      process.exit(0);
    })
    .catch(err => {
      console.error('[Job:SyncSheets] Failed:', err.message);
      process.exit(1);
    });
}

module.exports = { runSyncSheets };

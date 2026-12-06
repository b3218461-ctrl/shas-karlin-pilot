// Weekly report generator, spreadsheet export, and notification dispatchers.
// Local synthetic reporting; no external network.
const { message: buildMailMessage } = require('./mail.cjs');
const copy = x => structuredClone(x);
const getJerusalemDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function generateWeeklyReport({ engine, communityId, periodId, weekNumber = 1, reportDate = new Date() }) {
  if (!engine || !communityId || !periodId) throw Error('INVALID_PARAMS');
  const stats = engine.publicStats(communityId, periodId);
  const rows = engine.adminList(communityId, periodId);

  const pct = stats.committedUnits > 0
    ? Math.round((stats.learnedUnits / stats.committedUnits) * 100)
    : 0;

  const subject = `דוח שבועי - מצב חלוקת הש״ס - שבוע ${weekNumber}`;

  const htmlContent = `<div dir="rtl" lang="he" style="font-family: sans-serif; line-height: 1.6; color: #222;">
  <h2>דוח התקדמות שבועי - חלוקת הש״ס</h2>
  <p>שלום וברכה,</p>
  <p>להלן סיכום הנתונים השבועי עבור קהילה <strong>${escape(communityId)}</strong> (מחזור <strong>${escape(periodId)}</strong>):</p>
  <table border="1" cellpadding="8" cellspacing="0" style="border-collapse: collapse; width: 100%; max-width: 500px; margin: 16px 0;">
    <tr style="background-color: #f2f2f2;"><th>מדד</th><th>נתון</th></tr>
    <tr><td>מספר משתתפים פעילים</td><td>${stats.participants}</td></tr>
    <tr><td>סך התחייבויות שנלקחו</td><td>${stats.commitments}</td></tr>
    <tr><td>מסכתות שהושלמו במלואן</td><td>${stats.completed}</td></tr>
    <tr><td>דפים/יחידות שנלמדו</td><td>${stats.learnedUnits} מתוך ${stats.committedUnits}</td></tr>
    <tr><td>אחוז ביצוע כולל</td><td>${pct}%</td></tr>
  </table>
  <p>יישר כוח לכל הלומדים והמסיימים!</p>
</div>`;

  const textContent = `דוח שבועי - חלוקת הש״ס - שבוע ${weekNumber}\nקהילה: ${communityId}\nמשתתפים: ${stats.participants}\nהתחייבויות: ${stats.commitments}\nהושלמו: ${stats.completed}\nדפים שנלמדו: ${stats.learnedUnits} / ${stats.committedUnits} (${pct}%)`;

  const csvRow = [
    getJerusalemDate(reportDate),
    communityId,
    periodId,
    weekNumber,
    stats.participants,
    stats.commitments,
    stats.completed,
    stats.learnedUnits,
    stats.committedUnits,
    `${pct}%`
  ];

  return {
    stats,
    weekNumber,
    subject,
    htmlContent,
    textContent,
    csvRow
  };
}

function syncReportToSheets(sheets, spreadsheetId, reportData) {
  if (!sheets || !spreadsheetId || !reportData) throw Error('INVALID_PARAMS');
  const tabTitle = 'דוח שבועי';
  try {
    sheets.getRows(spreadsheetId, tabTitle);
  } catch {
    sheets.addSheet(spreadsheetId, tabTitle, [
      'תאריך', 'קהילה', 'תקופה', 'שבוע', 'משתתפים', 'התחייבויות', 'מסכתות שהושלמו', 'דפים שנלמדו', 'סך דפים', 'אחוז ביצוע'
    ]);
  }
  sheets.appendRows(spreadsheetId, tabTitle, [reportData.csvRow]);
  return { spreadsheetId, tabTitle, appended: true };
}

function scheduleWeeklyReport({ outbox, sheets = null, spreadsheetId = null, engine, communityId, periodId, recipientEmails, weekNumber = 1 }) {
  if (!outbox || !engine || !communityId || !periodId || !Array.isArray(recipientEmails)) {
    throw Error('INVALID_PARAMS');
  }
  const report = generateWeeklyReport({ engine, communityId, periodId, weekNumber });

  if (sheets && spreadsheetId) {
    syncReportToSheets(sheets, spreadsheetId, report);
  }

  const enqueued = [];
  for (const email of recipientEmails) {
    const res = outbox.enqueue({
      to: email,
      subject: report.subject,
      htmlContent: report.htmlContent,
      textContent: report.textContent,
      type: 'WEEKLY_REPORT',
      category: 'REPORTS',
      priority: 'LOW',
      dedupKey: `weekly-report:${communityId}:${periodId}:${weekNumber}:${email.toLowerCase()}`,
      critical: false,
      metadata: { communityId, periodId, weekNumber }
    });
    enqueued.push(res);
  }

  return { report, enqueued };
}

function sendImmediateNotification({ outbox, to, type, payload }) {
  if (!outbox || !to || !type) throw Error('INVALID_PARAMS');
  let subject = '';
  let htmlContent = '';
  let critical = false;
  let priority = 'IMMEDIATE';

  if (type === 'LOGIN_TOKEN') {
    const { token, baseUrl = 'https://shas.example.invalid' } = payload;
    const msg = buildMailMessage({ email: to, token, baseUrl, sender: { name: 'חלוקת הש״ס', email: 'shas@example.invalid' } });
    subject = msg.subject;
    htmlContent = msg.htmlContent;
    critical = true;
    priority = 'IMMEDIATE';
  } else if (type === 'OBLIGATION_CONFIRMED') {
    const { tractateName, cycle } = payload;
    subject = `אישור קבלת מסכת ${tractateName || ''} - חלוקת הש״ס`;
    htmlContent = `<div dir="rtl" lang="he"><h3>שלום וברכה,</h3><p>התקבלה התחייבותך למסכת <strong>${escape(tractateName)}</strong> (מחזור ${cycle}).</p><p>ברכת הצלחה רבה בלימוד!</p></div>`;
    priority = 'HIGH';
  } else if (type === 'COMPLETION_MILESTONE') {
    const { tractateName } = payload;
    subject = `מזל טוב על סיום מסכת ${tractateName || ''}! - חלוקת הש״ס`;
    htmlContent = `<div dir="rtl" lang="he"><h3>מזל טוב והדרן עלך!</h3><p>אשריך שזכית לסיים את מסכת <strong>${escape(tractateName)}</strong> כחלק ממפעל חלוקת הש״ס.</p><p>חילך לאורייתא!</p></div>`;
    priority = 'HIGH';
  } else {
    subject = payload.subject || 'הודעה מאתר חלוקת הש״ס';
    htmlContent = payload.htmlContent || `<div dir="rtl" lang="he"><p>${escape(payload.text || '')}</p></div>`;
    priority = payload.priority || 'NORMAL';
  }

  return outbox.enqueue({
    to,
    subject,
    htmlContent,
    type,
    category: critical ? 'AUTH' : 'NOTIFICATIONS',
    priority,
    critical,
    dedupKey: payload.dedupKey || null,
    metadata: copy(payload)
  });
}

module.exports = {
  generateWeeklyReport,
  syncReportToSheets,
  scheduleWeeklyReport,
  sendImmediateNotification,
  getJerusalemDate
};


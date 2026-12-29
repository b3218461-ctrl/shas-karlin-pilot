// Weekly report generator, personal progress reports, spreadsheet export, and notification dispatchers.
// Local synthetic reporting; no external network.
const { message: buildMailMessage, layout, mailButton } = require('./mail.cjs');
const catalogUnits = Object.fromEntries(require('./catalog.cjs'));
const isPerakim = itemId => /^(סדר .*|עדיות|אבות|אבות דר"נ)$/.test(itemId); // נמנים בפרקים ולא בדפים
const copy = x => structuredClone(x);
const getJerusalemDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function getWeekNumber(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
}

function getJerusalemDayAndHour(date = new Date()) {
  const jerusalemWeekdayStr = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'short' }).format(date);
  const dayOfWeek = WEEKDAYS[jerusalemWeekdayStr];
  const jerusalemHours = parseInt(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', hour: 'numeric', hour12: false, hourCycle: 'h23' }).format(date), 10);
  return { dayOfWeek, jerusalemHours };
}

/**
 * Checks if current time is Shabbat or Yom Tov (halachic restriction - note:10152).
 * Evaluated strictly in Asia/Jerusalem time zone across all caller environments.
 * Friday afternoon to Saturday night + 45 min buffer, and Israeli Yamim Tovim.
 */
function isShabbatOrHoliday(date = new Date()) {
  const { dayOfWeek, jerusalemHours } = getJerusalemDayAndHour(date);

  // Friday after 14:00 (winter/summer safety)
  if (dayOfWeek === 5 && jerusalemHours >= 14) return true;
  // Saturday until full nightfall (+45 min, ~20:00 winter / ~21:00 summer)
  if (dayOfWeek === 6 && jerusalemHours < 21) return true;

  // Hebrew calendar checks for Yamim Tovim in Israel
  const parts = new Intl.DateTimeFormat('en-u-ca-hebrew', {
    timeZone: 'Asia/Jerusalem',
    day: 'numeric',
    month: 'numeric'
  }).formatToParts(date);
  const hebDay = parseInt(parts.find(p => p.type === 'day').value, 10);
  const hebMonth = parts.find(p => p.type === 'month').value;

  // Erev Chag afternoon (from 14:00)
  const isErevChag = (
    (hebMonth === 'Elul' && hebDay === 29) ||    // Erev Rosh Hashana
    (hebMonth === 'Tishri' && hebDay === 9) ||   // Erev Yom Kippur
    (hebMonth === 'Tishri' && hebDay === 14) ||  // Erev Sukkot
    (hebMonth === 'Tishri' && hebDay === 21) ||  // Erev Shemini Atzeret / Simchat Torah
    (hebMonth === 'Nisan' && hebDay === 14) ||   // Erev Pesach
    (hebMonth === 'Nisan' && hebDay === 20) ||   // Erev Shvii shel Pesach
    (hebMonth === 'Sivan' && hebDay === 5)       // Erev Shavuot
  );
  if (isErevChag && jerusalemHours >= 14) return true;

  // Full Chag days (entire 24h)
  const isFullChagDay = (
    (hebMonth === 'Tishri' && hebDay === 1)      // Rosh Hashana day 1
  );
  if (isFullChagDay) return true;

  // Chag concluding days (until nightfall < 21:00)
  const isChagConclusionDay = (
    (hebMonth === 'Tishri' && hebDay === 2) ||   // Rosh Hashana day 2
    (hebMonth === 'Tishri' && hebDay === 10) ||  // Yom Kippur
    (hebMonth === 'Tishri' && hebDay === 15) ||  // Sukkot 1st day
    (hebMonth === 'Tishri' && hebDay === 22) ||  // Shemini Atzeret / Simchat Torah
    (hebMonth === 'Nisan' && hebDay === 15) ||   // Pesach 1st day
    (hebMonth === 'Nisan' && hebDay === 21) ||   // Shvii shel Pesach
    (hebMonth === 'Sivan' && hebDay === 6)       // Shavuot
  );
  if (isChagConclusionDay && jerusalemHours < 21) return true;

  return false;
}

/**
 * Checks if current time is permitted for scheduled report dispatch.
 * Winter: Saturday night (מוצ״ש) after nightfall.
 * Summer: Thursday evening (חמישי בערב).
 */
function isReportSchedulingTime(date = new Date(), season = null) {
  if (isShabbatOrHoliday(date)) return false;
  const { dayOfWeek, jerusalemHours } = getJerusalemDayAndHour(date);
  const month = date.getMonth();
  const effectiveSeason = season || ((month >= 3 && month <= 8) ? 'summer' : 'winter');

  if (effectiveSeason === 'summer') {
    // Thursday evening 19:00 - 23:00
    return dayOfWeek === 4 && jerusalemHours >= 19 && jerusalemHours <= 23;
  } else {
    // Winter: Saturday night (מוצ״ש) 21:00 - 23:59 (Decision 1719), or Sunday morning
    return (dayOfWeek === 6 && jerusalemHours >= 21) || (dayOfWeek === 0 && jerusalemHours <= 10);
  }
}

function generateWeeklyReport({ engine, communityId, periodId, weekNumber = null, reportDate = new Date() }) {
  if (!engine || !communityId || !periodId) throw Error('INVALID_PARAMS');
  const stats = engine.publicStats(communityId, periodId);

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

/**
 * Generates personal progress report tailored to an individual learner account (Clauses 6, 23, 28, 53, 54, 59, 111, 122).
 * STRICT PRIVACY: NEVER output PIN, last4, or login tokens in plain text!
 */
// שבועות הלימוד שנשארו עד היעד, חיי"ט כסלו תשפ"ח. שבוע שיש בו חג, חול המועד או פורים, וכל חודש אב, לא נספרים.
const TARGET_DATE = '2027-12-19';
const hebrewDay = new Intl.DateTimeFormat('en-u-ca-hebrew', { timeZone: 'UTC', day: 'numeric', month: 'long' });
function isRestDay(date) {
  const parts = hebrewDay.formatToParts(date);
  const day = Number(parts.find(p => p.type === 'day').value);
  const month = parts.find(p => p.type === 'month').value;
  if (month === 'Av') return true;
  if (month === 'Tishri') return day <= 2 || day === 10 || (day >= 15 && day <= 22);
  if (month === 'Nisan') return day >= 15 && day <= 21;
  if (month === 'Sivan') return day === 6;
  return (month === 'Adar' || month === 'Adar II') && (day === 14 || day === 15);
}
function studyWeeks(now = new Date(), target = TARGET_DATE) {
  const DAY = 86400000;
  const end = Date.parse(target + 'T00:00:00Z');
  const today = Date.parse(getJerusalemDate(now) + 'T00:00:00Z');
  if (today >= end) return null;
  const weekday = new Date(today).getUTCDay();
  // משישי והלאה מתחילים לספור מיום ראשון הקרוב
  let sunday = today - weekday * DAY + (weekday >= 5 ? 7 * DAY : 0);
  let weeks = 0, rest = 0;
  for (; sunday < end; sunday += 7 * DAY) {
    if (Array.from({ length: 7 }, (_, i) => new Date(sunday + i * DAY)).some(isRestDay)) rest++;
    else weeks++;
  }
  return { weeks: Math.max(1, weeks), rest, target };
}
function weeklyPaceText(itemId, remaining, plan) {
  if (!plan || remaining <= 0) return '';
  const n = Math.ceil(remaining / plan.weeks);
  const perek = isPerakim(itemId);
  return n === 1 ? (perek ? 'פרק אחד בשבוע' : 'דף אחד בשבוע') : `${n} ${perek ? 'פרקים' : 'דפים'} בשבוע`;
}

// תמונת מצב של כל הקהילה: רק מה שכבר הושג, בלי השוואה בין לומדים. שמות המסיימים מגיעים מ-nameOf, שמסתיר את מי שביקש
function communitySummary(engine, communityId, periodId, nameOf = null) {
  try {
    const rows = engine.adminList(communityId, periodId);
    const { itemCount } = engine.publicStats(communityId, periodId);
    if (!rows.length || !itemCount) return null;
    const cycles = new Map();
    for (const r of rows) {
      const c = cycles.get(r.cycleNumber) || { cycle: r.cycleNumber, assigned: 0, completed: 0 };
      c.assigned++;
      if (r.status === 'COMPLETED') c.completed++;
      cycles.set(r.cycleNumber, c);
    }
    return {
      itemCount,
      cycles: [...cycles.values()].sort((a, b) => a.cycle - b.cycle),
      learners: new Set(rows.map(r => r.actorId)).size,
      learned: rows.reduce((sum, r) => sum + (r.progress?.length || 0), 0),
      completed: rows.filter(r => r.status === 'COMPLETED').map(r => ({ itemId: r.itemId, name: nameOf ? nameOf(r.actorId) : '' }))
    };
  } catch {
    return null;
  }
}
function communityHtml(s) {
  if (!s) return '';
  const first = s.cycles[0];
  const pct = Math.round((first.assigned / s.itemCount) * 100);
  const cell = 'style="text-align: center;"';
  const anyDone = s.completed.length > 0;
  const title = id => (id.startsWith('סדר ') ? id : 'מסכת ' + id);
  return `
  <h3 style="color: #0b1a30; margin-top: 26px;">כולנו יחד:</h3>
  <p style="margin: 0 0 8px;">${s.learners === 1 ? 'לומד אחד כבר שותף' : `<strong>${s.learners}</strong> לומדים כבר שותפים`} בחלוקת הש״ס${s.learned > 0 ? `, ויחד למדנו <strong>${s.learned}</strong> דפים ופרקים` : ''}.</p>
  <div style="background-color: #e6e8ee; border-radius: 6px; height: 14px;"><div style="background-color: #d4af37; border-radius: 6px; height: 14px; width: ${pct}%;"></div></div>
  <table border="1" cellpadding="6" cellspacing="0" style="border-collapse: collapse; width: 100%; border-color: #ddd; margin: 12px 0; font-size: 15px;">
    <tr style="background-color: #0b1a30; color: #fff;"><th style="text-align: right;">מחזור</th><th>כבר נלקחו</th>${anyDone ? '<th>הושלמו</th>' : ''}<th>מחכות ללומד</th></tr>
    ${s.cycles.map(c => `<tr><td style="font-weight: bold;">${c.cycle}</td><td ${cell}>${c.assigned} מתוך ${s.itemCount}</td>${anyDone ? `<td ${cell}>${c.completed}</td>` : ''}<td ${cell}>${s.itemCount - c.assigned}</td></tr>`).join('')}
  </table>
  ${anyDone ? `<div style="background-color: #f8f3e1; border-right: 4px solid #d4af37; padding: 12px 16px; margin: 16px 0; border-radius: 4px;"><p style="margin: 0 0 6px;"><strong>הדרן עלך! יישר כוח למסיימים:</strong></p>${s.completed.slice(-10).map(x => `<p style="margin: 4px 0;"><strong>${escape(title(x.itemId))}</strong>${x.name ? ` - ${escape(x.name)}` : ''}</p>`).join('')}${s.completed.length > 10 ? `<p style="margin: 4px 0;">ועוד ${s.completed.length - 10} סיומים</p>` : ''}</div>` : ''}`;
}

function generatePersonalProgressReport({
  engine,
  auth = null,
  participantId,
  participantName = 'לומד יקר',
  participantEmail,
  communityId,
  periodId,
  weekNumber = null,
  now = new Date(),
  nameOf = null,
  baseUrl = (process.env.SHAS_APP_URL || 'https://shas-karlin-pilot-rev2.onrender.com')
}) {
  if (!engine || !participantId || !communityId || !periodId) {
    throw new Error('INVALID_PARAMS: engine, participantId, communityId and periodId required');
  }
  const resolvedWeek = (typeof weekNumber === 'number' && weekNumber > 0) ? weekNumber : getWeekNumber(now);

  // Fetch participant obligations
  let commitments = [];
  try {
    commitments = engine.listOwn(communityId, periodId, participantId) || [];
  } catch (err) {
    commitments = [];
  }

  let totalDapim = 0;
  let learnedDapim = 0;
  let completedCount = 0;

  const masechtotSummary = commitments.map(c => {
    // Total units for this tractate
    let unitsTotal = 0;
    try {
      const cat = engine.snapshot ? engine.snapshot() : null;
      // c.units is an array of boolean flags or size
      unitsTotal = Array.isArray(c.units) ? c.units.length : (c.totalUnits || catalogUnits[c.itemId] || 0);
    } catch {
      unitsTotal = c.units ? c.units.length : 0;
    }

    let learnedInMasechet = 0;
    if (Array.isArray(c.units)) {
      learnedInMasechet = c.units.filter(Boolean).length;
    } else if (c.status === 'COMPLETED') {
      learnedInMasechet = unitsTotal;
    } else if (Array.isArray(c.progress)) {
      learnedInMasechet = c.progress.length;
    }

    totalDapim += unitsTotal;
    learnedDapim += learnedInMasechet;
    if (c.status === 'COMPLETED' || (unitsTotal > 0 && learnedInMasechet >= unitsTotal)) {
      completedCount++;
    }

    const pct = unitsTotal > 0 ? Math.round((learnedInMasechet / unitsTotal) * 100) : 0;
    return {
      itemId: c.itemId,
      cycleNumber: c.cycleNumber,
      unitsTotal,
      learnedInMasechet,
      remaining: Math.max(0, unitsTotal - learnedInMasechet),
      pct,
      status: c.status
    };
  });

  const overallPct = totalDapim > 0 ? Math.round((learnedDapim / totalDapim) * 100) : 0;
  const isAllComplete = commitments.length > 0 && completedCount === commitments.length;

  // Encouragement milestone messaging (Clauses 11, 14, 46, 58, 62, 64)
  let encouragementText = '';
  if (commitments.length === 0) {
    encouragementText = 'טרם נבחרה מסכת למחזור זה. לחץ למטה לבחירת מסכת ושותפות בסיום הש״ס!';
  } else if (isAllComplete) {
    encouragementText = 'מזל טוב והדרן עלך! זכית להשלים את מלוא התחייבותך לחלוקת הש״ס!';
  } else if (overallPct >= 75) {
    encouragementText = 'קרוב לסיום! נותר מעט להשלמת הלימוד, חילך לאורייתא!';
  } else if (overallPct >= 50) {
    encouragementText = 'עברת את מחצית הדרך! המשך בלימוד בהתמדה ובשמחה!';
  } else if (learnedDapim > 0) {
    encouragementText = 'יישר כוח על ההתקדמות בלימוד! כל לימוד הוא נדבך נוסף בבניין התורה.';
  } else {
    encouragementText = 'שבוע חדש של לימוד לפנינו. הצטרף וסמן את מה שלמדת!';
  }

  // Issue single-use secure login token if auth provided
  let magicLink = `${baseUrl}/#login`;
  if (auth && typeof auth.issueLink === 'function') {
    try {
      const linkObj = auth.issueLink(participantId, communityId, {
        singleUse: true,
        expiresInSeconds: 7 * 24 * 3600 // 7 days
      });
      const linkToken = typeof linkObj === 'string' ? linkObj : linkObj?.token;
      if (linkToken) {
        magicLink = `${baseUrl}/#login=${linkToken}`;
      }
    } catch {}
  }

  // Unsubscribe link (Clause 24)
  const unsubscribeLink = `${baseUrl}/#optout?account=${encodeURIComponent(participantId)}`;

  const subject = isAllComplete
    ? `מזל טוב! דוח התקדמות אישי - חלוקת הש״ס (שבוע ${resolvedWeek})`
    : `דוח לימוד שבועי אישי - ${participantName} (שבוע ${resolvedWeek})`;

  const plan = studyWeeks(now);
  const paceRows = masechtotSummary.filter(m => m.status === 'COMMITTED' && m.remaining > 0)
    .map(m => ({ itemId: m.itemId, text: weeklyPaceText(m.itemId, m.remaining, plan) })).filter(m => m.text);
  const paceHtml = paceRows.length ? `
  <h3 style="color: #0b1a30; margin-top: 26px;">כדי לסיים ברוגע:</h3>
  ${paceRows.map(m => `<p style="margin: 4px 0;"><strong>${escape(m.itemId)}:</strong> ${m.text}</p>`).join('')}
  <p style="margin: 8px 0; color: #555;">זה הקצב עד חיי״ט כסלו תשפ״ח. שבועות של חגים, חול המועד ופורים וחודש אב לא נכללים בחשבון.</p>` : '';

  const htmlContent = `<div dir="rtl" lang="he" style="font-family: Arial, sans-serif; line-height: 1.6; color: #1a1a1a; max-width: 600px; margin: 0 auto; border: 1px solid #d4af37; border-radius: 8px; padding: 24px; background-color: #fdfdfd;">
  <div style="text-align: center; border-bottom: 2px solid #d4af37; padding-bottom: 12px; margin-bottom: 16px;">
    <h2 style="color: #0b1a30; margin: 0;">חלוקת הש״ס</h2>
    <p style="color: #666; margin: 4px 0 0;">דוח התקדמות שבועי אישי - שבוע ${resolvedWeek}</p>
  </div>
  <p>שלום וברכה <strong>${escape(participantName)}</strong>,</p>
  <div style="background-color: #f4f6fa; border-right: 4px solid #0b1a30; padding: 12px 16px; margin: 16px 0; border-radius: 4px;">
    <p style="margin: 0; font-weight: bold; color: #0b1a30;">${escape(encouragementText)}</p>
  </div>
  ${commitments.length > 0 ? `
  <h3 style="color: #0b1a30; margin-top: 20px;">מצב המסכתות שלך:</h3>
  <table border="1" cellpadding="6" cellspacing="0" style="border-collapse: collapse; width: 100%; border-color: #ddd; margin: 12px 0; font-size: 15px;">
    <tr style="background-color: #0b1a30; color: #fff;">
      <th style="text-align: right;">מסכת</th>
      <th>מחזור</th>
      <th>נלמד</th>
      <th>נותר</th>
      <th>התקדמות</th>
    </tr>
    ${masechtotSummary.map(m => `
    <tr>
      <td style="font-weight: bold;">${escape(m.itemId)}</td>
      <td style="text-align: center;">${m.cycleNumber}</td>
      <td style="text-align: center;">${m.learnedInMasechet} ${isPerakim(m.itemId) ? 'פרקים' : 'דפים'}</td>
      <td style="text-align: center;">${m.remaining}</td>
      <td style="text-align: center;">${m.status === 'COMPLETED' ? '<span style="color: #15803d; font-weight: bold;">הושלם!</span>' : m.pct + '%'}</td>
    </tr>
    `).join('')}
  </table>
  <p style="margin: 12px 0;"><strong>סך הכל:</strong> ${learnedDapim} מתוך ${totalDapim} ${!commitments.some(c => isPerakim(c.itemId)) ? 'דפים' : commitments.every(c => isPerakim(c.itemId)) ? 'פרקים' : 'דפים ופרקים'} (${overallPct}% ביצוע).</p>
  ` : ''}${paceHtml}${communityHtml(communitySummary(engine, communityId, periodId, nameOf))}
  <div style="text-align: center; margin: 28px 0;">
    <a href="${escape(magicLink)}" style="background-color: #0b1a30; color: #d4af37; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; border: 1px solid #d4af37;">כניסה מהירה לאזור האישי ועדכון הלימוד</a>
  </div>
  <hr style="border: 0; border-top: 1px solid #eee; margin: 24px 0 12px;" />
  <p style="font-size: 12px; color: #888; text-align: center; margin: 0;">
    הודעה זו נשלחה באופן מאובטח עבור חשבונך בקהילת ${escape(communityId === 'green-park' ? 'בית אהרן וישראל - גרין פארק' : communityId)}.<br />
    לניהול העדפות דיוור והסרה: <a href="${escape(unsubscribeLink)}" style="color: #666;">לחץ כאן</a>.
  </p>
</div>`;

  return {
    participantId,
    participantName,
    participantEmail,
    communityId,
    periodId,
    weekNumber,
    subject,
    htmlContent,
    summary: {
      totalDapim,
      learnedDapim,
      completedCount,
      overallPct,
      isAllComplete
    }
  };
}

/**
 * Schedules personal reports for all participants in a community/period.
 * Safely handles shared family emails (Clauses 6, 23, 28, 53, 54, 59, 111, 122).
 */
function schedulePersonalReports({
  nameOf = null,
  outbox,
  engine,
  auth = null,
  communityId,
  periodId,
  participantsList = [],
  weekNumber = null,
  now = new Date(),
  baseUrl = (process.env.SHAS_APP_URL || 'https://shas-karlin-pilot-rev2.onrender.com')
}) {
  const resolvedWeek = (typeof weekNumber === 'number' && weekNumber > 0) ? weekNumber : getWeekNumber(now);
  if (!outbox || !engine || !communityId || !periodId) {
    throw Error('INVALID_PARAMS');
  }

  // תזכורות של שבועות קודמים שנתקעו בתור לא נשלחות יחד עם התזכורת הנוכחית
  if (typeof outbox.expirePending === 'function') {
    outbox.expirePending(m => m.type === 'PERSONAL_WEEKLY_REPORT' &&
      m.metadata?.communityId === communityId && m.metadata?.periodId === periodId &&
      m.metadata?.weekNumber !== resolvedWeek);
  }

  const enqueued = [];
  const processedAccounts = new Set();

  for (const p of participantsList) {
    if (!p.id || processedAccounts.has(p.id)) continue;
    processedAccounts.add(p.id);

    if (!p.email) continue; // Skip managed/offline accounts without email

    const personalReport = generatePersonalProgressReport({
      engine,
      auth,
      participantId: p.id,
      participantName: p.name || 'לומד יקר',
      participantEmail: p.email,
      communityId,
      periodId,
      weekNumber: resolvedWeek,
      now,
      nameOf,
      baseUrl
    });

    // Dedup key per participant + period + weekNum
    const dedupKey = `personal-weekly:${communityId}:${periodId}:${p.id}:w${resolvedWeek}`;

    const res = outbox.enqueue({
      to: p.email,
      subject: personalReport.subject,
      htmlContent: personalReport.htmlContent,
      type: 'PERSONAL_WEEKLY_REPORT',
      category: 'REPORTS',
      priority: 'LOW',
      dedupKey,
      critical: false,
      metadata: {
        participantId: p.id,
        communityId,
        periodId,
        weekNumber: resolvedWeek
      }
    });

    enqueued.push(res);
  }

  return { totalEnqueued: enqueued.length, enqueued };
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

function scheduleWeeklyReport({ outbox, sheets = null, spreadsheetId = null, engine, communityId, periodId, recipientEmails, weekNumber = null, now = new Date() }) {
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

/**
 * Active worker to drain outbox with retry policy, rate limit and quota headroom protection.
 */
async function processOutboxWorker({
  outbox,
  mockBrevo = null,
  transport = null,
  limit = 20,
  quotaHeadroom = 20, // Keep at least 20 daily emails for essential login magic links!
  onMessageProcessing = null,
  onMessageDelivered = null
} = {}) {
  if (!outbox) throw new Error('OUTBOX_REQUIRED');

  if (isShabbatOrHoliday(new Date())) {
    return { processed: 0, paused: true, reason: 'SHABBAT_OR_HOLIDAY_PAUSED' };
  }

  // Check quota headroom before processing non-critical emails (both mock and live)
  const quotaChecker = mockBrevo || (transport && typeof transport.getQuotaStatus === 'function' ? transport : null);
  if (quotaChecker) {
    let quota;
    try {
      quota = await quotaChecker.getQuotaStatus();
    } catch (e) {
      quota = null;
    }
    if (!quota || quota.isUnknown) {
      return {
        processed: 0,
        paused: true,
        reason: 'QUOTA_UNKNOWN_FAIL_CLOSED'
      };
    }
    if (quota.isExceeded || (typeof quota.remaining === 'number' && quota.remaining <= quotaHeadroom)) {
      return {
        processed: 0,
        paused: true,
        reason: 'QUOTA_HEADROOM_PROTECTION',
        quota
      };
    }
  }

  return await outbox.processBatch({
    limit,
    transport,
    mockBrevo,
    onMessageProcessing,
    onMessageDelivered,
    quotaHeadroom
  });
}

const isSeder = name => /^סדר /.test(String(name || ''));
const itemTitle = name => isSeder(name) ? String(name) : 'מסכת ' + (name || '');

function noticeHtml({ siteUrl, accountId }, body) {
  const stop = siteUrl && accountId ? `<a href="${escape(siteUrl)}/#optout?account=${encodeURIComponent(accountId)}" style="color:#666;">להפסקת המיילים</a>` : '';
  return layout(body + (siteUrl ? mailButton(siteUrl, 'לאתר חלוקת הש״ס') : ''), stop);
}

// דוגמה אחת מכל סוג מייל, מתוך אותם נוסחים שנשלחים באמת
function sampleMails({ name = 'לומד לדוגמה', siteUrl = 'https://shas.example.invalid' } = {}) {
  const { Outbox } = require('./outbox.cjs');
  const outbox = new Outbox();
  const to = 'sample@example.invalid';
  const out = [];
  const login = buildMailMessage({ email: to, token: '0'.repeat(64), baseUrl: siteUrl, sender: {} });
  out.push({ kind: 'קישור כניסה', subject: login.subject, htmlContent: login.htmlContent });
  const add = (kind, type, payload) => {
    const { messageId } = sendImmediateNotification({ outbox, to, type, payload: { name, siteUrl, accountId: 'sample', dedupKey: kind, ...payload } });
    const { subject, htmlContent } = outbox.getMessage(messageId);
    out.push({ kind, subject, htmlContent });
  };
  add('אישור לקיחת מסכת', 'OBLIGATION_CONFIRMED', { tractateName: 'ברכות', cycle: 1, amount: '63 דפים' });
  const weekly = generatePersonalProgressReport({
    engine: { publicStats: () => ({ itemCount: 46 }), adminList: () => [
      ...Array.from({ length: 9 }, (_, i) => ({ itemId: i ? 'שבת' : 'תענית', cycleNumber: 1, actorId: 'x' + (i % 7), status: i > 1 ? 'COMMITTED' : 'COMPLETED', progress: Array(12) })),
      ...Array.from({ length: 2 }, () => ({ itemId: 'ברכות', cycleNumber: 2, actorId: 'x1', status: 'COMMITTED', progress: [] }))
    ], listOwn: () => [
      { itemId: 'ברכות', cycleNumber: 1, status: 'COMMITTED', progress: Array.from({ length: 20 }, (_, i) => i + 1) },
      { itemId: 'סדר טהרות', cycleNumber: 1, status: 'COMMITTED', progress: [1, 2, 3] }
    ] },
    communityId: 'green-park', periodId: 'green-park', nameOf: id => id === 'x0' ? 'לומד לדוגמה' : 'החפץ בעילום שם', participantId: 'sample', participantName: name, participantEmail: to, baseUrl: siteUrl, weekNumber: getWeekNumber(new Date())
  });
  out.push({ kind: 'תזכורת שבועית', subject: weekly.subject, htmlContent: weekly.htmlContent });
  add('מזל טוב על סיום', 'COMPLETION_MILESTONE', { tractateName: 'ברכות' });
  add('מעבר מחזור, ללומד', 'OBLIGATION_MOVED', { tractateName: 'שבת', fromCycle: 2, toCycle: 1 });
  add('מעבר מחזור, לגבאי', 'OBLIGATION_MOVED', { tractateName: 'שבת', fromCycle: 2, toCycle: 1, forGabbai: true, learnerName: 'לומד לדוגמה' });
  return out;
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
    const t = itemTitle(payload.tractateName);
    subject = `אישור: ${t} שלכם - חלוקת הש״ס`;
    htmlContent = noticeHtml(payload, `<h3>שלום ${escape(payload.name || '')},</h3><p><strong>${escape(t)}</strong> (מחזור ${Number(payload.cycle)}) ${isSeder(payload.tractateName) ? 'נרשם' : 'נרשמה'} על שמכם.</p>${payload.amount ? `<p>היקף הלימוד: ${escape(payload.amount)}.</p>` : ''}<p>אפשר לסמן את ההתקדמות באזור האישי באתר. בהצלחה בלימוד!</p>`);
    priority = 'HIGH';
  } else if (type === 'COMPLETION_MILESTONE') {
    const t = itemTitle(payload.tractateName);
    subject = `מזל טוב על סיום ${t}! - חלוקת הש״ס`;
    htmlContent = noticeHtml(payload, `<h3>מזל טוב והדרן עלך!</h3><p>אשריכם שזכיתם לסיים את <strong>${escape(t)}</strong> כחלק מחלוקת הש״ס.</p><p>חילכם לאורייתא!</p>`);
    priority = 'HIGH';
  } else if (type === 'OBLIGATION_MOVED') {
    const t = itemTitle(payload.tractateName);
    const moved = isSeder(payload.tractateName) ? 'עבר' : 'עברה';
    const from = Number(payload.fromCycle), to = Number(payload.toCycle);
    subject = `עדכון: ${t} ${moved} למחזור ${to} - חלוקת הש״ס`;
    htmlContent = noticeHtml(payload, payload.forGabbai
      ? `<h3>שלום ${escape(payload.name || '')},</h3><p>בעקבות ביטול, <strong>${escape(t)}</strong> של ${escape(payload.learnerName || 'לומד')} ${moved} ממחזור ${from} למחזור ${to}. ההתקדמות נשמרה.</p>`
      : `<h3>שלום ${escape(payload.name || '')},</h3><p>התפנה מקום במחזור קודם, ולכן <strong>${escape(t)}</strong> שלכם ${moved} ממחזור ${from} למחזור ${to}.</p><p>כל מה שסימנתם נשמר, ואין צורך לעשות דבר.</p>`);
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
  generatePersonalProgressReport,
  schedulePersonalReports,
  syncReportToSheets,
  scheduleWeeklyReport,
  processOutboxWorker,
  sendImmediateNotification,
  sampleMails,
  studyWeeks,
  weeklyPaceText,
  communitySummary,
  isShabbatOrHoliday,
  isReportSchedulingTime,
  getJerusalemDate,
  getWeekNumber
};

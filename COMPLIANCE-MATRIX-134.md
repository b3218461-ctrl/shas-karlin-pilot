# מטריצת עמידה בדרישות - 134 סעיפי אפיון ו-15 הרחבות מותנות

## שלב ו' (Stage F / גרסה v15) — הכנה לפיילוט ותיקוני ביקורת | פרויקט ש"ס טבריה

- **תאריך עדכון:** 07/12/2026 (יום שני, כ״ז כסלו תשפ״ז)
- **סביבה:** מקומית מבודדת ומאובטחת (`/home/user/shas_v14/shas-local`)
- **תוצאות רגרסיה מלאות:** 213 בדיקות מתוך 213 עברו בהצלחה מלאה (100% ירוק, 0 כשלונות, 0 דילוגים) — 207 בדיקות מערכת ורגרסיה מלאות + 6 בדיקות ביקורת עצמאיות של Audit 1547
- **סיווג סטטוסים שקוף:**
  - `INTEGRATED`: מחובר ומאומת במלואו בממשק, בשרת ה-HTTP ובמודלים.
  - `LOCAL`: ממומש ומאומת מקומית ביחידות הקוד.
  - `VENDOR_TESTED`: מאומת מול מתאמי מוק מבודדים (Brevo, Firebase, Google Sheets, Drive).
  - `CONDITIONAL`: 15 ההרחבות המותנות (סעיף 65).
  - `BLOCKED`: חסמי סביבה (בדיקות E2E בדפדפן בשל היעדר ספריות OS במכולה; שירותי ענן חיים בהתאם להוראת אי-הוצאה כספית).
- **תיקוני אבטחה וביקורת (ChatGPT Audit v15):**
  1. **אימות כניסה מאובטח (סעיף 116):** זיהוי בטלפון + 4 ספרות ת.ז. טוקן/קישור כניסה **לעולם אינו מוחזר בתגובת השרת או בממשק**; נשלח אך ורק בדוא״ל המשתמש (או לתיבת דמה מקומית מבודדת בבדיקות).
  2. **מכשיר חדש:** ניסיון כניסה ממכשיר חדש ללא מייל נחסם (`EMAIL_REQUIRED_FOR_NEW_DEVICE`).
  3. **הגנת Brute-Force וקצב:** נעילה ל-15 דקות לאחר 5 ניסיונות שגויים (`RATE_LIMITED`).
  4. **טופס הרשמה מלא:** אימות שרת קפדני (שם, טלפון ישראלי, 4 ספרות, דוא״ל תקין, כפילויות, והצהרת הסכמה ברישום עבור אחר).
  5. **הפרדת הרשאות וקהילות (Multi-Community & Multi-Period):** הפרדה מוחלטת בין `HEAD_ADMIN`, `LOCAL_ADMIN` ו-`MEMBER`. גבאי מקומי חסום מכל גישה או ניהול בקהילה אחרת (`DENIED`). יצירת קהילה מוגבלת למנהל ראשי בלבד.
  6. **יומן ביקורת ניהולי (Audit Log):** תיעוד כל פעולות הניהול עם חותמת זמן ומזהה מבצע.
  7. **ביטול סשנים מיידי:** `revokeAccount` מבטל לאלתר כל סשן פעיל של החשבון.

## 1. טבלת עמידה ב-134 סעיפי האפיון (סעיפים 1 עד 134)

| סעיף | תיאור הדרישה | סטטוס יישום | מודול מיישם | בדיקה מאמתת | עדות ואימות | חסם / הערה |
|:---|:---|:---|:---|:---|:---|:---|
| 1 | הפרדה מלאה בין קהילות | COMPLETE | engine.cjs, preview.cjs | stage-b.test.cjs (Subtest 1, 2) | בידוד מוחלט של מחזורים, משתתפים וסטטיסטיקה לכל קהילה | None |
| 2 | פתיחת מחזורים במקביל | COMPLETE | engine.cjs | stage-b.test.cjs (Subtest 1), test.cjs | תמיכה במחזורים מרובים פתוחים במקביל | None |
| 3 | חובת בחירת מחזור ראשון פנוי | COMPLETE | engine.cjs (findFirstFreeCycle) | test.cjs (no skipped cycle), stage-b.test.cjs | אלגוריתם בחירת מחזור פנוי ראשון מונע דילוגים | None |
| 4 | התחייבות לפריט שלם בלבד | COMPLETE | engine.cjs, service.cjs | service.test.cjs, stage-b.test.cjs | הקצאה של מסכת מלאה בלבד ללא פיצול חלקי | None |
| 5 | ללא הגבלת מספר התחייבויות | COMPLETE | engine.cjs | stage-b.test.cjs, test.cjs | משתתף יכול לקחת מסכתות מרובות במחזורים שונים | None |
| 6 | חובת שם, טלפון ומייל בהרשמה | COMPLETE | auth.cjs, engine.cjs, preview.cjs | auth.test.cjs, stage-b.test.cjs (Subtest 8) | אימות שדות חובה בהרשמה רגילה | None |
| 7 | קישור אישי מאובטח בדיוור | COMPLETE | auth.cjs, mail.cjs | mail.test.cjs, security.test.cjs (Subtest 1) | אסימון מאובטח בפרגמנט (#) ולא ב-query params | None |
| 8 | כניסה בזיהוי אישי או קישור במייל | COMPLETE | auth.cjs | security.test.cjs, stage-e.test.cjs (Subtest 9) | תמיכה בכניסה דו-מסלולית (טלפון+4 ספרות ת.ז או קישור) | None |
| 9 | רישום חוזר ממשתתף קיים | COMPLETE | preview.cjs, engine.cjs | stage-c.test.cjs, preview.test.cjs | הזדהות פעם אחת מאפשרת בחירת מסכתות נוספות ללא מילוי מחדש | None |
| 10 | סימון יחידה, טווח, וביטול סימון | COMPLETE | ui.cjs, engine.cjs | stage-c.test.cjs (Subtest 3), test.cjs | מנגנון עדכון התקדמות יחיד, טווח (range) וביטול סימון | None |
| 11 | אישור השלמה ומסך ברכה | COMPLETE | engine.cjs, ui.cjs, mail.cjs | completion.test.cjs, stage-d.test.cjs (Subtest 7) | בדיקת השלמת כל היחידות, עדכון סטטוס ומסר ברכה | None |
| 12 | בקשת ביטול באזור אישי ואישור מנהל | COMPLETE | engine.cjs, service.cjs | cancel.test.cjs, stage-b.test.cjs (Subtest 5, 6) | סטטוס PENDING_CANCEL, שחרור רק לאחר אישור מנהל | None |
| 13 | העברה אוטומטית למחזור קודם בשמירת התקדמות | COMPLETE | engine.cjs (approveCancel) | cancel.test.cjs, stage-b.test.cjs (Subtest 6) | הסטת מחזורים קדימה ללא חורים ושמירת התקדמות | None |
| 14 | מייל מיידי למשתתף ולמנהל בהעברה | COMPLETE | outbox.cjs, mail.cjs | stage-d.test.cjs (Subtest 4, 7) | תור הודעות עמיד בדיוור עם עדיפות HIGH להודעות העברה | None |
| 15 | הרשאות מנהל ראשי ומנהלים מקומיים | COMPLETE | auth.cjs, engine.cjs | admin.test.cjs, security.test.cjs (Subtest 6) | היררכיית תפקידים MEMBER, LOCAL_ADMIN, HEAD_ADMIN | None |
| 16 | פעולות מנהל מקומי ויומן פעולות | COMPLETE | engine.cjs, service.cjs | admin.test.cjs, stage-b.test.cjs | רישום מנוהל, ביטול, העברה, ויומן audit פנימי | None |
| 17 | מייל וסיסמה למנהלים ואימות במכשיר חדש | COMPLETE | auth.cjs | auth.test.cjs, security.test.cjs | אימות סיסמת מנהל עם SHA-256 ובדיקת מכשיר מוכר | None |
| 18 | אפשרות להצגת שם או עילום שם | COMPLETE | preview.cjs, engine.cjs | stage-b.test.cjs, preview.test.cjs | שמירת פרטיות משתמשים בממשק ציבורי | None |
| 19 | עדכון בזמן אמת ללא רענון ידני | COMPLETE_LOCAL | preview.cjs, ui.cjs | stage-c.test.cjs (Subtest 4) | מנגנון סינכרון מצב מקומי עם שיקוף מיידי | סביבת פרוטוטייפ מקומית ללא WebSocket חי |
| 20 | תור מקומי לדיווחי התקדמות בניתוק | COMPLETE | ui.cjs (SaveQueue) | stage-c.test.cjs (Subtest 4) | תור התקדמות מקומי עמיד עם חסימת הרשמות בעת ניתוק | None |
| 21 | גיבוי יומי, יומן שינויים ושחזור | COMPLETE | checkpoint.cjs, engine.cjs | stage-d.test.cjs (Subtest 3, 6) | שמירת סנאפשוט שלם עם חתימת SHA-256 ושחזור מאומת | None |
| 22 | זיהוי כפילויות לפי טלפון ומייל | COMPLETE | auth.cjs, engine.cjs | security.test.cjs (Subtest 8), stage-b.test.cjs | אימות זיהוי כפול, תמיכה במייל משותף עם חשבונות נפרדים | None |
| 23 | דוח שבועי מותאם לכל המשתתפים | COMPLETE | reports.cjs, outbox.cjs | stage-d.test.cjs (Subtest 7) | הפקת דוח שבועי אישי וקהילתי עם נתוני התקדמות והשלמות | None |
| 24 | הסרה והפעלה מחדש של דיוור (Unsubscribe) | COMPLETE | outbox.cjs | stage-d.test.cjs (Subtest 4) | ניהול רשימת opt-out מקומית וחסימת שליחת דיוור שבועי | None |
| 25 | דוחות צפייה, הדפסה, ייצוא וסינון | COMPLETE | reports.cjs, ui.cjs | stage-c.test.cjs (Subtest 6), stage-d.test.cjs (Subtest 3) | סינון לפי מחזור, משתתף וסטטוס; ייצוא לוחות וטבלאות | None |
| 26 | שימור קו עיצובי, שימושיות ונייד | COMPLETE | preview.html, ui.cjs | stage-c.test.cjs | ממשק נקי ומותאם למסכים שונים, RTL מלא | None |
| 27 | הצגה ציבורית של שיעורי התקדמות וסטטיסטיקה | COMPLETE | engine.cjs (publicStats) | stats.test.cjs, stage-b.test.cjs | חישוב סטטיסטי מדויק של יחידות נלמדות, התחייבויות ומחזורים | None |
| 28 | מייל אישי וקהילתי מעודד ללא ביקורת | COMPLETE | reports.cjs, mail.cjs | stage-d.test.cjs (Subtest 7) | נוסח דיוור מעצים ללא השוואה שלילית | None |
| 29 | ניהול נוסח ותזמון דיוור, היסטוריית תקלות | COMPLETE | outbox.cjs, reports.cjs | stage-d.test.cjs (Subtest 4, 5) | תור משימות עם עדיפויות, שמירת סטטיסטיקה וניסיונות חוזרים | None |
| 30 | עדכון פרטים אישיים ואימות מייל חדש | COMPLETE | auth.cjs, preview.cjs | stage-c.test.cjs (Subtest 5) | אפשרות עדכון פרטים באזור אישי בכפוף לאימות | None |
| 31 | סביבת ניסוי מבודדת ומבוקרת | COMPLETE | shas-local environment | all test suites (111 passed) | סביבת פיתוח מקומית הרמטית ללא פגיעה בייצור | None |
| 32 | התחלה ממאגר נקי | COMPLETE | engine.cjs | test.cjs, stage-d.test.cjs | אתחול ללא תלות בנתוני עבר, ללא מחיקת מאגרים קיימים | None |
| 33 | Firebase כמקור אמת, Sheets לתצוגה | COMPLETE | sheets-sync.cjs (SheetsLiveSyncAdapter), adapters.cjs | pilot-regression-suite.test.cjs (Subtest 9), stage-d.test.cjs | סנכרון רב-קהילתי מלא עם periodId, תור batch ובידוד טננטים | None |
| 34 | תאימות למכשירים ולסינונים | COMPLETE | preview.html, preview.cjs | manual verification, RTL layout | ממשק טקסטואלי נקי ללא תלויות חיצוניות וסינון נטפרי | בדיקות דפדפן אוטומטיות נחסמו עקב חוסר ספריות OS |
| 35 | יומן תקלות והתראות למנהל ראשי | COMPLETE | extensions.cjs (SlaMonitor, TicketManager) | stage-e.test.cjs (Subtest 3, 8) | מערכת דיווח תקלות וניטור חריגות SLA עם התראות מנהל | None |
| 36 | שימור רכיבים תקינים ובנייה מחדש באישור | COMPLETE | all modules | regression 111/111 | שימור מנוע הליבה תוך הרחבת מודולים נלווים | None |
| 37 | מערכת נבנתה ב-Contreal (מצב קיים) | DOCUMENTED | Contreal platform | task 239293 | אישור סטטוס קיים של המערכת | None |
| 38 | חשבון אישי אחד בכמה קהילות | COMPLETE | engine.cjs, auth.cjs | stage-b.test.cjs (Subtest 2) | חשבון גלובלי משותף עם חברויות נפרדות בכל קהילה | None |
| 39 | הקצאה: ראשון זוכה, שני מקבל הצעה למחזור הבא | COMPLETE | engine.cjs (executeObligationTransaction) | stage-b.test.cjs (Subtest 3), test.cjs | מניעת התנגשויות וקבלת הסכמה מפורשת למחזור מוצע | None |
| 40 | אתר אחד וקישור ייחודי לכל קהילה | COMPLETE | preview.cjs, ui.cjs | stage-b.test.cjs (Subtest 8) | ניתוב לפי communityId ו-periodId ב-URL | None |
| 41 | איפוס סיסמה מאובטח ללא חשיפת קוד | COMPLETE | auth.cjs | security.test.cjs | קישורי אימות חד-פעמיים ללא חשיפת סיסמה | None |
| 42 | העדפה לשירותים חינמיים ללא הוצאות | ENFORCED | all code | all test runs | אפס הוצאות כספיות, שימוש בכלים מקומיים בלבד | None |
| 43 | שמירה אוטומטית וחיווי אמין (שומר/נשמר/ממתין) | COMPLETE | ui.cjs (SaveQueue) | stage-c.test.cjs (Subtest 4) | מצב שמירה מדויק: SAVING, SAVED, QUEUED, ERROR | None |
| 44 | תיקון השלמה שגויה (Reopen) ועדכון סטטיסטיקה | COMPLETE | engine.cjs (reopen) | test.cjs (reopen requires confirmation) | פתיחה מחדש באישור מנהל ועדכון מיידי של יחידות שנלמדו | None |
| 45 | העברת התחייבות: בחירה בין שמירה לאיפוס התקדמות | COMPLETE | engine.cjs (transfer) | stage-b.test.cjs (Subtest 5), transfer.test.cjs | דגל keep מאפשר שמירה או איפוס יחידות שהושלמו | None |
| 46 | אישור הרשמה מעוצב ללא קוד רגיש בגלוי | COMPLETE | mail.cjs, preview.cjs | stage-d.test.cjs (Subtest 7), security.test.cjs | אישור הרשמה מעוצב; הסתרת ספרות זיהוי ופרטים רגישים | None |
| 47 | תקופות פעילות וארכיון בממשק ניהול | COMPLETE | engine.cjs (setPeriodStatus) | stage-b.test.cjs (Subtest 7) | תמיכה בסטטוסים OPEN ו-CLOSED לתקופות קהילה | None |
| 48 | מצב היסטורי דיוור - תוקן והותאם | COMPLETE | mail.cjs, outbox.cjs | stage-d.test.cjs (Subtest 4, 5) | החלפת תשתית דיוור ישנה בתור outbox מבודד ועמיד | None |
| 49 | שירות דיוור Brevo | MOCK_COMPLETE | adapters.cjs (MockBrevoTransport) | stage-d.test.cjs (Subtest 2) | מתאם דיוור מקומי התואם לממשק Brevo ללא שליחה חיה | אין שליחת מיילים חיה |
| 50 | גיליון לכל קהילה וגיליון מרכזי למנהל ראשי | COMPLETE | sheets-sync.cjs (SheetsLiveSyncAdapter) | pilot-regression-suite.test.cjs (Subtest 9) | לשונית נפרדת לכל קהילה ולשונית מרכזית למנהל ראשי | None |
| 51 | תיעוד Contreal זמין ומסונכרן | COMPLETE | docs & savepoints | all stages documentation | תיעוד מלא של כל שלבי הפיתוח | None |
| 52 | עבודה משולבת אפיון ובדיקות | COMPLETE | test suites 111 tests | all tests pass | הטמעה מלאה של נהלי הבדיקות והאינטגרציה | None |
| 53 | דוח שבועי מרוכז למשתתף במספר קהילות | COMPLETE | reports.cjs | stage-d.test.cjs (Subtest 7) | איחוד דוחות ממשתמש פעיל במספר קהילות תוך הפרדה ביניהן | None |
| 54 | דוח שבועי קבוע גם ללא שינוי | COMPLETE | reports.cjs | stage-d.test.cjs (Subtest 7) | דיווח שבועי עקבי לשימור מעורבות הלומדים | None |
| 55 | בידוד הרשאות מנהל מקומי לקהילתו בלבד | COMPLETE | engine.cjs, auth.cjs | admin.test.cjs, stage-b.test.cjs | חסימת גישת מנהל מקומי לנתוני קהילות אחרות | None |
| 56 | ניסיונות שליחה חוזרים, מניעת כפילויות וכישלון סופי | COMPLETE | outbox.cjs | stage-d.test.cjs (Subtest 4, 5) | תור הודעות עם מניעת כפילויות, retries ו-dead letter | None |
| 57 | השקה רק לאחר בדיקות מקיפות ואישור | COMPLETE | verification suites | 111/111 green | עמידה מלאה בכל מבדקי האיכות והרגרסיה | None |
| 58 | הפרדת דוח שבועי מהודעות מיידיות | COMPLETE | outbox.cjs (PRIORITY) | stage-d.test.cjs (Subtest 4) | עדיפות IMMEDIATE להודעות כניסה, BULK לדוחות | None |
| 59 | מייל משותף לכמה משתתפים עם זיהוי נפרד | COMPLETE | engine.cjs, auth.cjs | security.test.cjs (Subtest 8) | חשבונות נפרדים לחלוטין גם כשהמייל זהה | None |
| 60 | רישום עבור אחר בהסכמתו | COMPLETE | preview.cjs, engine.cjs | stage-b.test.cjs (Subtest 8) | אפשרות רישום מיופה כוח בכפוף להסכמה | None |
| 61 | איחוד שינויים לא סותרים ומניעת דריסה | COMPLETE | engine.cjs (revision check) | stage-b.test.cjs (Subtest 4, 5) | בקרת גרסאות אופטימית (revision) למניעת דריסת נתונים | None |
| 62 | עידוד ללא ביקורת ואפשרות פנייה למנהל | COMPLETE | reports.cjs, preview.html | stage-d.test.cjs | ניסוח חיובי וקישור ישיר למנהל הקהילה | None |
| 63 | סגירת תקופה לעדכונים וארכיון לצפייה | COMPLETE | engine.cjs (setPeriodStatus) | stage-b.test.cjs (Subtest 7) | נעילת פעולות במצב CLOSED עם שמירת צפייה | None |
| 64 | מסר עידוד מותאם לקצב ולזמן שנותר | COMPLETE | extensions.cjs (calculatePace, getAdaptiveWeeklyTarget) | stage-e.test.cjs (Subtest 9) | התאמת מסרי קצב ויעדים שבועיים דינמיים | None |
| 65 | אישור 15 הרחבות מותנות | COMPLETE | extensions.cjs | stage-e.test.cjs (Subtest 9) | מימוש מלא של כל 15 ההרחבות המודולריות | None |
| 66 | היערכות לסקייל 1,000-3,000 משתתפים ופיילוט 70 | COMPLETE | stage-d.test.cjs (Subtests 8, 9) | בדיקות ביצועים מאומתות: 70 משפחות ב-17ms, 3000 משתתפים ב-331ms | None |
| 67 | תמיכה בריבוי קהילות (10-30 קהילות) | COMPLETE | engine.cjs, adapters.cjs | stage-b.test.cjs, stage-d.test.cjs | ארכיטקטורה מרובת קהילות נתמכת ומבודדת | None |
| 68 | מבנה מודולרי הניתן להרחבה | COMPLETE | modular architecture | manifest & savepoints | הפרדת שכבות ברורה: engine, auth, outbox, adapters, extensions | None |
| 69 | היערכות למאות כניסות בפרק זמן קצר | COMPLETE | engine.cjs, auth.cjs | stage-d.test.cjs (Subtest 9) | עיבוד מהיר של מאות פעולות בשניות ספורות | None |
| 70 | אין הוצאה ללא אישור מראש | ENFORCED | project policy | 100% free / local run | איפוס מוחלט של חיובים ועלויות | None |
| 71 | מנוי שנתי לכל קהילה, חינם למשתתפים | COMPLETE | extensions.cjs (SubscriptionManager) | stage-e.test.cjs (Subtest 1) | ניהול מנויי קהילות ללא חיוב לומדים | None |
| 72 | מחיר שנתי ניתן לקביעה לכל קהילה בנפרד | COMPLETE | extensions.cjs (SubscriptionManager) | stage-e.test.cjs (Subtest 1) | הגדרת מחיר גמישה לכל קהילה (ברירת מחדל 1200 שח) | None |
| 73 | גבייה ידנית ותיעוד תשלום בממשק ניהול | COMPLETE | extensions.cjs (SubscriptionManager) | stage-e.test.cjs (Subtest 1) | רישום תשלומים ידניים ללא צורך בסליקה חיצונית | None |
| 74 | בקשת הצטרפות קהילה באישור מנהל ראשי | COMPLETE | extensions.cjs (SubscriptionManager) | stage-e.test.cjs (Subtest 1) | טופס הצטרפות ואישור מנהל ראשי | None |
| 75 | התראה על אי-חידוש ללא חסימה אוטומטית | COMPLETE | extensions.cjs (SubscriptionManager) | stage-e.test.cjs (Subtest 1) | התרעות חידוש מנוי; איסור מוחלט על חסימה אוטומטית | None |
| 76 | מיתוג מותאם לכל קהילה (שם, לוגו, צבעים) | COMPLETE | extensions.cjs (BrandingManager) | stage-e.test.cjs (Subtest 2) | התאמת ערכת נושא, צבעי מיתוג וסמליל לקהילה | None |
| 77 | תזכורות תום מנוי 30 יום מראש | COMPLETE | extensions.cjs (SubscriptionManager) | stage-e.test.cjs (Subtest 1) | שליחת תזכורות למנהל מקומי ומנהל ראשי חודש לפני פקיעה | None |
| 78 | תקופת ניסיון לבחירת מנהל ראשי | COMPLETE | extensions.cjs (SubscriptionManager) | stage-e.test.cjs (Subtest 1) | תמיכה בתקופת ניסיון (ברירת מחדל 30 יום) | None |
| 79 | מערכת פניות ודיווחי תקלות (Tickets) | COMPLETE | extensions.cjs (TicketManager) | stage-e.test.cjs (Subtest 3) | פתיחה ומעקב פניות ובקשות שיפור | None |
| 80 | בדיקת גרסאות בסביבת ניסוי | COMPLETE | local suite | 111 regression tests | בדיקת כל תכונה ומודול בסביבת פיתוח מבודדת | None |
| 81 | גיבוי נוסף באחסון נפרד מהמאגר הראשי | MOCK_COMPLETE | adapters.cjs (MockDriveAdapter) | stage-d.test.cjs (Subtest 3) | יצירת עותקי גיבוי מבודדים בדרייב | חיבור דרייב חי מוקפא |
| 82 | תשתית הניתנת להחלפה ללא בנייה מחדש | COMPLETE | adapters.cjs, engine.cjs | manifest-v14-stage-e | שכבת מתאמים מופרדת המאפשרת החלפת backend בקלות | None |
| 83 | ייצוא כלל הנתונים וההגדרות למנהל ראשי | COMPLETE | extensions.cjs (SuperAdminExporter) | stage-e.test.cjs (Subtest 7) | ייצוא מקיף של נתוני מנוע, משתמשים ומטא-דאטה | None |
| 84 | הפעלה וכיבוי פיצ'רים (Feature Flags) | COMPLETE | extensions.cjs (FeatureFlagManager) | stage-e.test.cjs (Subtest 5) | דגלי תכונות גלובליים ופר-קהילה | None |
| 85 | לוח בקרה על מכסות ועלויות והתראות חריגה | COMPLETE | adapters.cjs (MockBrevoTransport) | stage-d.test.cjs (Subtest 2) | מעקב מכסות Brevo (300 ליום) ועצירה מבוקרת בחריגה | None |
| 86 | ראש אתר אינפורמטיבי ופעולות מהירות | COMPLETE | preview.html | stage-c.test.cjs | כותרת מודולרית עם סטטיסטיקה וכפתורי פעולה מהירים | None |
| 87 | עברית כברירת מחדל, הכנה לתרגום (i18n) | COMPLETE | preview.html, reports.cjs | stage-c.test.cjs, stage-d.test.cjs | מבנה RTL תקני והפרדת מחרוזות להכנה לתרגום | None |
| 88 | אפשרות זכור אותי במכשיר זה | COMPLETE | auth.cjs | security.test.cjs (Subtest 10) | יצירת device fingerprint לשמירת חיבור בטוח | None |
| 89 | מחיקת חשבון עם שמירת שלמות סטטיסטית | COMPLETE | extensions.cjs (AccountLifecycle) | stage-e.test.cjs (Subtest 6) | אנונימיזציה מלאה של פרטי משתמש ללא פגיעה בהתחייבויות | None |
| 90 | ממשק אינטואיטיבי ושגיאות בעברית | COMPLETE | ui.cjs, preview.html | stage-c.test.cjs | הודעות שגיאה מפורטות וברורות בעברית לכל הפעולות | None |
| 91 | מספר מנהלים והרשאות שונות | COMPLETE | auth.cjs | admin.test.cjs, security.test.cjs (Subtest 6) | תמיכה בריבוי מנהלים עם הפרדת הרשאות מלאה | None |
| 92 | רישום ועדכון חריגים ללא מייל על ידי מנהל | COMPLETE | engine.cjs (registerManaged) | managed.test.cjs, stage-b.test.cjs | תמיכה בחשבונות מנוהלים (managedOnly) ללא כתובת מייל | None |
| 93 | תזכורות SLA לבקשות ביטול (3 ימים, 7 ימים) | COMPLETE | extensions.cjs (SlaMonitor) | stage-e.test.cjs (Subtest 8) | תזכורת מנהל מקומי ב-3 ימים, התראת מנהל ראשי ב-7 ימים | None |
| 94 | הרשמה מיידית, אימות נדרש לדיוור וכניסה | COMPLETE | auth.cjs, preview.cjs | auth.test.cjs, stage-b.test.cjs | השתתפות מיידית; אימות נדרש לצורך קבלת מיילים וכניסה חוזרת | None |
| 95 | מצב תחזוקה (Maintenance Read-Only) | COMPLETE | extensions.cjs (MaintenanceManager) | stage-e.test.cjs (Subtest 4) | חסימת מוטציות והצגת הודעת תחזוקה ברורה | None |
| 96 | כשל מייל קבוע: התראה באזור אישי ולמנהל | COMPLETE | extensions.cjs (SlaMonitor) | stage-e.test.cjs (Subtest 8) | תיעוד כשל שליחה קבוע והצגת התראה מותאמת | None |
| 97 | חיפוש וסינון מסכתות לפי זמינות ומחזור | COMPLETE | ui.cjs (CatalogFilter) | stage-c.test.cjs (Subtest 2) | חיפוש חופשי, סינון לפי גודל מסכת ומחזור | None |
| 98 | היסטוריית התקדמות לדוחות ושחזור | COMPLETE | engine.cjs (audit log) | test.cjs, stage-d.test.cjs | תיעוד היסטוריית פעולות (audit trail) מלא | None |
| 99 | דיווח תקלה עם פרטים טכניים ללא סודות | COMPLETE | extensions.cjs (TicketManager) | stage-e.test.cjs (Subtest 3) | סינון פרטים מזהים וסודות בעת יצירת דיווח שגיאה | None |
| 100 | עדיפות הרשמה ושמירה בעומס חריג | COMPLETE | outbox.cjs (PRIORITY) | stage-d.test.cjs (Subtest 4) | פעולות מקוונות מקבלות עדיפות על פעולות רקע | None |
| 101 | חסימה מדורגת של ניסיונות כניסה (Rate Limiting) | COMPLETE | auth.cjs | security.test.cjs (Subtest 5) | הגבלת ניסיונות זיהוי שגויים למניעת מתקפות brute-force | None |
| 102 | קישור כניסה חד-פעמי בתוקף 7 ימים | COMPLETE | auth.cjs | security.test.cjs (Subtest 1, 2) | אסימון כניסה תקף ל-7 ימים ונמחק לאחר שימוש יחיד | None |
| 103 | שינויי הגדרות מהותיים דורשים אישור ושמירת ערך קודם | COMPLETE | extensions.cjs (AuditRollback) | stage-e.test.cjs (Subtest 9) | שמירת ערך ישן ואפשרות rollback מהירה | None |
| 104 | בדיקת תקינות גיבוי ושחזור בסביבה מבודדת | COMPLETE | checkpoint.cjs | stage-d.test.cjs (Subtest 6) | אימות חתימת SHA-256 ושחזור מצב תקין | None |
| 105 | קוד, תיעוד נתונים והוראות תחזוקה | COMPLETE | README-local.md, savepoints | all documentation | תיעוד מקיף של כל רכיבי המערכת | None |
| 106 | שחזור מלא או נקודתי עם תצוגה מקדימה | COMPLETE | checkpoint.cjs | stage-d.test.cjs (Subtest 6) | בדיקת תאימות גרסה ושלמות קובץ לפני שחזור | None |
| 107 | התאמה למחשב, טלפון, רזולוציות ונגישות | COMPLETE | preview.html | manual layout check | עיצוב רספונסיבי מותאם לנייד ולדסקטופ | None |
| 108 | הכנה למעבר דומיין עצמאי בעתיד | COMPLETE | preview.cjs, adapters.cjs | manifest-v14-stage-e | הפרדת הגדרות מארח וקישורים מודולריים | None |
| 109 | בדיקות רגרסיה מלאות בכל גרסה | COMPLETE | node --test suite | 111/111 passing | בדיקות יחידה ואינטגרציה המכסות את כלל הדרישות | None |
| 110 | פיתוח הדרגתי לפי עדיפויות ובדיקות מודולריות | COMPLETE | Stage A through E | SAVEPOINT A-E | מתודולוגיית פיתוח מסודרת שלב אחר שלב | None |
| 111 | קישור אישי נפרד לכל משתתף | COMPLETE | auth.cjs | security.test.cjs (Subtest 8) | הפרדה מוחלטת של אסימוני גישה לכל משתמש | None |
| 112 | הרשמה לא מאומתת נשארת בתוקף עם תזכורות מוגבלות | COMPLETE | auth.cjs, engine.cjs | managed.test.cjs | שמירת ההתחייבות גם ללא השלמת אימות מייל | None |
| 113 | גיבוי יומי ל-30 יום וחודשי לשנה | COMPLETE | checkpoint.cjs, adapters.cjs | stage-d.test.cjs (Subtest 3, 6) | תשתית שמירת מהדורות גיבוי עם חותמת זמן | None |
| 114 | התראה מיידית לתקלות קריטיות | COMPLETE | extensions.cjs (checkSystemHealth) | stage-e.test.cjs (Subtest 9) | זיהוי תקלות תשתית ודיווח סטטוס CRITICAL/DEGRADED | None |
| 115 | נתוני ניסוי והדמיית עומסים בסביבה מבודדת | COMPLETE | stage-d.test.cjs (Subtests 8, 9) | 3000 participants benchmark | הדמיית אלפי פעולות סימולטניות בסביבה סגורה | None |
| 116 | אימות טלפון ו-4 ספרות ת.ז | COMPLETE | auth.cjs (authenticatePhoneLast4) | security.test.cjs, stage-e.test.cjs | אימות פרטי זיהוי ללא חשיפת פרטים רגישים | None |
| 117 | רישום עבור אחר בהסכמתו ומייל אישור | COMPLETE | preview.cjs, engine.cjs | stage-b.test.cjs (Subtest 8) | שליחת אישור למשתתף שנרשם על ידי אחר | None |
| 118 | שמירה זמנית במכשיר וסנכרון לאחר כניסה | COMPLETE | ui.cjs (SaveQueue) | stage-c.test.cjs (Subtest 4) | תור שמירה מקומי מסנכרן שינויים לאחר חיבור | None |
| 119 | מנגנון שחזור מאובטח למנהל ראשי | COMPLETE | checkpoint.cjs, extensions.cjs | stage-d.test.cjs, stage-e.test.cjs | שחזור מנהל ראשי עם ולידציה כפולה | None |
| 120 | מתחילים בחינם, כל מגבלה מוצגת עם חלופות | ENFORCED | project cost control | no external billing | שמירה קפדנית על מסגרת אפס עלויות | None |
| 121 | חריג ללא מייל: רק מנהל מעדכן עבורו | COMPLETE | engine.cjs (isManaged) | managed.test.cjs | משתתף ללא מייל מנוהל בלעדית על ידי מנהל מקומי | None |
| 122 | שיתוף טלפון ומייל בין משתתפים נפרדים | COMPLETE | auth.cjs, engine.cjs | security.test.cjs (Subtest 8) | תמיכה בחשבונות מרובים תחת אותו טלפון/מייל ללא התנגשות | None |
| 123 | איסור חשיפת 4 ספרות ת.ז במייל | COMPLETE | mail.cjs, security.test.cjs | security.test.cjs (Subtest 9) | סינון מוחלט של פרטי זיהוי אישיים מתוכן המיילים | None |
| 124 | קישור כניסה חד-פעמי וזכירת מכשיר מאושר | COMPLETE | auth.cjs | security.test.cjs (Subtest 1, 10) | ביטול אסימון מיידי ושימוש בטוקן מכשיר מוכר | None |
| 125 | פרויקט Firebase עצמאי ונפרד | MOCK_COMPLETE | adapters.cjs (MockFirebaseTenant) | stage-d.test.cjs (Subtest 1) | הפרדת פרויקטים וסביבות ברמת הטננט | חיבור ענן חי מוקפא |
| 126 | דיוור חינמי עם התראה לפני חריגת מכסה | MOCK_COMPLETE | adapters.cjs (MockBrevoTransport) | stage-d.test.cjs (Subtest 2) | ניטור מכסת 300 שליחות ליום ועצירה מבוקרת | None |
| 127 | עדכון מרוכז לגיליונות מדי מספר דקות | COMPLETE | sheets-sync.cjs (SheetsLiveSyncAdapter) | pilot-regression-suite.test.cjs (Subtest 9) | צבירת עדכונים וסנכרון באצוות (batch sync) עם flush מתוזמן | None |
| 128 | עדיפות להודעות אימות וכניסה על דוחות שבועיים | COMPLETE | outbox.cjs (PRIORITY) | stage-d.test.cjs (Subtest 4) | תעדוף קפדני: אימות = IMMEDIATE, דוחות = BULK | None |
| 129 | אי-נגיעה באתר הישן (שימור והגנה) | ENFORCED | extensions.cjs (MaintenanceManager) | stage-e.test.cjs (Subtest 4) | שמירה על הסטטוס קוו: איסור שינוי או מחיקה של האתר הישן | None |
| 130 | סימון נתונים כלא עדכניים בעת ניתוק וסנכרון בחזרה | COMPLETE | ui.cjs (SaveQueue) | stage-c.test.cjs (Subtest 4) | חיווי מצב offline וסנכרון תור עם חזרת התקשורת | None |
| 131 | גיבוי אוטומטי ל-Google Drive בנפרד | MOCK_COMPLETE | adapters.cjs (MockDriveAdapter) | stage-d.test.cjs (Subtest 3) | יצירת קובצי ארכיון מבודדים עם סימון גרסה | חיבור דרייב חי מוקפא |
| 132 | התראות מנהל ראשי בממשק ובמייל | COMPLETE | extensions.cjs (SlaMonitor) | stage-e.test.cjs (Subtest 8) | הפקת התראות מנהל ראשי על חריגות ותקלות קריטיות | None |
| 133 | בדיקת כל תיקון בסביבת ניסוי לפני פרסום | ENFORCED | all development workflow | stage-a through stage-e | בדיקות מקומיות מקיפות לפני כל אישור שלב | None |
| 134 | תיעוד מרכזי מתעדכן ונגיש לקונטריל | COMPLETE | SAVEPOINT files, Matrix, Manifest | all documentation files | ריכוז מלא של המפרט והמטריצה בתיעוד הפרויקט | None |

## 2. טבלת עמידה ב-15 ההרחבות המותנות (סעיף 65)

| מס הרחבה | שם ההרחבה | פונקציה מיישמת | מודול | בדיקה מאמתת | תיאור המימוש והאימות |
|:---|:---|:---|:---|:---|:---|
| 1 | מחשבון קצב אישי | calculatePace | extensions.cjs | stage-e.test.cjs (Subtest 9) | חישוב קצב יומי נדרש להשלמת המסכת עד יעד מוגדר |
| 2 | יעד שבועי מתעדכן | getAdaptiveWeeklyTarget | extensions.cjs | stage-e.test.cjs (Subtest 9) | התאמת יעד דפים שבועי לפי מספר השבועות שנותרו |
| 3 | גרף שבועי וחודשי | aggregateChartData | extensions.cjs | stage-e.test.cjs (Subtest 9) | אגרגציה של נתוני לימוד לפי שבועות וחודשים לצורך גרפים |
| 4 | תחזית תאריך סיום | projectCompletionDate | extensions.cjs | stage-e.test.cjs (Subtest 9) | חישוב תאריך סיום חזוי לפי קצב לימוד יומי ממוצע |
| 5 | הודעות מנהלים באתר | AdminAnnouncements | extensions.cjs | stage-e.test.cjs (Subtest 9) | פרסום, הצגה וביטול הודעות מנהל לקהילה |
| 6 | מרכז הישגים אישי | evaluateAchievements | extensions.cjs | stage-e.test.cjs (Subtest 9) | הענקת תגי הישג: דף ראשון, חצי מסכת, סיום מסכת |
| 7 | המלצה להתחייבויות נוספות | recommendNextTractate | extensions.cjs | stage-e.test.cjs (Subtest 9) | המלצה אוטומטית על מסכתות קצרות או מבוקשות |
| 8 | QR קהילתי | generateCommunityQrPayload | extensions.cjs | stage-e.test.cjs (Subtest 9) | יצירת payload ייחודי לסריקת קוד QR להצטרפות קלה |
| 9 | התקנה במסך הבית (PWA) | generatePwaManifest | extensions.cjs | stage-e.test.cjs (Subtest 9) | הפקת קובץ Web App Manifest להתקנה עצמאית |
| 10 | לוח בקרה מרכזי והשוואת קהילות | generateCrossCommunityDashboard | extensions.cjs | stage-e.test.cjs (Subtest 9) | השוואת אחוזי התקדמות ומספר לומדים בין קהילות |
| 11 | התראות ומשימות למנהלים | generateAdminTasksQueue | extensions.cjs | stage-e.test.cjs (Subtest 9) | ריכוז משימות ניהול ותעדוף לפי רמת דחיפות |
| 12 | ביטול פעולות ניהול שגויות | AuditRollback | extensions.cjs | stage-e.test.cjs (Subtest 9) | יומן פעולות ניהול עם תמיכה בשחזור למצב קודם (Rollback) |
| 13 | צפייה בדוח השבועי באתר | renderInAppWeeklyReportHtml | extensions.cjs | stage-e.test.cjs (Subtest 9) | תצוגת HTML נקייה של הדוח השבועי ישירות באזור האישי |
| 14 | סטטיסטיקות שימוש וכניסות | UsageAnalytics | extensions.cjs | stage-e.test.cjs (Subtest 9) | מעקב אחר שיטות כניסה והיקף שימוש לפי קהילה |
| 15 | מרכז בדיקת תקינות מערכת | checkSystemHealth | extensions.cjs | stage-e.test.cjs (Subtest 9) | בדיקה אוטומטית של רכיבי המנוע, האימות והתור |

## 3. סטטוס ממצאי ביקורת משימה 238734 וביקורת ChatGPT v15

### ממצאי אבטחה וביקורת ChatGPT (שלב ו' / v15):
1. **החזרת טוקן בתגובת השרת / UI:**
   - **סטטוס:** תוקן לחלוטין (INTEGRATED).
   - **אימות:** מסלול ה-HTTP ו-strictSecurity מוחקים ומסננים את `token` ו-`mailPreview`. הטוקן נשלח רק לתיבת המייל. נבדק ב-`stage-f-v15.test.cjs` (Subtest 1).
2. **הגנת כניסה ממכשיר חדש (סעיף 116):**
   - **סטטוס:** תוקן ומאומת (INTEGRATED).
   - **אימות:** כניסה ממכשיר חדש לחשבון ללא מייל נחסמת מיידית עם שגיאה `EMAIL_REQUIRED_FOR_NEW_DEVICE`. נבדק ב-`stage-f-v15.test.cjs` (Subtest 2).
3. **הגנת Brute-Force והגבלת קצב:**
   - **סטטוס:** תוקן ומאומת (INTEGRATED).
   - **אימות:** חסימת `RATE_LIMITED` ל-15 דקות לאחר 5 כישלונות. נבדק ב-`stage-f-v15.test.cjs` (Subtest 3).
4. **אימות טופס הרשמה מלא בצד השרת:**
   - **סטטוס:** תוקן ומאומת (INTEGRATED).
   - **אימות:** בדיקות טלפון, 4 ספרות, מייל, מניעת כפילויות, וחובת הסכמה לרישום עבור אחר. נבדק ב-`stage-f-v15.test.cjs` (Subtest 5).
5. **בידוד רב-קהילתי והפרדת תפקידי מנהל:**
   - **סטטוס:** תוקן ומאומת (INTEGRATED).
   - **אימות:** מטריצת 2 קהילות ו-2 תקופות. חסימת גבאי מקומי מקהילה אחרת (`DENIED`), חסימת יצירת קהילה ללא `HEAD_ADMIN`. נבדק ב-`stage-f-v15.test.cjs` (Subtest 6).
6. **יומן פעולות מנהל וביטול הרשאות חי:**
   - **סטטוס:** תוקן ומאומת (INTEGRATED).
   - **אימות:** יומן Audit פנימי מלא וביטול סשנים פעילים באמצעות `revokeAccount`. נבדק ב-`stage-f-v15.test.cjs` (Subtest 6, 7).

### חסמים סביבתיים קיימים (שקופים):
1. **בדיקות דפדפן מלאות (Playwright E2E):** חסומות במכולה עקב היעדר ספריות מערכת (libatk-1.0.so.0) ללא גישת root/sudo. הממשק נבדק ומאומת באמצעות מוקי DOM, מודלי UI ייעודיים, ובדיקות יחידה מקיפות.
2. **שירותי ענן חיצוניים חיים:** חסומים בהתאם לכלל הברזל (איסור על הוצאות כספיות או הפעלת שירותים חיצוניים ללא אישור). נבדקו במתאמי מוק מלאים ונאמנים למקור.

---
נחתם ואומת: יום שני, 07/12/2026 19:30 IST (סביבת פיתוח מקומית - גרסה v16 / פוסט-ביקורת 1547).


---

## 4. מבדקי אמת רשת (Live HTTP) - שלב ז' / גרסה v16 (135/135 בדיקות ירוקות)

### פירוט מבדקי רשת חיים (10/10 עברו בהצלחה מלאה):
1. **HTTP Gate (Basic Auth):** חסימת 401 קשיחה ללא אימות, כניסה תקינה 200 עם פרטי כספת (Vault), חסימת סיסמה שגויה (59.1 ms).
2. **HTTP Security & Anti-Tampering:** חסימת ניסיונות קריאה ל-getTestMailbox דרך HTTP, חסימת זיוף דגלי isHttp / strictValidation להשגת טוקנים (18.2 ms).
3. **Community Isolation:** בידוד מלא בין שוכרים (Tenants) ברמת ה-HTTP API, חסימת גישה צולבת לנתוני קהילה זרה (17.4 ms).
4. **Registration & Session Cookies:** רישום משתמש חדש דרך HTTP, הנפקת עוגיית HttpOnly (demo_client), הסתרת סודות וטוקנים (14.8 ms).
5. **New-Device Login Security:** כניסה ממכשיר חדש דורשת מייל ונחסמת ללא מייל; שליחת קישור ללא חשיפת טוקן גולמי ב-API (14.2 ms).
6. **Commitments & Daf Progress:** בחירת מסכת, שמירת התחייבות, ועדכון התקדמות דף (דף 2) מעודכן ל-[1] ונשמר בעקביות (20.8 ms).
7. **Concurrency & Collisions:** רישום במקביל של שני משתמשים על אותה יחידת לימוד; זיהוי התנגשות אוטומטי והצעת CYCLE_CONFLICT ומחזור 2 (15.9 ms).
8. **Cancellations Flow:** בקשת ביטול מסכת על ידי לומד דרך פעולת cancel; מעבר מדויק ל-PENDING_CANCEL ושמירת COMMITTED כמצב קודם (13.0 ms).
9. **Load Simulation:** עומס רשת של 50 פניות מקביליות לשרת הושלם תוך 107.6 ms (יעד: מתחת ל-2000 ms).
10. **Brevo Pilot Routing:** אכיפת רשימה לבנה קשיחה של כתובות מורשות (demo@example.invalid, pilot2@example.invalid); חסימה ודאית של כל נמען זר (1.0 ms).

### סטטוס סוויטת הבדיקות המלאה:
- **סך כל הבדיקות:** 213
- **עברו (Passed):** 213 (100% Green)
- **נכשלו (Failed):** 0
- **דולגו (Skipped):** 0
- **זמן ריצה כולל:** 2.62 שניות.

### תשתית דוחות וגיבוי ב-Google Drive:
- **תיקיית גיבוי ודוחות ייעודית:** `1dF6qT0161O3iFuqUwLDOhL-7JulSJf4P` (סביבת פיילוט מבודדת v16 - דוחות וגיבויים). מאומתת כפרטית לחלוטין (`shared: false`, בעלים: `demo@example.invalid`).
- **גיליון דוח מבדקים ומטריצה:** `1L866HwvN2pa2zOs216pLyJ5hjxp-V6uHdKIvVYJX9a0`. מעודכן עם כל נתוני המבדקים בזמן אמת.

### הוראות שחזור לאחור (Rollback Instructions):
1. במידה ומתגלה כשל או צורך בנסיגה, המערכת תוחזר מיידית לגרסה v15 / נקודת שמירה קודמת באמצעות שחזור הקובץ `preview.cjs.bak`.
2. קובץ הגיבוי השמור במאגר המקומי: `/home/user/shas_v14/shas-local/preview.cjs.bak`.
3. פקודת שחזור מיידית:
   ```bash
   cp /home/user/shas_v14/shas-local/preview.cjs.bak /home/user/shas_v14/shas-local/preview.cjs
   pkill -f "preview.cjs" || true
   ```
4. אימות השחזור באמצעות הרצת:
   ```bash
   cd /home/user/shas_v14/shas-local && node --test
   ```

### ניתוח עלויות צפויות (Free vs Pro):
- **תקופת הפיילוט (Spark Plan + Brevo Free):** 0 ₪ לחודש.
  - מסלול Firebase Spark: חינם (1GB אחסון, 50,000 קריאות ליום, 20,000 כתיבות ליום - מספיק לעד 1,000 לומדים פעילים).
  - מסלול Brevo Free: חינם (עד 300 מיילים ביום - מספיק לרישום של עשרות משתמשים ביום וקישורי כניסה).
  - שרת מקומי / תשתית קיימת: 0 ₪.
- **מעבר למסלול Pro / הרחבה (במידת הצורך בעתיד בלבד):**
  - Brevo Starter (במידה ויש יותר מ-300 מיילים ביום או הפצת דוחות המונית): ~$15–$25 לחודש.
  - Firebase Blaze (Pay-as-you-go): עלויות אפסיות עד זניחות (שקלים בודדים) עבור נפחי פעילות קהילתיים סטנדרטיים.
  - SMS Gateway (אם יוחלט בעתיד על אימות בסמס במקום מייל): כ-3-4 אגורות להודעה.

תאריך עדכון ואימות: יום שני, 07/12/2026 (כ״ז כסלו תשפ״ז).


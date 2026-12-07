# ביקורת עצמאית מרוכזת – Snapshot 2444758

תאריך: 07.12.2026  
משימה: Contreal 239293, תגובה 1550  
מזהי קובץ שנבדקו: 1482603 ו-1483010

## אימות מסירה

- שני מזהי הקובץ הורדו ונמצאו זהים בבייטים.
- שם: `shas-pilot-snapshot-2444758.zip`.
- גודל: 313,025 בתים.
- SHA-256: `1043f0a5f759f509e7fe983bccd0a77ead06f11b3ec88c7cfe811287a3432cc0` – תואם לדיווח.
- 121 רשומות ZIP; אין path traversal ואין symlinks.
- המניפסט `manifest-v16-pilot-audit-1547.sha256` עבר 119/119.
- עותקי `src/preview.html` ו-`src/preview.cjs` זהים בבייטים לקובצי השורש.
- כל 61 קובצי CJS בשורש עברו `node --check`.
- לא נמצא private key, API key או token ממשי.

הערת עקיבות: הארכיון אינו כולל `.git` או קובץ provenance חתום שמכיל את commit `2444758`. לכן השיוך לקומיט מבוסס על שם הארכיון והודעת Contreal, ולא ניתן לאמת אותו קריפטוגרפית מתוך החבילה.

## בדיקות שסופקו

- `npm test`: 213/213 עברו, 0 כשלונות, 0 דילוגים.
- שש בדיקות הביקורת הקודמות עברו 6/6:
  1. `success:false` אינו מציג SAVED.
  2. retry מוצלח מנקה OFFLINE.
  3. idempotency נשמר בהצעת מחזור חלופי.
  4. שם CSV לפי Asia/Jerusalem.
  5. cookie מסומן Secure.
  6. כותרות אבטחת דפדפן קיימות.

## רגרסיה ממוקדת חדשה

קובץ: `targeted-regression-2444758.test.cjs`  
SHA-256: `f46c43743c18e5752605d4acf044989b6cebe1dca0c932d7d77a327efca4533d`

תוצאה: 1/4 עבר, 3/4 נכשלו.

### עבר: כותרות ועוגייה דרך HTTP אמיתי

שרת loopback אמיתי החזיר CSP עם `frame-ancestors 'none'`, ‏`nosniff`, ‏`X-Frame-Options: DENY`, ‏`Referrer-Policy: no-referrer`, ועוגיית סשן עם `HttpOnly; SameSite=Strict; Secure`.

### נכשל P1: כשל שמירה מקביל מוסתר על ידי הצלחה מאוחרת

שתי מוטציות באותו scope הופעלו במקביל. הראשונה נכשלה ברשת והציגה OFFLINE; לאחר שהשנייה הצליחה, החיווי השתנה ל-"נשמר" למרות שקיימת פעולה שנכשלה.

שורש: `lastMutationFailed` הוא boolean גלובלי. כל הצלחה מבצעת `lastMutationFailed=false`, גם אם פעולה מקבילה אחרת נכשלה.

נדרש: מעקב לפי mutation/action id ו-scope. מצב סופי SAVED רק אם כל המוטציות הרלוונטיות מאז נקודת האישור הסתיימו בהצלחה. כשל לא יימחק על ידי פעולה מקבילה אחרת; המשתמש צריך retry/ack לפעולה שנכשלה.

### נכשל P1: כשל עסקי מקביל `success:false` מוסתר

אותו כשל שוחזר כאשר המוטציה הראשונה החזירה `j.ok=true` אך `data.success=false`, ולאחריה הסתיימה מוטציה מקבילה בהצלחה. המצב הסופי הוצג "נשמר".

נדרש אותו מנגנון per-operation, ובדיקה לשני סדרי הסיום: failure→success ו-success→failure.

### נכשל P0/P1 אבטחה: reconcile פתוח ללקוח אנונימי

בשרת HTTP עם `openAccess:true`, לקוח ללא סשן שלח:

`{ action: "reconcile" }`

פונקציית `options.reconcile()` נקראה בפועל פעם אחת והשרת החזיר הצלחה. המסלול מטופל ב-`preview.cjs` לפני `dispatch` ולפני `Auth.authorize`.

סיכון: כל גולש יכול לכפות משיכת מצב מהענן/איפוס מצב מקומי, להפעיל עומס, או להתערב בהתאוששות ממצב frozen.

נדרש:
- לא לחשוף `reconcile` ציבורי; עדיף endpoint תפעולי נפרד שאינו ב-API הציבורי.
- אם נשאר API: דרישת HEAD_ADMIN עם session תקף ו-adminVerified, אימות scope, CSRF/Origin לפי הארכיטקטורה, rate limit, audit log, וללא חריג שמאפשר אותו כאשר המערכת frozen לפני אימות הרשאה.
- בדיקות HTTP של guest/member/local admin/head admin והרשאה מבוטלת.

## פערי מסירה שלא נסגרו

1. Zero PII לא הושג בארכיון: עדיין קיימות כתובות ממשיות ב-`mail.cjs`, `preview.cjs`, `preview.html` ו-`REMAINING-LIMITATIONS.md`, כולל fallback allowlist. תמיכה במשתני סביבה אינה מסירה את ה-PII מהמקור.
2. מסמכי האמת עדיין סותרים:
   - `README-local.md`: live delivery disconnected.
   - `REMAINING-LIMITATIONS.md`: Brevo/Drive/Firebase אומתו ופועלים.
   - `PENDING-USER-ACTIONS.md`: עדיין מבקש לפתוח Brevo ו-Firebase.
   - מטריצת 134 מסמנת סעיפים רלוונטיים `MOCK_COMPLETE` וחיבור חי מוקפא.
3. נדרש מסמך מצב יחיד שמבדיל בין live verified, local verified, mock, blocked ופעולת משתמש נדרשת.

## מסקנה

ששת תיקוני ביקורת 1547 עברו, אך הגרסה אינה מועמדת לפריסה: קיימים כשל P1 בחיווי שמירות מקבילות וחשיפת reconcile אנונימית ברמת P0/P1. יש לתקן בלי להחליש בדיקות, להריץ 213 קיימות ואת קובץ הרגרסיה החדש, לעדכן תיעוד/PII/provenance, ולמסור snapshot חדש. אין אישור פריסה או הוצאות.

// Isolated adapter: no network unless an explicitly injected transport is used.
const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const envRecipients = (process.env.SHAS_ALLOWED_RECIPIENTS || process.env.SHAS_PILOT_ALLOWED_EMAILS || '')
  .split(',')
  .map(e => e.trim().toLowerCase())
  .filter(Boolean);

const APPROVED_PILOT_RECIPIENTS = new Set(
  envRecipients.length > 0
    ? envRecipients
    : ['demo@example.invalid', 'pilot2@example.invalid']
);

function message({ email, token, baseUrl, sender }) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^[a-f0-9]{64}$/.test(token)) throw Error('INVALID_MAIL');
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:' || url.username || url.password) throw Error('INVALID_ORIGIN');
  url.pathname = '/';
  url.search = '';
  url.hash = 'login=' + token;
  return {
    sender,
    to: [{ email }],
    subject: 'קישור כניסה לאזור האישי - חלוקת הש״ס [' + new Date().toLocaleTimeString('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ']',
    htmlContent: `<div dir="rtl" lang="he"><h2>כניסה לאזור האישי</h2><p>הקישור אישי, חד-פעמי ובתוקף לשבעה ימים.</p><p><a href="${escape(url.href)}">כניסה לאזור האישי</a></p><p>אם לא ביקשת כניסה, ניתן להתעלם מהודעה זו.</p></div>`
  };
}

function brevo({ apiKey, transport, allowedRecipients = null, enforceWhitelist = false }) {
  if (!apiKey || typeof transport !== 'function') throw Error('MAIL_NOT_CONFIGURED');
  const isOpenAccess = process.env.SHAS_OPEN_ACCESS === '1';
  const isEnforced = !isOpenAccess && (enforceWhitelist || (process.env.SHAS_ENFORCE_MAIL_WHITELIST === 'true'));
  const allowed = allowedRecipients instanceof Set ? allowedRecipients :
    Array.isArray(allowedRecipients) ? new Set(allowedRecipients.map(e => String(e).toLowerCase().trim())) :
    APPROVED_PILOT_RECIPIENTS;

  return async payload => {
    if (isEnforced) {
      const recipients = Array.isArray(payload.to) ? payload.to : [{ email: payload.to }];
      for (const r of recipients) {
        const em = (typeof r === 'string' ? r : (r && r.email) || '').toLowerCase().trim();
        if (!allowed.has(em)) {
          throw Error('MAIL_ROUTING_RESTRICTED: Recipient not in approved pilot test whitelist: ' + em);
        }
      }
    }
    const response = await transport('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!response.ok) throw Error('MAIL_DELIVERY_FAILED');
    return true;
  };
}

module.exports = {
  message,
  brevo,
  APPROVED_PILOT_RECIPIENTS
};


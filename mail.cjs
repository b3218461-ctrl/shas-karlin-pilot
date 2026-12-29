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

// מעטפת אחידה לכל המיילים, באותו עיצוב של התזכורת השבועית
const mailButton = (href, text) => `<p style="text-align:center;margin:26px 0;"><a href="${escape(href)}" style="background-color:#0b1a30;color:#d4af37;padding:13px 28px;text-decoration:none;border-radius:6px;font-weight:bold;display:inline-block;border:1px solid #d4af37;font-size:17px;">${escape(text)}</a></p>`;
function layout(body, footer = '') {
  return `<div dir="rtl" lang="he" style="font-family:Arial,sans-serif;font-size:16px;line-height:1.6;color:#1a1a1a;max-width:600px;margin:0 auto;border:1px solid #d4af37;border-radius:8px;padding:24px;background-color:#fdfdfd;text-align:right;"><div style="text-align:center;border-bottom:2px solid #d4af37;padding-bottom:12px;margin-bottom:18px;"><strong style="color:#0b1a30;font-size:22px;">חלוקת הש״ס</strong><div style="color:#666;">בית הכנסת בית אהרן וישראל - גרין פארק</div></div>${body}${footer ? `<div style="border-top:1px solid #eee;margin-top:22px;padding-top:12px;font-size:14px;color:#666;text-align:center;">${footer}</div>` : ''}</div>`;
}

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
    htmlContent: layout('<h2 style="margin:0 0 10px;color:#0b1a30;">כניסה לאזור האישי</h2><p>הקישור אישי, חד-פעמי ובתוקף לשבעה ימים.</p>' + mailButton(url.href, 'כניסה לאזור האישי') + '<p>אם לא ביקשתם להיכנס, אפשר להתעלם מההודעה הזו.</p>')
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
  layout,
  mailButton,
  message,
  brevo,
  APPROVED_PILOT_RECIPIENTS
};


// Local synthetic data only. Trusted operator checkpoint, not a public endpoint.
const fs = require('node:fs'), { randomUUID } = require('node:crypto');
const { Engine, hash } = require('./engine.cjs');
const { Auth } = require('./auth.cjs');
const { Outbox } = require('./outbox.cjs');
const { MockFirebase, MockBrevo, MockSheets, MockDrive } = require('./adapters.cjs');

function save(engine, path, auth = null, extra = null) {
  const data = auth ? { engine: engine.snapshot(), auth: auth.snapshot() } : engine.snapshot();
  if (extra && auth) {
    if (extra.outbox) data.outbox = extra.outbox.snapshot();
    if (extra.firebase) data.firebase = extra.firebase.snapshot();
    if (extra.sheets) data.sheets = extra.sheets.snapshot();
    if (extra.drive) data.drive = extra.drive.snapshot();
    if (extra.meta) data.meta = extra.meta;
    if (extra.tickets) data.tickets = extra.tickets;
    if (extra.auditLog) data.auditLog = extra.auditLog;
  }
  const payload = JSON.stringify(data);
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify({ payload, sha256: hash(payload) }), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, path);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

function load(path) {
  const { payload, sha256 } = JSON.parse(fs.readFileSync(path, 'utf8'));
  if (typeof payload !== 'string' || hash(payload) !== sha256) throw Error('CHECKPOINT_CORRUPT');
  const parsed = JSON.parse(payload);
  if (parsed.engine && parsed.auth) {
    const res = { engine: Engine.restore(parsed.engine), auth: Auth.restore(parsed.auth) };
    if (parsed.outbox) res.outbox = Outbox.restore(parsed.outbox);
    if (parsed.firebase) res.firebase = MockFirebase.restore(parsed.firebase);
    if (parsed.sheets) res.sheets = MockSheets.restore(parsed.sheets);
    if (parsed.drive) res.drive = MockDrive.restore(parsed.drive);
    if (parsed.meta) res.meta = parsed.meta;
    if (parsed.tickets) res.tickets = parsed.tickets;
    if (parsed.auditLog) res.auditLog = parsed.auditLog;
    return res;
  }
  return Engine.restore(parsed);
}

module.exports = { save, load };


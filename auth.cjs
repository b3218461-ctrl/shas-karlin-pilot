// Local simulation only; no real email delivery or production authentication.
const { randomBytes, createHash } = require('node:crypto');
const digest = s => createHash('sha256').update(s).digest('hex');

class Auth {
  #members = new Map();
  #tokens = new Map();
  #sessions = new Map();
  #revocations = new Set();
  #rememberedDevices = new Map();
  #rateLimits = new Map();

  constructor(clock = Date.now) {
    this.clock = clock;
  }

  // Trusted fixture provisioning only, never exposed to clients.
  provision(account, community, role = 'MEMBER', verified = true, options = {}) {
    if (!['MEMBER', 'LOCAL_ADMIN', 'HEAD_ADMIN'].includes(role)) throw Error('INVALID_ROLE');
    const memberData = {
      role,
      verified,
      adminPasswordHash: options.adminPassword ? digest(options.adminPassword) : null,
      name: options.name || options.profile?.name || null,
      phone: options.phone || options.profile?.phone || null,
      email: options.email || options.profile?.email || null,
      anonymous: Boolean(options.anonymous || options.profile?.anonymous),
      profile: options.profile || {
        name: options.name || null,
        phone: options.phone || null,
        email: options.email || null,
        anonymous: Boolean(options.anonymous || options.profile?.anonymous)
      }
    };
    this.#members.set(JSON.stringify([account, community]), memberData);
    if (!verified) {
      this.revokeAccount(account, community);
    }
  }

  getMember(account, community) {
    if (!account) return null;
    return this.#members.get(JSON.stringify([account, community])) || null;
  }

  issueLink(account, community) {
    const m = this.#members.get(JSON.stringify([account, community]));
    if (!m?.verified) throw Error('DENIED');
    const token = randomBytes(32).toString('hex');
    this.#tokens.set(digest(token), { account, community, expires: this.clock() + 7 * 86400000 });
    return token;
  }

  consumeLink(token) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw Error('INVALID_LINK');
    const k = digest(token), r = this.#tokens.get(k);
    if (!r || r.expires <= this.clock()) throw Error('INVALID_LINK');
    this.#tokens.delete(k);
    const m = this.#members.get(JSON.stringify([r.account, r.community]));
    if (!m?.verified) throw Error('DENIED');
    const session = randomBytes(32).toString('hex');
    // If admin password configured, adminVerified is false until extra verification; otherwise true for backward compatibility
    const adminVerified = !m.adminPasswordHash;
    this.#sessions.set(digest(session), { ...r, expires: this.clock() + 3600000, adminVerified });
    return session;
  }

  identity(session, community) {
    if (typeof session !== 'string') throw Error('DENIED');
    const k = digest(session);
    if (this.#revocations.has(k)) throw Error('DENIED');
    const s = this.#sessions.get(k);
    if (!s || s.expires <= this.clock()) throw Error('DENIED');
    const sessionComm = s.community;
    const sessionMember = this.#members.get(JSON.stringify([s.account, sessionComm]));
    if (!sessionMember?.verified) throw Error('DENIED');

    if (community && community !== sessionComm) {
      if (sessionMember.role === 'HEAD_ADMIN') {
        return s.account;
      }
      const targetMember = this.#members.get(JSON.stringify([s.account, community]));
      if (targetMember?.verified) {
        return s.account;
      }
      throw Error('DENIED');
    }
    return s.account;
  }

  revoke(session) {
    if (typeof session === 'string') {
      const k = digest(session);
      this.#sessions.delete(k);
      this.#revocations.add(k);
    }
  }

  revokeAccount(account, community = null) {
    for (const [k, s] of this.#sessions.entries()) {
      if (s.account === account && (!community || s.community === community)) {
        this.#sessions.delete(k);
        this.#revocations.add(k);
      }
    }
  }

  revokeRole(account, community) {
    this.provision(account, community, 'MEMBER', false);
    this.revokeAccount(account, community);
  }

  verifyAdmin(session, password) {
    if (typeof session !== 'string') throw Error('DENIED');
    const k = digest(session);
    if (this.#revocations.has(k)) throw Error('DENIED');
    const s = this.#sessions.get(k);
    if (!s || s.expires <= this.clock()) throw Error('DENIED');
    const m = this.#members.get(JSON.stringify([s.account, s.community]));
    if (!m?.verified || !['LOCAL_ADMIN', 'HEAD_ADMIN'].includes(m.role)) throw Error('DENIED');
    if (!m.adminPasswordHash || typeof password !== 'string' || digest(password) !== m.adminPasswordHash) {
      throw Error('ADMIN_VERIFICATION_FAILED');
    }
    s.adminVerified = true;
    return true;
  }

  sessionCommunity(session) {
    if (typeof session !== 'string') return null;
    const k = digest(session);
    if (this.#revocations.has(k)) return null;
    const s = this.#sessions.get(k);
    if (!s || s.expires <= this.clock()) return null;
    return s.community;
  }

  sessionAccount(session) {
    if (typeof session !== 'string') return null;
    const k = digest(session);
    if (this.#revocations.has(k)) return null;
    const s = this.#sessions.get(k);
    if (!s || s.expires <= this.clock()) return null;
    return s.account;
  }

  memberCommunities(account) {
    const res = [];
    for (const [keyStr, m] of this.#members.entries()) {
      if (m.verified) {
        const [acc, comm] = JSON.parse(keyStr);
        if (acc === account) res.push(comm);
      }
    }
    return res;
  }

  authorize(session, action, community, owner) {
    if (typeof session !== 'string') throw Error('DENIED');
    const k = digest(session);
    if (this.#revocations.has(k)) throw Error('DENIED');
    const s = this.#sessions.get(k);
    if (!s || s.expires <= this.clock()) throw Error('DENIED');
    const m = this.#members.get(JSON.stringify([s.account, s.community]));
    if (!m?.verified) throw Error('DENIED');

    const self = ['READ_OWN', 'UPDATE_OWN', 'CREATE_OBLIGATION', 'REQUEST_CANCEL'];
    const admin = ['READ_MEMBER', 'UPDATE_MEMBER', 'APPROVE_CANCEL', 'REGISTER_MEMBER', 'CREATE_PERIOD', 'SET_PERIOD_STATUS'];
    const headAdmin = ['CREATE_COMMUNITY', 'MANAGE_GLOBAL_SETTINGS', 'VIEW_GLOBAL_AUDIT', 'ADMIN_RECONCILE'];

    if (headAdmin.includes(action)) {
      if (m.role === 'HEAD_ADMIN') {
        if (m.adminPasswordHash && !s.adminVerified) throw Error('DENIED');
        return s.account;
      }
      throw Error('DENIED');
    }

    if (s.community !== community) {
      if (m.role !== 'HEAD_ADMIN') throw Error('DENIED');
    }

    if (self.includes(action) && owner === s.account) return s.account;
    if (admin.includes(action) && ['LOCAL_ADMIN', 'HEAD_ADMIN'].includes(m.role)) {
      if (m.adminPasswordHash && !s.adminVerified) throw Error('DENIED');
      return s.account;
    }
    throw Error('DENIED');
  }

  checkRateLimit(key) {
    const record = this.#rateLimits.get(key);
    if (!record) return;
    const now = this.clock();
    if (record.lockedUntil && record.lockedUntil > now) throw Error('RATE_LIMITED');
    if (now - record.firstAttempt > 900000) {
      this.#rateLimits.delete(key);
    }
  }

  recordFailedAttempt(key) {
    const now = this.clock();
    let record = this.#rateLimits.get(key);
    if (!record || now - record.firstAttempt > 900000) {
      record = { count: 1, firstAttempt: now, lockedUntil: null };
    } else {
      record.count++;
    }
    if (record.count >= 5) {
      record.lockedUntil = now + 900000;
    }
    this.#rateLimits.set(key, record);
  }

  getRateLimitsMap() { return Array.from(this.#rateLimits.entries()); }
  setRateLimitsMap(entries) { this.#rateLimits = new Map(entries); }

  resetRateLimit(key) {
    this.#rateLimits.delete(key);
  }

  rememberDevice(account, deviceId) {
    if (!deviceId) return;
    this.#rememberedDevices.set(JSON.stringify([account, deviceId]), { approvedAt: this.clock() });
  }

  isDeviceRemembered(account, deviceId) {
    if (!deviceId) return false;
    return this.#rememberedDevices.has(JSON.stringify([account, deviceId]));
  }

  forgetDevice(account, deviceId) {
    this.#rememberedDevices.delete(JSON.stringify([account, deviceId]));
  }

  snapshot() {
    return {
      version: 1,
      members: Array.from(this.#members.entries()),
      tokens: Array.from(this.#tokens.entries()),
      sessions: Array.from(this.#sessions.entries()),
      revocations: Array.from(this.#revocations),
      rememberedDevices: Array.from(this.#rememberedDevices.entries()),
      rateLimits: Array.from(this.#rateLimits.entries())
    };
  }

  static restore(snapshot, clock = Date.now) {
    if (!snapshot || snapshot.version !== 1) throw Error('INVALID_AUTH_SNAPSHOT');
    const a = new Auth(clock);
    a.#members = new Map(snapshot.members || []);
    a.#tokens = new Map(snapshot.tokens || []);
    a.#sessions = new Map(snapshot.sessions || []);
    a.#revocations = new Set(snapshot.revocations || []);
    a.#rememberedDevices = new Map(snapshot.rememberedDevices || []);
    a.#rateLimits = new Map(snapshot.rateLimits || []);
    return a;
  }
}

module.exports = { Auth };

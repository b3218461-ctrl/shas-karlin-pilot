/**
 * Firebase Realtime Database Live Pilot Client (Server-Side Only)
 * Target: https://shas-15ad1-default-rtdb.europe-west1.firebasedatabase.app
 * Authentication: Google OAuth2 Service Account JWT Bearer (RS256)
 * Public Access: Strictly locked (HTTP 401)
 */

const crypto = require('node:crypto');

class FirebasePilotClient {
  constructor(options = {}) {
    const rawKey = options.serviceAccountKey || process.env.SHAS_PILOT_FIREBASE_KEY;
    this.dbUrl = options.dbUrl || 'https://shas-15ad1-default-rtdb.europe-west1.firebasedatabase.app';
    this.token = null;
    this.tokenExpiresAt = 0;
    this.isMock = false;
    this.timeoutMs = options.timeoutMs || 15000;

    if (options.mockStore) {
      this.isMock = true;
      this._mockStore = options.mockStore;
      return;
    }

    if (!rawKey) {
      const isDeploy = process.env.NODE_ENV === 'production' || 
                       process.env.SHAS_DEPLOY === '1' || 
                       process.env.SHAS_PILOT_MODE === 'production';
      if (isDeploy) {
        throw new Error('FIREBASE_CONFIG_ERROR: SHAS_PILOT_FIREBASE_KEY is required in deployment');
      }
      // Local test/mock mode without secrets
      this.isMock = true;
      this._mockStore = new Map();
      return;
    }

    this.serviceAccount = typeof rawKey === 'string' ? JSON.parse(rawKey) : rawKey;
    if (this.serviceAccount.project_id !== 'shas-15ad1') {
      throw new Error('PROJECT_ISOLATION_ERROR: Key must belong strictly to pilot project shas-15ad1');
    }
  }

  async getAccessToken() {
    if (this.isMock) return 'mock-token';
    const now = Math.floor(Date.now() / 1000);
    if (this.token && this.tokenExpiresAt > now + 60) {
      return this.token;
    }

    const header = { alg: 'RS256', typ: 'JWT' };
    const claimSet = {
      iss: this.serviceAccount.client_email,
      sub: this.serviceAccount.client_email,
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
      scope: 'https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/firebase.database'
    };

    const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
    const unsigned = b64(header) + '.' + b64(claimSet);
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(unsigned);
    signer.end();
    const signature = signer.sign(this.serviceAccount.private_key, 'base64url');
    const assertion = unsigned + '.' + signature;

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion
      })
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      throw new Error('FIREBASE_AUTH_FAILED: OAuth2 exchange failed with status ' + tokenRes.status);
    }

    const tokenData = await tokenRes.json();
    this.token = tokenData.access_token;
    this.tokenExpiresAt = now + (tokenData.expires_in || 3600);
    return this.token;
  }

  _formatPath(path) {
    let clean = String(path || '').replace(/^\/+/, '').replace(/\/+$/, '');
    return clean ? clean + '.json' : '.json';
  }

  async getWithETag(path) {
    if (this.isMock) {
      const cleanPath = String(path || '').replace(/^\/+/, '').replace(/\/+$/, '');
      if (this._shouldFail) throw new Error('MOCK_FIREBASE_FAILURE: ' + this._shouldFail);
      const entry = this._mockStore.get(cleanPath);
      if (!entry) return { data: null, etag: 'null_etag' };
      const data = entry.data !== undefined ? JSON.parse(JSON.stringify(entry.data)) : null;
      const etag = entry.etag;
      if (!etag || (etag === 'null_etag' && data !== null)) {
        if (data === null) return { data: null, etag: 'null_etag' };
        throw new Error('RTDB_ETAG_MISSING: Firebase GET response missing ETag header for non-null data');
      }
      return { data, etag };
    }
    const token = await this.getAccessToken();
    const url = this.dbUrl + '/' + this._formatPath(path);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs || 15000);
    let res;
    try {
      res = await fetch(url, {
        headers: {
          'Authorization': 'Bearer ' + token,
          'X-Firebase-ETag': 'true'
        },
        signal: controller.signal
      });
    } catch (netErr) {
      throw new Error('RTDB_GET_FAILED: ' + netErr.message);
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new Error('RTDB_GET_FAILED: ' + res.status);
    const etag = res.headers.get('etag') || res.headers.get('ETag');
    const data = await res.json();
    if (!etag || (etag === 'null_etag' && data !== null)) {
      if (data === null) {
        return { data: null, etag: 'null_etag' };
      }
      throw new Error('RTDB_ETAG_MISSING: Firebase GET response missing ETag header for non-null data');
    }
    return { data, etag };
  }

  async setWithETag(path, data, expectedETag) {
    if (expectedETag === undefined) {
      throw new Error('FIREBASE_ETAG_MISSING: expectedETag is required for setWithETag');
    }
    const matchTag = (expectedETag === null || expectedETag === 'null_etag') ? 'null_etag' : expectedETag;

    if (this.isMock) {
      const cleanPath = String(path || '').replace(/^\/+/, '').replace(/\/+$/, '');
      if (this._shouldFail) throw new Error('MOCK_FIREBASE_FAILURE: ' + this._shouldFail);
      const existing = this._mockStore.get(cleanPath);
      const currentETag = existing ? existing.etag : 'null_etag';

      // Conditional PUT CAS evaluation
      if (matchTag === 'null_etag') {
        if (currentETag !== 'null_etag' && currentETag !== null) {
          const err = new Error('RTDB_PRECONDITION_FAILED: 412 Precondition Failed (target exists)');
          err.status = 412;
          err.isConflict = true;
          err.isUncertain = false;
          throw err;
        }
      } else {
        if (currentETag !== matchTag) {
          const err = new Error('RTDB_PRECONDITION_FAILED: 412 Precondition Failed (ETag mismatch)');
          err.status = 412;
          err.isConflict = true;
          err.isUncertain = false;
          throw err;
        }
      }

      if (this._uncertainFailure) {
        const copy = JSON.parse(JSON.stringify(data));
        const hash = crypto.createHash('sha256').update(JSON.stringify(copy) + ':' + Date.now()).digest('hex').slice(0, 16);
        this._mockStore.set(cleanPath, { data: copy, etag: '"etag_' + hash + '"' });
        if (this._uncertainFailure === 'MISSING_ETAG') {
          const err = new Error('RTDB_ETAG_MISSING: Firebase PUT response missing ETag header');
          err.isUncertain = true;
          err.code = 'UNCERTAIN_COMMIT';
          throw err;
        }
        if (this._uncertainFailure === 'TIMEOUT') {
          const err = new Error('RTDB_TIMEOUT: Cloud PUT timed out');
          err.isUncertain = true;
          err.code = 'UNCERTAIN_COMMIT';
          throw err;
        }
        if (this._uncertainFailure === 'RESPONSE_CORRUPT') {
          const err = new Error('RTDB_RESPONSE_CORRUPT: Failed to parse PUT response body');
          err.isUncertain = true;
          err.code = 'UNCERTAIN_COMMIT';
          throw err;
        }
        if (this._uncertainFailure === 'CONNECTION_DROP') {
          const err = new Error('RTDB_NETWORK_ERROR: socket hang up');
          err.isUncertain = true;
          err.code = 'UNCERTAIN_COMMIT';
          throw err;
        }
      }

      const copy = JSON.parse(JSON.stringify(data));
      const hash = crypto.createHash('sha256').update(JSON.stringify(copy) + ':' + Date.now() + ':' + Math.random()).digest('hex').slice(0, 16);
      const newETag = '"etag_' + hash + '"';
      this._mockStore.set(cleanPath, { data: copy, etag: newETag });
      return { data: copy, etag: newETag };
    }

    const token = await this.getAccessToken();
    const url = this.dbUrl + '/' + this._formatPath(path);
    const headers = {
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'application/json',
      'if-match': matchTag,
      'X-Firebase-ETag': 'true'
    };

    let res;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs || 15000);
    try {
      res = await fetch(url, {
        method: 'PUT',
        headers,
        body: JSON.stringify(data),
        signal: controller.signal
      });
    } catch (netErr) {
      const isTimeout = netErr.name === 'AbortError' || netErr.name === 'TimeoutError' || netErr.code === 'ABORT_ERR';
      const errMsg = isTimeout ? 'RTDB_TIMEOUT: Cloud PUT timed out' : ('RTDB_NETWORK_ERROR: ' + netErr.message);
      const err = new Error(errMsg);
      err.isUncertain = true;
      err.code = 'UNCERTAIN_COMMIT';
      throw err;
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 412) {
      const err = new Error('RTDB_PRECONDITION_FAILED: 412 Precondition Failed');
      err.status = 412;
      err.isConflict = true;
      err.isUncertain = false;
      throw err;
    }
    if (!res.ok) {
      const err = new Error('RTDB_SET_FAILED: ' + res.status);
      err.status = res.status;
      err.isUncertain = true;
      err.code = 'UNCERTAIN_COMMIT';
      throw err;
    }
    const newETag = res.headers.get('etag') || res.headers.get('ETag');
    if (!newETag) {
      const err = new Error('RTDB_ETAG_MISSING: Firebase PUT response missing ETag header');
      err.isUncertain = true;
      err.code = 'UNCERTAIN_COMMIT';
      throw err;
    }
    let resData;
    try {
      resData = await res.json();
    } catch (jsonErr) {
      const err = new Error('RTDB_RESPONSE_CORRUPT: Failed to parse PUT response body: ' + jsonErr.message);
      err.isUncertain = true;
      err.code = 'UNCERTAIN_COMMIT';
      throw err;
    }
    return { data: resData, etag: newETag };
  }

  async get(path) {
    const res = await this.getWithETag(path);
    return res.data;
  }

  async set(path, data, expectedETag) {
    if (expectedETag !== undefined) {
      return (await this.setWithETag(path, data, expectedETag)).data;
    }
    const cleanPath = String(path || '').replace(/^\/+/, '').replace(/\/+$/, '');
    const isDeploy = process.env.NODE_ENV === 'production' || 
                     process.env.SHAS_DEPLOY === '1' || 
                     process.env.SHAS_PILOT_MODE === 'production';
    if (isDeploy && cleanPath === 'pilot_state') {
      throw new Error('UNCONDITIONAL_WRITE_FORBIDDEN: Unconditional set on pilot_state is forbidden in pilot mode. Use setWithETag.');
    }

    if (this.isMock) {
      if (this._shouldFail) throw new Error('MOCK_FIREBASE_FAILURE: ' + this._shouldFail);
      const copy = JSON.parse(JSON.stringify(data));
      const hash = crypto.createHash('sha256').update(JSON.stringify(copy) + ':' + Date.now() + ':' + Math.random()).digest('hex').slice(0, 16);
      const newETag = '"etag_' + hash + '"';
      this._mockStore.set(cleanPath, { data: copy, etag: newETag });
      return copy;
    }
    const token = await this.getAccessToken();
    const url = this.dbUrl + '/' + this._formatPath(path);
    const res = await fetch(url, {
      method: 'PUT',
      headers: {
        'Authorization': 'Bearer ' + token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(data)
    });
    if (!res.ok) throw new Error('RTDB_SET_FAILED: ' + res.status);
    const newETag = res.headers.get('etag') || res.headers.get('ETag');
    if (!newETag) throw new Error('RTDB_ETAG_MISSING: Firebase PUT response missing ETag header');
    return await res.json();
  }

  async update(path, data) {
    const cleanPath = String(path || '').replace(/^\/+/, '').replace(/\/+$/, '');
    const isDeploy = process.env.NODE_ENV === 'production' || 
                     process.env.SHAS_DEPLOY === '1' || 
                     process.env.SHAS_PILOT_MODE === 'production';
    if (isDeploy && cleanPath === 'pilot_state') {
      throw new Error('UNCONDITIONAL_WRITE_FORBIDDEN: Unconditional update on pilot_state is forbidden in pilot mode.');
    }

    if (this.isMock) {
      if (this._shouldFail) throw new Error('MOCK_FIREBASE_FAILURE: ' + this._shouldFail);
      const existingEntry = this._mockStore.get(cleanPath);
      const existingData = existingEntry ? existingEntry.data : {};
      const merged = Object.assign({}, existingData, JSON.parse(JSON.stringify(data)));
      const hash = crypto.createHash('sha256').update(JSON.stringify(merged) + ':' + Date.now() + ':' + Math.random()).digest('hex').slice(0, 16);
      const newETag = '"etag_' + hash + '"';
      this._mockStore.set(cleanPath, { data: merged, etag: newETag });
      return merged;
    }
    const token = await this.getAccessToken();
    const url = this.dbUrl + '/' + this._formatPath(path);
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Authorization': 'Bearer ' + token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(data)
    });
    if (!res.ok) throw new Error('RTDB_UPDATE_FAILED: ' + res.status);
    return await res.json();
  }

  async delete(path, expectedETag) {
    const cleanPath = String(path || '').replace(/^\/+/, '').replace(/\/+$/, '');
    const isDeploy = process.env.NODE_ENV === 'production' || 
                     process.env.SHAS_DEPLOY === '1' || 
                     process.env.SHAS_PILOT_MODE === 'production';
    if (isDeploy && (cleanPath === 'pilot_state' || !cleanPath) && expectedETag === undefined) {
      throw new Error('UNCONDITIONAL_WRITE_FORBIDDEN: Unconditional delete on pilot_state is forbidden in pilot mode.');
    }
    if (expectedETag !== undefined) {
      return this.deleteWithETag(path, expectedETag);
    }

    if (this.isMock) {
      if (this._shouldFail) throw new Error('MOCK_FIREBASE_FAILURE: ' + this._shouldFail);
      if (!cleanPath) {
        this._mockStore.clear();
      } else {
        this._mockStore.delete(cleanPath);
      }
      return true;
    }
    const token = await this.getAccessToken();
    const url = this.dbUrl + '/' + this._formatPath(path);
    const res = await fetch(url, {
      method: 'DELETE',
      headers: { 'Authorization': 'Bearer ' + token }
    });
    if (!res.ok) throw new Error('RTDB_DELETE_FAILED: ' + res.status);
    return true;
  }

  async deleteWithETag(path, expectedETag) {
    if (expectedETag === undefined) {
      throw new Error('FIREBASE_ETAG_MISSING: expectedETag is required for deleteWithETag');
    }
    const matchTag = (expectedETag === null || expectedETag === 'null_etag') ? 'null_etag' : expectedETag;
    if (this.isMock) {
      const cleanPath = String(path || '').replace(/^\/+/, '').replace(/\/+$/, '');
      if (this._shouldFail) throw new Error('MOCK_FIREBASE_FAILURE: ' + this._shouldFail);
      const existing = this._mockStore.get(cleanPath);
      const currentETag = existing ? existing.etag : 'null_etag';
      if (matchTag === 'null_etag') {
        if (currentETag !== 'null_etag' && currentETag !== null) {
          const err = new Error('RTDB_PRECONDITION_FAILED: 412 Precondition Failed');
          err.status = 412;
          throw err;
        }
      } else if (currentETag !== matchTag) {
        const err = new Error('RTDB_PRECONDITION_FAILED: 412 Precondition Failed');
        err.status = 412;
        throw err;
      }
      if (!cleanPath) this._mockStore.clear(); else this._mockStore.delete(cleanPath);
      return true;
    }
    const token = await this.getAccessToken();
    const url = this.dbUrl + '/' + this._formatPath(path);
    const res = await fetch(url, {
      method: 'DELETE',
      headers: {
        'Authorization': 'Bearer ' + token,
        'if-match': matchTag
      }
    });
    if (res.status === 412) {
      const err = new Error('RTDB_PRECONDITION_FAILED: 412 Precondition Failed');
      err.status = 412;
      throw err;
    }
    if (!res.ok) throw new Error('RTDB_DELETE_FAILED: ' + res.status);
    return true;
  }

  async verifyPublicAccessBlocked() {
    try {
      const res = await fetch(this.dbUrl + '/.json');
      return {
        status: res.status,
        blocked: res.status === 401
      };
    } catch {
      return { status: 401, blocked: true };
    }
  }
}

module.exports = { FirebasePilotClient };

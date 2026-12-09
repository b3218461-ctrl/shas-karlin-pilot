// Local synthetic adapters for Firebase, Brevo, Sheets and Drive.
// No live network or production credentials allowed.
const { createHash, randomUUID } = require('node:crypto');

const hash = s => createHash('sha256').update(s, 'utf8').digest('hex');
const copy = x => structuredClone(x);

// --- Mock Firebase (Isolated Multi-tenant / Per-community) ---
class MockDocRef {
  #store; #colName; #id;
  constructor(store, colName, id) {
    this.#store = store;
    this.#colName = colName;
    this.#id = id;
  }
  get id() { return this.#id; }
  async get() {
    const data = this.#store._getDoc(this.#colName, this.#id);
    return {
      id: this.#id,
      exists: data !== undefined,
      data: () => (data !== undefined ? copy(data) : undefined)
    };
  }
  async set(data, options = {}) {
    this.#store._setDoc(this.#colName, this.#id, data, options.merge === true);
    return { id: this.#id };
  }
  async update(partial) {
    this.#store._updateDoc(this.#colName, this.#id, partial);
    return { id: this.#id };
  }
  async delete() {
    this.#store._deleteDoc(this.#colName, this.#id);
    return { id: this.#id };
  }
}

class MockCollectionRef {
  #store; #name; #filters = []; #orderField = null; #orderDir = 'asc'; #limitVal = null;
  constructor(store, name) {
    this.#store = store;
    this.#name = name;
  }
  get name() { return this.#name; }
  doc(id = randomUUID()) {
    return new MockDocRef(this.#store, this.#name, id);
  }
  where(field, op, val) {
    const clone = new MockCollectionRef(this.#store, this.#name);
    clone.#filters = [...this.#filters, { field, op, val }];
    clone.#orderField = this.#orderField;
    clone.#orderDir = this.#orderDir;
    clone.#limitVal = this.#limitVal;
    return clone;
  }
  orderBy(field, dir = 'asc') {
    const clone = new MockCollectionRef(this.#store, this.#name);
    clone.#filters = [...this.#filters];
    clone.#orderField = field;
    clone.#orderDir = dir;
    clone.#limitVal = this.#limitVal;
    return clone;
  }
  limit(n) {
    const clone = new MockCollectionRef(this.#store, this.#name);
    clone.#filters = [...this.#filters];
    clone.#orderField = this.#orderField;
    clone.#orderDir = this.#orderDir;
    clone.#limitVal = n;
    return clone;
  }
  async get() {
    let docs = this.#store._listDocs(this.#name);
    for (const { field, op, val } of this.#filters) {
      docs = docs.filter(d => {
        const v = d.data[field];
        if (op === '==') return v === val;
        if (op === '!=') return v !== val;
        if (op === '>') return v > val;
        if (op === '>=') return v >= val;
        if (op === '<') return v < val;
        if (op === '<=') return v <= val;
        if (op === 'in') return Array.isArray(val) && val.includes(v);
        return true;
      });
    }
    if (this.#orderField) {
      const f = this.#orderField;
      const factor = this.#orderDir === 'desc' ? -1 : 1;
      docs.sort((a, b) => {
        if (a.data[f] < b.data[f]) return -1 * factor;
        if (a.data[f] > b.data[f]) return 1 * factor;
        return 0;
      });
    }
    if (this.#limitVal !== null && this.#limitVal >= 0) {
      docs = docs.slice(0, this.#limitVal);
    }
    const docSnaps = docs.map(d => ({
      id: d.id,
      exists: true,
      data: () => copy(d.data)
    }));
    return {
      docs: docSnaps,
      size: docSnaps.length,
      empty: docSnaps.length === 0
    };
  }
}

class MockWriteBatch {
  #store; #ops = [];
  constructor(store) { this.#store = store; }
  set(docRef, data, options = {}) {
    this.#ops.push({ type: 'set', docRef, data, options });
    return this;
  }
  update(docRef, data) {
    this.#ops.push({ type: 'update', docRef, data });
    return this;
  }
  delete(docRef) {
    this.#ops.push({ type: 'delete', docRef });
    return this;
  }
  async commit() {
    this.#store._applyBatch(this.#ops);
    return { count: this.#ops.length };
  }
}

class MockFirebase {
  #tenantId; #collections = new Map(); #version = 1;
  constructor(tenantId = 'default') {
    if (!tenantId || typeof tenantId !== 'string') throw Error('INVALID_TENANT');
    this.#tenantId = tenantId;
  }
  get tenantId() { return this.#tenantId; }

  collection(name) {
    if (!name || typeof name !== 'string') throw Error('INVALID_COLLECTION');
    return new MockCollectionRef(this, name);
  }

  _getDoc(colName, id) {
    const col = this.#collections.get(colName);
    return col ? col.get(id) : undefined;
  }

  _setDoc(colName, id, data, merge = false) {
    if (!this.#collections.has(colName)) this.#collections.set(colName, new Map());
    const col = this.#collections.get(colName);
    if (merge && col.has(id)) {
      col.set(id, { ...col.get(id), ...copy(data), _updatedAt: Date.now() });
    } else {
      col.set(id, { ...copy(data), _id: id, _updatedAt: Date.now() });
    }
  }

  _updateDoc(colName, id, partial) {
    const col = this.#collections.get(colName);
    if (!col || !col.has(id)) throw Error('DOC_NOT_FOUND');
    col.set(id, { ...col.get(id), ...copy(partial), _updatedAt: Date.now() });
  }

  _deleteDoc(colName, id) {
    const col = this.#collections.get(colName);
    if (col) col.delete(id);
  }

  _listDocs(colName) {
    const col = this.#collections.get(colName);
    if (!col) return [];
    return Array.from(col.entries()).map(([id, data]) => ({ id, data }));
  }

  _applyBatch(ops) {
    for (const op of ops) {
      if (op.type === 'set') op.docRef.set(op.data, op.options);
      else if (op.type === 'update') op.docRef.update(op.data);
      else if (op.type === 'delete') op.docRef.delete();
    }
  }

  batch() {
    return new MockWriteBatch(this);
  }

  async runTransaction(updateFunction) {
    const txn = {
      get: docRef => docRef.get(),
      set: (docRef, data, opts) => docRef.set(data, opts),
      update: (docRef, data) => docRef.update(data),
      delete: docRef => docRef.delete()
    };
    return await updateFunction(txn);
  }

  snapshot() {
    const cols = {};
    for (const [cName, map] of this.#collections.entries()) {
      cols[cName] = Array.from(map.entries());
    }
    return { version: this.#version, tenantId: this.#tenantId, collections: cols };
  }

  static restore(data) {
    if (!data || data.version !== 1) throw Error('INVALID_FIREBASE_SNAPSHOT');
    const fb = new MockFirebase(data.tenantId);
    for (const [cName, entries] of Object.entries(data.collections || {})) {
      fb.#collections.set(cName, new Map(entries));
    }
    return fb;
  }
}

// --- Mock Brevo Adapter (Transactional Email with Quota & Retry) ---
class MockBrevo {
  #apiKey; #quotaLimit; #sentToday = 0; #sentLog = []; #failureSimulator = null; #clock;
  constructor({ apiKey = 'mock-brevo-key', quotaLimit = 300, clock = Date.now } = {}) {
    this.#apiKey = apiKey;
    this.#quotaLimit = quotaLimit;
    this.#clock = clock;
  }

  get apiKey() { return this.#apiKey; }
  get quotaLimit() { return this.#quotaLimit; }

  setQuotaLimit(limit) {
    if (!Number.isSafeInteger(limit) || limit < 0) throw Error('INVALID_QUOTA');
    this.#quotaLimit = limit;
  }

  simulateFailure(fnOrCount) {
    this.#failureSimulator = fnOrCount;
  }

  getQuotaStatus() {
    return {
      limit: this.#quotaLimit,
      sentToday: this.#sentToday,
      remaining: Math.max(0, this.#quotaLimit - this.#sentToday),
      isExceeded: this.#sentToday >= this.#quotaLimit
    };
  }

  resetDailyQuota() {
    this.#sentToday = 0;
  }

  async sendTransacEmail({ sender, to, subject, htmlContent, tags = [], headers = {} }) {
    if (!to || !Array.isArray(to) || to.length === 0) throw Error('INVALID_RECIPIENT');
    for (const r of to) {
      if (!r.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email)) throw Error('INVALID_MAIL');
    }
    if (!subject || typeof subject !== 'string') throw Error('INVALID_SUBJECT');
    if (!htmlContent || typeof htmlContent !== 'string') throw Error('INVALID_CONTENT');

    // Check quota
    if (this.#sentToday + to.length > this.#quotaLimit) {
      throw Error('QUOTA_EXCEEDED');
    }

    // Check simulated failure
    if (this.#failureSimulator) {
      if (typeof this.#failureSimulator === 'number' && this.#failureSimulator > 0) {
        this.#failureSimulator--;
        throw Error('MAIL_DELIVERY_FAILED');
      } else if (typeof this.#failureSimulator === 'function') {
        const shouldFail = this.#failureSimulator();
        if (shouldFail) throw Error('MAIL_DELIVERY_FAILED');
      }
    }

    const messageId = '<' + randomUUID() + '@mock.brevo.local>';
    const record = {
      messageId,
      sender: sender || { name: 'חלוקת הש״ס', email: 'shas@example.invalid' },
      to: copy(to),
      subject,
      htmlContent,
      tags: copy(tags),
      headers: copy(headers),
      sentAt: this.#clock()
    };
    this.#sentLog.push(record);
    this.#sentToday += to.length;
    return { messageId, success: true };
  }

  getSentLog() {
    return copy(this.#sentLog);
  }

  get sentMails() {
    return copy(this.#sentLog);
  }

  snapshot() {
    return {
      version: 1,
      apiKey: this.#apiKey,
      quotaLimit: this.#quotaLimit,
      sentToday: this.#sentToday,
      sentLog: copy(this.#sentLog)
    };
  }

  static restore(data, clock = Date.now) {
    if (!data || data.version !== 1) throw Error('INVALID_BREVO_SNAPSHOT');
    const b = new MockBrevo({ apiKey: data.apiKey, quotaLimit: data.quotaLimit, clock });
    b.#sentToday = data.sentToday || 0;
    b.#sentLog = copy(data.sentLog || []);
    return b;
  }
}

// --- Mock Google Sheets Adapter (Tabular Sync & Reports) ---
class MockSheets {
  #spreadsheets = new Map(); #version = 1;
  constructor() {}

  createSpreadsheet(title) {
    if (!title || typeof title !== 'string') throw Error('INVALID_TITLE');
    const id = 'sheet-' + randomUUID();
    const sheet = {
      id,
      title,
      tabs: new Map([['Sheet1', { headers: [], rows: [] }]]),
      createdAt: Date.now()
    };
    this.#spreadsheets.set(id, sheet);
    return { spreadsheetId: id, title };
  }

  addSheet(spreadsheetId, tabTitle, headers = []) {
    const sp = this.#spreadsheets.get(spreadsheetId);
    if (!sp) throw Error('SPREADSHEET_NOT_FOUND');
    if (!tabTitle || typeof tabTitle !== 'string') throw Error('INVALID_TAB_TITLE');
    sp.tabs.set(tabTitle, { headers: copy(headers), rows: [] });
    return { tabTitle, headers: copy(headers) };
  }

  appendRows(spreadsheetId, tabTitle, rows) {
    const sp = this.#spreadsheets.get(spreadsheetId);
    if (!sp) throw Error('SPREADSHEET_NOT_FOUND');
    const tab = sp.tabs.get(tabTitle);
    if (!tab) throw Error('TAB_NOT_FOUND');
    if (!Array.isArray(rows)) throw Error('INVALID_ROWS');
    for (const r of rows) tab.rows.push(copy(r));
    return { appendedCount: rows.length, totalRows: tab.rows.length };
  }

  getRows(spreadsheetId, tabTitle) {
    const sp = this.#spreadsheets.get(spreadsheetId);
    if (!sp) throw Error('SPREADSHEET_NOT_FOUND');
    const tab = sp.tabs.get(tabTitle);
    if (!tab) throw Error('TAB_NOT_FOUND');
    return { headers: copy(tab.headers), rows: copy(tab.rows) };
  }

  updateRow(spreadsheetId, tabTitle, rowIndex, newRow) {
    const sp = this.#spreadsheets.get(spreadsheetId);
    if (!sp) throw Error('SPREADSHEET_NOT_FOUND');
    const tab = sp.tabs.get(tabTitle);
    if (!tab) throw Error('TAB_NOT_FOUND');
    if (rowIndex < 0 || rowIndex >= tab.rows.length) throw Error('ROW_OUT_OF_BOUNDS');
    tab.rows[rowIndex] = copy(newRow);
    return { rowIndex, updated: true };
  }

  clear(spreadsheetId, tabTitle) {
    const sp = this.#spreadsheets.get(spreadsheetId);
    if (!sp) throw Error('SPREADSHEET_NOT_FOUND');
    const tab = sp.tabs.get(tabTitle);
    if (!tab) throw Error('TAB_NOT_FOUND');
    tab.rows = [];
    return { cleared: true };
  }

  exportToCsv(spreadsheetId, tabTitle) {
    const { headers, rows } = this.getRows(spreadsheetId, tabTitle);
    const escapeCsv = val => {
      const s = String(val ?? '');
      if (s.includes(',') || s.includes('"') || s.includes('\n')) {
        return '"' + s.replace(/"/g, '""') + '"';
      }
      return s;
    };
    const lines = [];
    if (headers.length > 0) lines.push(headers.map(escapeCsv).join(','));
    for (const r of rows) {
      if (Array.isArray(r)) lines.push(r.map(escapeCsv).join(','));
      else lines.push(Object.values(r).map(escapeCsv).join(','));
    }
    return lines.join('\n');
  }

  snapshot() {
    const sps = {};
    for (const [id, sp] of this.#spreadsheets.entries()) {
      const tabs = {};
      for (const [tTitle, tData] of sp.tabs.entries()) {
        tabs[tTitle] = copy(tData);
      }
      sps[id] = { id: sp.id, title: sp.title, tabs, createdAt: sp.createdAt };
    }
    return { version: this.#version, spreadsheets: sps };
  }

  static restore(data) {
    if (!data || data.version !== 1) throw Error('INVALID_SHEETS_SNAPSHOT');
    const s = new MockSheets();
    for (const [id, sp] of Object.entries(data.spreadsheets || {})) {
      const tabsMap = new Map();
      for (const [tTitle, tData] of Object.entries(sp.tabs || {})) {
        tabsMap.set(tTitle, copy(tData));
      }
      s.#spreadsheets.set(id, { id: sp.id, title: sp.title, tabs: tabsMap, createdAt: sp.createdAt });
    }
    return s;
  }
}

// --- Mock Google Drive Adapter (Files, Checkpoint Backups & Verification) ---
class MockDrive {
  #files = new Map(); #version = 1;
  constructor() {}

  uploadFile({ name, content, mimeType = 'application/octet-stream', parentFolderId = 'root', metadata = {} }) {
    if (!name || typeof name !== 'string') throw Error('INVALID_FILE_NAME');
    const fileId = 'file-' + randomUUID();
    const strContent = typeof content === 'string' ? content : JSON.stringify(content);
    const sha256 = hash(strContent);
    const file = {
      fileId,
      name,
      content: strContent,
      mimeType,
      parentFolderId,
      sha256,
      sizeBytes: Buffer.byteLength(strContent, 'utf8'),
      metadata: copy(metadata),
      createdAt: Date.now()
    };
    this.#files.set(fileId, file);
    return { fileId, name, sha256, sizeBytes: file.sizeBytes };
  }

  downloadFile(fileId) {
    const f = this.#files.get(fileId);
    if (!f) throw Error('FILE_NOT_FOUND');
    return copy(f);
  }

  listFiles({ parentFolderId = null, name = null } = {}) {
    let list = Array.from(this.#files.values());
    if (parentFolderId) list = list.filter(f => f.parentFolderId === parentFolderId);
    if (name) list = list.filter(f => f.name === name);
    return list.map(f => ({
      fileId: f.fileId,
      name: f.name,
      mimeType: f.mimeType,
      sha256: f.sha256,
      sizeBytes: f.sizeBytes,
      createdAt: f.createdAt,
      metadata: copy(f.metadata)
    }));
  }

  deleteFile(fileId) {
    const exists = this.#files.has(fileId);
    if (!exists) throw Error('FILE_NOT_FOUND');
    this.#files.delete(fileId);
    return { deleted: true };
  }

  createBackup(name, payload) {
    const strPayload = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const sha256 = hash(strPayload);
    const file = this.uploadFile({
      name,
      content: strPayload,
      mimeType: 'application/json',
      metadata: { isBackup: true, sha256 }
    });
    return { backupId: file.fileId, name, sha256 };
  }

  tamperFile(fileId, mutator) {
    const f = this.#files.get(fileId);
    if (!f) throw Error('FILE_NOT_FOUND');
    if (typeof mutator === 'function') {
      mutator(f);
    } else if (mutator && typeof mutator === 'object') {
      Object.assign(f, mutator);
    }
    return f;
  }

  restoreBackup(backupId) {
    const file = this.downloadFile(backupId);
    const calculatedHash = hash(file.content);
    if (calculatedHash !== file.sha256 || (file.metadata && file.metadata.sha256 && calculatedHash !== file.metadata.sha256)) {
      throw Error('CHECKPOINT_CORRUPT');
    }
    try {
      return JSON.parse(file.content);
    } catch {
      throw Error('CHECKPOINT_CORRUPT');
    }
  }

  snapshot() {
    return {
      version: this.#version,
      files: Array.from(this.#files.entries())
    };
  }

  static restore(data) {
    if (!data || data.version !== 1) throw Error('INVALID_DRIVE_SNAPSHOT');
    const d = new MockDrive();
    d.#files = new Map(data.files || []);
    return d;
  }
}

module.exports = { MockFirebase, MockBrevo, MockSheets, MockDrive };


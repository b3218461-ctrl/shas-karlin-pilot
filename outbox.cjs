// Durable task and mailing outbox with priority, deduplication, opt-out, and quota awareness.
// Local synthetic isolated queue; no live network.
const { createHash, randomUUID } = require('node:crypto');

const hash = s => createHash('sha256').update(s, 'utf8').digest('hex');
const copy = x => structuredClone(x);

const PRIORITY = {
  IMMEDIATE: 10,
  HIGH: 20,
  NORMAL: 50,
  LOW: 80,
  BULK: 100
};

class Outbox {
  #messages = new Map();
  #dedupMap = new Map();
  #optOuts = new Set();
  #stats = {
    totalEnqueued: 0,
    delivered: 0,
    failed: 0,
    deadLetter: 0,
    skippedOptOut: 0,
    duplicatesBlocked: 0
  };
  #clock;
  #version = 1;

  constructor({ clock = Date.now } = {}) {
    this.#clock = clock;
  }

  // --- Opt-out Registry (הסרה) ---
  optOut(email, category = 'ALL') {
    if (!email || typeof email !== 'string') throw Error('INVALID_EMAIL');
    const normalized = email.trim().toLowerCase();
    this.#optOuts.add(JSON.stringify([normalized, category]));
    if (category !== 'ALL') this.#optOuts.add(JSON.stringify([normalized, category]));
    return { email: normalized, category, optedOut: true };
  }

  optIn(email, category = 'ALL') {
    if (!email || typeof email !== 'string') throw Error('INVALID_EMAIL');
    const normalized = email.trim().toLowerCase();
    this.#optOuts.delete(JSON.stringify([normalized, category]));
    this.#optOuts.delete(JSON.stringify([normalized, 'ALL']));
    return { email: normalized, category, optedOut: false };
  }

  isOptedOut(email, category = 'ALL') {
    if (!email) return false;
    const normalized = email.trim().toLowerCase();
    return this.#optOuts.has(JSON.stringify([normalized, 'ALL'])) ||
           (category !== 'ALL' && this.#optOuts.has(JSON.stringify([normalized, category])));
  }

  // --- Enqueue with Deduplication & Priority ---
  enqueue(payload) {
    const {
      to,
      subject,
      htmlContent,
      textContent = '',
      type = 'MESSAGE',
      category = 'GENERAL',
      priority = 'NORMAL',
      dedupKey = null,
      critical = false,
      metadata = {},
      maxRetries = 3
    } = payload;

    if (!to || typeof to !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      throw Error('INVALID_RECIPIENT');
    }
    if (!subject || typeof subject !== 'string') throw Error('INVALID_SUBJECT');
    if (!htmlContent || typeof htmlContent !== 'string') throw Error('INVALID_CONTENT');

    const normalizedEmail = to.trim().toLowerCase();

    // Deduplication check
    const computedDedup = dedupKey || hash(`${normalizedEmail}:${type}:${subject}:${JSON.stringify(metadata)}`);
    const existingId = this.#dedupMap.get(computedDedup);
    if (existingId) {
      const existing = this.#messages.get(existingId);
      if (existing && ['PENDING', 'PROCESSING', 'DELIVERED'].includes(existing.status)) {
        this.#stats.duplicatesBlocked++;
        return {
          queued: false,
          duplicate: true,
          messageId: existing.id,
          status: existing.status
        };
      }
    }

    // Opt-out check (critical messages bypass opt-out)
    if (!critical && this.isOptedOut(normalizedEmail, category)) {
      this.#stats.skippedOptOut++;
      const id = randomUUID();
      const msg = {
        id,
        to: normalizedEmail,
        subject,
        htmlContent,
        textContent,
        type,
        category,
        priority: PRIORITY[priority] || PRIORITY.NORMAL,
        critical,
        status: 'SKIPPED_OPT_OUT',
        attempts: 0,
        maxRetries,
        dedupKey: computedDedup,
        metadata: copy(metadata),
        createdAt: this.#clock()
      };
      this.#messages.set(id, msg);
      this.#dedupMap.set(computedDedup, id);
      return {
        queued: false,
        skipped: true,
        reason: 'OPT_OUT',
        messageId: id
      };
    }

    const id = randomUUID();
    const priorityVal = typeof priority === 'number' ? priority : (PRIORITY[priority] || PRIORITY.NORMAL);
    const msg = {
      id,
      to: normalizedEmail,
      subject,
      htmlContent,
      textContent,
      type,
      category,
      priority: priorityVal,
      critical,
      status: 'PENDING',
      attempts: 0,
      maxRetries,
      dedupKey: computedDedup,
      metadata: copy(metadata),
      createdAt: this.#clock(),
      updatedAt: this.#clock()
    };

    this.#messages.set(id, msg);
    this.#dedupMap.set(computedDedup, id);
    this.#stats.totalEnqueued++;

    return {
      queued: true,
      duplicate: false,
      messageId: id,
      priority: priorityVal
    };
  }

  // --- Dequeue / Batch Processing ---
  getPendingMessages() {
    return Array.from(this.#messages.values())
      .filter(m => m.status === 'PENDING')
      .sort((a, b) => {
        if (a.priority !== b.priority) return a.priority - b.priority; // lower number = higher priority
        return a.createdAt - b.createdAt; // FIFO
      });
  }

  async processBatch({ limit = 10, transport = null, mockBrevo = null, onMessageDelivered = null } = {}) {
    if (!transport && !mockBrevo) throw Error('TRANSPORT_REQUIRED');
    const pending = this.getPendingMessages().slice(0, limit);
    const results = [];

    for (const msg of pending) {
      // Check quota before sending if mockBrevo or transport provided
      const quotaChecker = mockBrevo || (transport && typeof transport.getQuotaStatus === 'function' ? transport : null);
      if (quotaChecker) {
        const q = quotaChecker.getQuotaStatus();
        if (q && q.isExceeded) {
          return {
            processed: results.length,
            paused: true,
            reason: 'QUOTA_EXCEEDED',
            results
          };
        }
      }

      msg.status = 'PROCESSING';
      msg.attempts++;
      msg.updatedAt = this.#clock();

      try {
        let sendRes;
        if (mockBrevo) {
          sendRes = await mockBrevo.sendTransacEmail({
            to: [{ email: msg.to }],
            subject: msg.subject,
            htmlContent: msg.htmlContent,
            tags: [msg.type, msg.category]
          });
        } else {
          sendRes = await transport({
            to: msg.to,
            subject: msg.subject,
            htmlContent: msg.htmlContent
          });
        }

        msg.status = 'DELIVERED';
        msg.deliveredAt = this.#clock();
        msg.lastError = null;
        this.#stats.delivered++;
        if (typeof onMessageDelivered === 'function') {
          await onMessageDelivered(msg);
        }
        results.push({ id: msg.id, success: true, result: sendRes });
      } catch (err) {
        msg.lastError = err.message;
        if (msg.attempts >= msg.maxRetries) {
          msg.status = 'DEAD_LETTER';
          this.#stats.deadLetter++;
          results.push({ id: msg.id, success: false, deadLetter: true, error: err.message });
        } else {
          msg.status = 'PENDING';
          this.#stats.failed++;
          results.push({ id: msg.id, success: false, retry: true, error: err.message });
        }
      }
    }

    return {
      processed: results.length,
      paused: false,
      results
    };
  }

  retryFailed() {
    let count = 0;
    for (const msg of this.#messages.values()) {
      if (msg.status === 'DEAD_LETTER' || (msg.status === 'FAILED')) {
        msg.status = 'PENDING';
        msg.attempts = 0;
        msg.lastError = null;
        msg.updatedAt = this.#clock();
        count++;
      }
    }
    return { retriedCount: count };
  }

  getMessage(id) {
    const msg = this.#messages.get(id);
    return msg ? copy(msg) : null;
  }

  getMetrics() {
    const counts = { PENDING: 0, PROCESSING: 0, DELIVERED: 0, DEAD_LETTER: 0, SKIPPED_OPT_OUT: 0 };
    for (const m of this.#messages.values()) {
      counts[m.status] = (counts[m.status] || 0) + 1;
    }
    return {
      total: this.#messages.size,
      pending: counts.PENDING,
      delivered: counts.DELIVERED,
      deadLetter: counts.DEAD_LETTER,
      skippedOptOut: counts.SKIPPED_OPT_OUT,
      duplicatesBlocked: this.#stats.duplicatesBlocked,
      stats: copy(this.#stats)
    };
  }

  stats() {
    return this.getMetrics();
  }

  flush() {
    const pending = this.getPendingMessages();
    for (const m of pending) {
      m.status = 'DELIVERED';
      m.deliveredAt = this.#clock();
      this.#stats.delivered++;
    }
    return { flushed: pending.length };
  }

  snapshot() {
    return {
      version: this.#version,
      messages: Array.from(this.#messages.entries()),
      dedupMap: Array.from(this.#dedupMap.entries()),
      optOuts: Array.from(this.#optOuts),
      stats: copy(this.#stats)
    };
  }

  static restore(data, clock = Date.now) {
    if (!data || data.version !== 1) throw Error('INVALID_OUTBOX_SNAPSHOT');
    const outbox = new Outbox({ clock });
    outbox.#messages = new Map(data.messages || []);
    outbox.#dedupMap = new Map(data.dedupMap || []);
    outbox.#optOuts = new Set(data.optOuts || []);
    outbox.#stats = copy(data.stats || {
      totalEnqueued: 0, delivered: 0, failed: 0, deadLetter: 0, skippedOptOut: 0, duplicatesBlocked: 0
    });
    return outbox;
  }
}

module.exports = { Outbox, PRIORITY };


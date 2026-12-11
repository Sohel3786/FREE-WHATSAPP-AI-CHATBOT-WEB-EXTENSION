/**
 * interactionLogger.js — Structured Chatbot Interaction Activity Logger
 * Ring-buffer backed log (max 250 entries) stored in chrome.storage.local.
 */

const LOG_KEY = 'wtp_interaction_log';
const MAX_ENTRIES = 250;
const MAX_REPLY_CHARS = 600;

/**
 * @typedef {{
 *   id: string,
 *   timestamp: string,
 *   direction: 'incoming'|'outgoing',
 *   type: 'auto_reply'|'assisted_draft'|'product_card'|'template'|'manual'|'summary'|'translation',
 *   contactName: string,
 *   replyText: string,
 *   status: 'sent'|'drafted'|'failed',
 *   details: object
 * }} InteractionLogEntry
 */

function uuid() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

async function _load() {
  return new Promise(resolve => {
    chrome.storage.local.get(LOG_KEY, result => {
      resolve(Array.isArray(result[LOG_KEY]) ? result[LOG_KEY] : []);
    });
  });
}

async function _save(entries) {
  return new Promise(resolve => {
    chrome.storage.local.set({ [LOG_KEY]: entries }, resolve);
  });
}

let _globalSeq = 0;
let _writeQueue = Promise.resolve();

function _enqueueWrite(fn) {
  const next = _writeQueue.then(fn, fn);
  _writeQueue = next.catch(() => {});
  return next;
}

/**
 * Record a new interaction event.
 * Ring buffer: evicts oldest when over MAX_ENTRIES.
 */
export async function record(entry) {
  const {
    direction = 'outgoing',
    type = 'manual',
    contactName = '',
    replyText = '',
    status = 'sent',
    details = {},
  } = entry || {};

  const logEntry = {
    id: uuid(),
    seq: ++_globalSeq,
    timestamp: new Date().toISOString(),
    direction,
    type,
    action: entry?.action || type,
    contactName: String(contactName).slice(0, 200),
    contact: String(contactName).slice(0, 200),
    replyText: String(replyText).slice(0, MAX_REPLY_CHARS),
    status,
    latencyMs: entry?.latencyMs || 0,
    model: entry?.model || '',
    details: typeof details === 'object' && details !== null ? details : { text: String(details).slice(0, MAX_REPLY_CHARS) },
  };

  return _enqueueWrite(async () => {
    const entries = await _load();
    entries.push(logEntry);

    // Ring buffer: slice tail if over capacity (O(1) trim vs repeated shift())
    const trimmed = entries.length > MAX_ENTRIES
      ? entries.slice(entries.length - MAX_ENTRIES)
      : entries;

    await _save(trimmed);
    return logEntry;
  });
}

/**
 * Get all log entries, most recent first.
 * @param {number} [limit] - Max entries to return. 0 or negative returns empty array.
 */
export async function getAll(limit) {
  if (limit !== undefined && limit <= 0) return [];
  const entries = await _load();
  const sorted = [...entries].sort((a, b) => {
    const cmp = b.timestamp.localeCompare(a.timestamp);
    if (cmp !== 0) return cmp;
    return (b.seq || 0) - (a.seq || 0);
  });
  return limit ? sorted.slice(0, limit) : sorted;
}

/**
 * Clear all interaction log entries.
 */
export async function clear() {
  await _enqueueWrite(() => _save([]));
}

/** Get the total count of log entries. */
export async function count() {
  const entries = await _load();
  return entries.length;
}

/** Convenient log method for action events. */
export async function log(action, contact, model, latencyMs, status, details) {
  return await record({
    type: action,
    action: action,
    contactName: contact,
    contact: contact,
    model,
    latencyMs,
    status: status || 'success',
    details: typeof details === 'object' ? details : { text: details },
    replyText: typeof details === 'string' ? details : JSON.stringify(details)
  });
}

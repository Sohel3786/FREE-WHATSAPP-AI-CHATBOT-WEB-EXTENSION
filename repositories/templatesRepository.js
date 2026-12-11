/**
 * templatesRepository.js — Quick-Reply Templates (Canned Responses) Repository
 * Persistent storage backed by chrome.storage.local.
 */

const TEMPLATES_KEY = 'wtp_templates';

/** @typedef {{ id: string, shortcut: string, text: string, category: string, variables: string[], createdAt: string, updatedAt: string }} QuickReplyTemplate */

function uuid() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

function now() { return new Date().toISOString(); }

async function _load() {
  return new Promise(resolve => {
    chrome.storage.local.get(TEMPLATES_KEY, result => {
      resolve(Array.isArray(result[TEMPLATES_KEY]) ? result[TEMPLATES_KEY] : []);
    });
  });
}

async function _save(templates) {
  return new Promise(resolve => {
    chrome.storage.local.set({ [TEMPLATES_KEY]: templates }, resolve);
  });
}

/** Extract {{variable}} placeholders from template text. */
function _extractVariables(text) {
  const matches = (text || '').match(/\{\{([^}]+)\}\}/g) || [];
  return [...new Set(matches.map(m => m.slice(2, -2).trim()))];
}

/** Validate template payload. */
function _validate(payload) {
  const text = (payload.text || payload.content || '').trim();
  if (!text) {
    throw new Error('Template text is required');
  }
  const title = (payload.title || payload.name || payload.shortcut || 'Template').trim();
  const shortcut = (payload.shortcut || '').trim().replace(/^\//, '');
  return {
    title,
    shortcut,
    text,
    content: text,
    category: (payload.category || 'General').trim(),
    variables: _extractVariables(text),
  };
}

export const SEED_TEMPLATES = [
  { shortcut: 'greet', text: 'Hello {{name}}! 👋 Thank you for reaching out. How can I help you today?', category: 'Greeting' },
  { shortcut: 'booking', text: 'Your booking for *{{package}}* is confirmed! 🎉\nBooking ID: {{bookingId}}\nDate: {{date}}\nPlease carry a valid ID on the day of travel.', category: 'Booking' },
  { shortcut: 'followup', text: 'Hi {{name}}, just following up on your inquiry about {{topic}}. Have you had a chance to review our offer?', category: 'Follow-up' },
  { shortcut: 'thanks', text: 'Thank you for choosing us! 🙏 We hope you had a wonderful experience. Feel free to reach out for any future bookings.', category: 'General' },
  { shortcut: 'payment', text: 'Payment Received ✅\nAmount: ₹{{amount}}\nFor: {{package}}\nTransaction ID: {{txnId}}\nThank you!', category: 'Payment' },
];

/** Get all templates with optional filters. */
export async function getAll({ category = '', query = '' } = {}) {
  let templates = await _load();
  if (category) templates = templates.filter(t => t.category.toLowerCase() === category.toLowerCase());
  if (query) {
    const q = query.toLowerCase().trim();
    const cleanQ = q.replace(/^\//, '');
    templates = templates.filter(t =>
      (t.text || t.content || '').toLowerCase().includes(q) ||
      (t.title || '').toLowerCase().includes(q) ||
      (t.shortcut || '').toLowerCase().includes(cleanQ) ||
      (t.category || '').toLowerCase().includes(q)
    );
  }
  return templates.sort((a, b) => a.shortcut.localeCompare(b.shortcut));
}

/** Get template by ID. */
export async function getById(id) {
  if (!id) return null;
  const templates = await _load();
  return templates.find(t => t.id === id) || null;
}

/** Create a new template. */
export async function create(payload) {
  const sanitized = _validate(payload);
  const template = { id: uuid(), ...sanitized, createdAt: now(), updatedAt: now() };
  const templates = await _load();
  templates.push(template);
  await _save(templates);
  return template;
}

/** Update an existing template by ID. */
export async function update(id, updates) {
  if (!id) throw new Error('Template id is required for update');
  const templates = await _load();
  const idx = templates.findIndex(p => p.id === id);
  if (idx === -1) throw new Error(`Template not found: ${id}`);
  const existing = templates[idx];
  const merged = { ...existing, ...updates, id, createdAt: existing.createdAt, updatedAt: now() };
  const resolvedText = updates.text ?? updates.content ?? merged.text ?? merged.content;
  if (typeof resolvedText !== 'string' || !resolvedText.trim()) {
    throw new Error('Template text is required');
  }
  merged.text = resolvedText.trim();
  merged.content = resolvedText.trim();
  merged.title = (updates.title ?? updates.name ?? merged.title ?? merged.shortcut ?? 'Template').trim();
  if (updates.shortcut !== undefined) {
    merged.shortcut = String(updates.shortcut || '').trim().replace(/^\//, '');
  }
  merged.variables = _extractVariables(merged.text);
  templates[idx] = merged;
  await _save(templates);
  return merged;
}

/** Delete a template by ID. */
export async function deleteById(id) {
  if (!id) return false;
  const templates = await _load();
  const idx = templates.findIndex(t => t.id === id);
  if (idx === -1) return false;
  templates.splice(idx, 1);
  await _save(templates);
  return true;
}

/** Seed default templates if empty or when force=true adds missing defaults. */
export async function seedIfEmpty(force = false) {
  const templates = await _load();
  if (templates.length > 0 && !force) {
    let changed = false;
    const normalized = templates.map(t => {
      if (!t.title || !t.content) {
        changed = true;
        return {
          ...t,
          title: t.title || t.name || t.shortcut || 'Template',
          content: t.content || t.text || '',
          text: t.text || t.content || ''
        };
      }
      return t;
    });
    if (changed) await _save(normalized);
    return normalized;
  }

  const existingShortcuts = new Set(templates.map(t => (t.shortcut || '').toLowerCase()));
  const additions = [];
  for (const t of SEED_TEMPLATES) {
    if (!existingShortcuts.has(t.shortcut.toLowerCase())) {
      additions.push({ id: uuid(), ..._validate(t), createdAt: now(), updatedAt: now() });
    }
  }
  if (additions.length === 0) return templates;
  const merged = [...templates, ...additions];
  await _save(merged);
  return merged;
}

/**
 * Interpolate template variables into text.
 * @param {string} text — template text with {{variable}} placeholders
 * @param {Object} variables — key/value map to substitute
 * @returns {string}
 */
export function interpolate(text, variables = {}) {
  if (!text) return '';
  return text.replace(/\{\{([^}]+)\}\}/g, (_, key) => {
    const val = variables[key.trim()];
    return val !== undefined ? String(val) : `{{${key.trim()}}}`;
  });
}

/** Clear all templates. */
export async function clearAll() {
  await _save([]);
}

/** Search templates by query */
export async function search(query) {
  return getAll({ query });
}

/** Bulk import templates */
export async function bulkImport(items) {
  const list = typeof items === 'string' ? JSON.parse(items) : items;
  if (!Array.isArray(list)) throw new Error('Import data must be an array');
  const existing = await _load();
  let count = 0;
  for (const item of list) {
    try {
      const sanitized = _validate(item);
      existing.push({ id: item.id || uuid(), ...sanitized, createdAt: item.createdAt || now(), updatedAt: now() });
      count++;
    } catch (_) {}
  }
  await _save(existing);
  return count;
}

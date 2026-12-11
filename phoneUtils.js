/**
 * phoneUtils.js — Canonical phone-number normalization & anti-duplication helpers
 * Shared across background worker, CRM repositories, and dashboard UI.
 */

const PHONE_SHAPE_RE = /^[+\d\s\-().]{7,25}$/;
const STRICT_NUMBER_LETTER_RE = /[a-zA-Z@]/;

/**
 * Extract canonical digits from a phone string (or contact identifier).
 * Strips formatting and leading international '00' / national trunk '0' zeros
 * while preserving distinct country codes (>10 digits).
 *
 * @param {string} raw
 * @param {{ requirePhoneShape?: boolean }} [opts]
 * @returns {string} Canonical digits (7-15 chars) or '' if not a valid phone number.
 */
export function normalizePhoneDigits(raw, opts = {}) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const requirePhoneShape = !!opts.requirePhoneShape;
  if (requirePhoneShape && !PHONE_SHAPE_RE.test(trimmed)) return '';
  if (!requirePhoneShape && STRICT_NUMBER_LETTER_RE.test(trimmed)) {
    // Allow formatted JIDs like 919876543210@c.us or labels like "Tel: +91..."
    const jidMatch = trimmed.match(/^(\d{7,15})@(?:c\.us|s\.whatsapp\.net)$/i);
    if (!jidMatch) {
      if (!PHONE_SHAPE_RE.test(trimmed.replace(/^(?:tel|phone|mob|mobile|wa|whatsapp)\s*[:\-]\s*/i, ''))) {
        return '';
      }
    }
  }

  let digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 17) return '';

  // E.164 country codes never start with 0; strip IDD '00' or national trunk '0'
  if (digits.length > 7) {
    digits = digits.replace(/^0+/, '');
  }

  if (digits.length < 7 || digits.length > 15) return '';
  return digits;
}

/**
 * Determine whether two phone numbers represent the same subscriber.
 * Matches exact normalized digits, or a 10-digit local number against a
 * country-code-prefixed 11-15 digit E.164 number ending in those exact 10 digits,
 * without falsely colliding two different country codes (>10 digits each).
 *
 * @param {string} rawA
 * @param {string} rawB
 * @returns {boolean}
 */
export function phonesMatch(rawA, rawB) {
  const a = normalizePhoneDigits(rawA);
  const b = normalizePhoneDigits(rawB);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length === 10 && b.length > 10 && b.endsWith(a)) return true;
  if (b.length === 10 && a.length > 10 && a.endsWith(b)) return true;
  return false;
}

/**
 * Extract the best canonical phone digits from a lead or chatContext object.
 *
 * @param {object} leadOrContext
 * @returns {string}
 */
export function getLeadPhone(leadOrContext) {
  if (!leadOrContext || typeof leadOrContext !== 'object') return '';
  const fromPhone = normalizePhoneDigits(leadOrContext.phoneNumber);
  if (fromPhone) return fromPhone;

  const contactStr = typeof leadOrContext.contactInfo === 'string' ? leadOrContext.contactInfo : '';
  const fromContact = normalizePhoneDigits(contactStr, { requirePhoneShape: true });
  if (fromContact) return fromContact;

  const nameStr = typeof leadOrContext.chatName === 'string' ? leadOrContext.chatName : '';
  return normalizePhoneDigits(nameStr, { requirePhoneShape: true });
}

/**
 * Locate an existing lead matching a candidate by canonical phone number first,
 * then by exact case-insensitive chatName.
 *
 * @param {Array<object>} leads
 * @param {{ chatName?: string, phoneNumber?: string, contactInfo?: string }} candidate
 * @returns {{ index: number, matchedBy: 'phone'|'chatName'|null }}
 */
export function findDuplicateLeadIndex(leads, candidate) {
  if (!Array.isArray(leads) || !candidate) return { index: -1, matchedBy: null };

  const candPhone = getLeadPhone(candidate);
  if (candPhone) {
    for (let i = 0; i < leads.length; i++) {
      const existingPhone = getLeadPhone(leads[i]);
      if (existingPhone && phonesMatch(candPhone, existingPhone)) {
        return { index: i, matchedBy: 'phone' };
      }
    }
  }

  const candName = String(candidate.chatName || '').trim().toLowerCase();
  if (candName) {
    for (let i = 0; i < leads.length; i++) {
      const existingName = String((leads[i] && leads[i].chatName) || '').trim().toLowerCase();
      if (existingName && existingName === candName) {
        return { index: i, matchedBy: 'chatName' };
      }
    }
  }

  return { index: -1, matchedBy: null };
}

/**
 * Pick the richer formatted phone display string (prefers '+' / country-code format).
 */
function pickBetterPhoneDisplay(phoneA, phoneB) {
  const a = String(phoneA || '').trim();
  const b = String(phoneB || '').trim();
  if (!a) return b;
  if (!b) return a;
  const normA = normalizePhoneDigits(a);
  const normB = normalizePhoneDigits(b);
  if (normB.length > normA.length) return b;
  if (normA.length > normB.length) return a;
  if (b.startsWith('+') && !a.startsWith('+')) return b;
  return a;
}

/**
 * Merge an existing lead and a duplicate/incoming lead without losing CRM data.
 *
 * @param {object} existing
 * @param {object} incoming
 * @returns {object}
 */
export function mergeLeadRecord(existing, incoming) {
  const prev = existing || {};
  const next = incoming || {};

  const mergedPhone = pickBetterPhoneDisplay(prev.phoneNumber, next.phoneNumber) ||
    pickBetterPhoneDisplay(
      normalizePhoneDigits(prev.contactInfo, { requirePhoneShape: true }) ? prev.contactInfo : '',
      normalizePhoneDigits(next.contactInfo, { requirePhoneShape: true }) ? next.contactInfo : ''
    );

  const prevContact = typeof prev.contactInfo === 'string' ? prev.contactInfo.trim() : '';
  const nextContact = typeof next.contactInfo === 'string' ? next.contactInfo.trim() : '';

  const prevName = String(prev.customerName || prev.chatName || '').trim();
  const nextName = String(next.customerName || next.chatName || '').trim();
  const prevIsPhoneOnly = !!normalizePhoneDigits(prevName, { requirePhoneShape: true });
  const nextIsPhoneOnly = !!normalizePhoneDigits(nextName, { requirePhoneShape: true });
  const bestName = (!prevIsPhoneOnly && prevName) ? prevName : ((!nextIsPhoneOnly && nextName) ? nextName : (prevName || nextName));

  const prevInfo = prev.extractedInfo && prev.extractedInfo !== 'N/A' ? prev.extractedInfo : '';
  const nextInfo = next.extractedInfo && next.extractedInfo !== 'N/A' ? next.extractedInfo : '';
  const bestExtracted = nextInfo.length >= prevInfo.length ? (nextInfo || prevInfo || 'N/A') : (prevInfo || 'N/A');

  const mergedTags = Array.from(new Set([...(Array.isArray(prev.tags) ? prev.tags : []), ...(Array.isArray(next.tags) ? next.tags : [])]));

  let bestNotes = String(prev.manualNotes || '').trim();
  const nextNotes = String(next.manualNotes || '').trim();
  if (nextNotes && nextNotes !== bestNotes) {
    bestNotes = bestNotes ? `${bestNotes} | ${nextNotes}` : nextNotes;
  }

  return {
    ...prev,
    ...next,
    chatName: prev.chatName || next.chatName || bestName || 'Unknown',
    customerName: bestName || prev.customerName || next.customerName || 'Unknown',
    phoneNumber: mergedPhone,
    normalizedPhone: normalizePhoneDigits(mergedPhone) || prev.normalizedPhone || next.normalizedPhone || '',
    contactInfo: mergedPhone || nextContact || prevContact || '',
    extractedInfo: bestExtracted,
    dealValue: Math.max(Number(prev.dealValue) || 0, Number(next.dealValue) || 0),
    tags: mergedTags,
    manualNotes: bestNotes,
    aboutBio: String(next.aboutBio || prev.aboutBio || '').slice(0, 200),
    messageCount: Math.max(Number(prev.messageCount) || 0, Number(next.messageCount) || 0),
    repliesCount: Math.max(Number(prev.repliesCount) || 0, Number(next.repliesCount) || 0)
  };
}

/**
 * Deduplicate an array of leads by canonical phone number (and fallback exact chatName),
 * merging overlapping fields without losing metadata.
 *
 * @param {Array<object>} leads
 * @returns {{ leads: Array<object>, removedCount: number }}
 */
export function deduplicateLeadsList(leads) {
  if (!Array.isArray(leads) || leads.length === 0) {
    return { leads: [], removedCount: 0 };
  }

  const unique = [];
  let removedCount = 0;

  for (let i = 0; i < leads.length; i++) {
    const item = leads[i];
    if (!item || typeof item !== 'object') continue;
    const match = findDuplicateLeadIndex(unique, item);
    if (match.index !== -1) {
      unique[match.index] = mergeLeadRecord(unique[match.index], item);
      removedCount++;
    } else {
      const phone = getLeadPhone(item);
      unique.push(phone && !item.normalizedPhone ? { ...item, normalizedPhone: phone } : { ...item });
    }
  }

  return { leads: unique, removedCount };
}

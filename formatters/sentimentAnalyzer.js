/**
 * sentimentAnalyzer.js — Real-Time Sentiment, Urgency & PII Sanitizer
 * Evaluates message sentiment, intent, and sanitizes sensitive data before logging.
 */

const URGENT_KEYWORDS = [
  'urgent', 'asap', 'immediately', 'emergency', 'right now', 'call me', 'quick', 'fast', 'important', 'help'
];

const POSITIVE_KEYWORDS = [
  'great', 'thank', 'thanks', 'awesome', 'good', 'love', 'perfect', 'interested', 'buy', 'book', 'confirmed', 'yes'
];

const FRUSTRATED_KEYWORDS = [
  'angry', 'bad', 'terrible', 'worst', 'cancel', 'refund', 'complaint', 'scam', 'fraud', 'delay', 'issue', 'problem', 'not working'
];

/**
 * Classify sentiment & urgency from text content.
 * @param {string} text
 * @returns {{ sentiment: string, urgency: 'High'|'Normal', score: number }}
 */
export function analyzeSentiment(text) {
  if (!text || typeof text !== 'string') {
    return { sentiment: 'Neutral', urgency: 'Normal', score: 0 };
  }

  const lower = text.toLowerCase();
  let score = 0;
  let isUrgent = false;

  for (const word of URGENT_KEYWORDS) {
    if (lower.includes(word)) { isUrgent = true; break; }
  }

  for (const word of POSITIVE_KEYWORDS) {
    if (lower.includes(word)) score += 1;
  }

  for (const word of FRUSTRATED_KEYWORDS) {
    if (lower.includes(word)) score -= 2;
  }

  let sentiment = 'Neutral';
  if (score > 0) sentiment = 'Positive';
  else if (score < 0) sentiment = 'Frustrated';

  if (isUrgent && sentiment !== 'Frustrated') sentiment = 'Urgent';

  let intent = 'General';
  if (lower.includes('book') || lower.includes('reserve') || lower.includes('buy')) intent = 'Booking';
  else if (lower.includes('price') || lower.includes('cost') || lower.includes('quote') || lower.includes('rate')) intent = 'Inquiry';
  else if (lower.includes('cancel') || lower.includes('refund')) intent = 'Cancellation';
  else if (lower.includes('help') || lower.includes('support') || lower.includes('issue')) intent = 'Support';

  return {
    sentiment,
    intent,
    urgency: (isUrgent || sentiment === 'Frustrated') ? 'High' : 'Normal',
    score
  };
}

export const maskPII = maskSensitiveData;

/**
 * Mask PII and sensitive credentials from log and prompt strings.
 * @param {string} text
 * @returns {string}
 */
export function maskSensitiveData(text) {
  if (!text || typeof text !== 'string') return text;

  let sanitized = text;

  // Mask 16-digit credit card numbers
  sanitized = sanitized.replace(/\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}\b/g, '****-****-****-XXXX');

  // Mask CVV / CVC
  sanitized = sanitized.replace(/\b(cvv|cvc)[:\s]*\d{3,4}\b/gi, '$1: ***');

  // Mask 6-digit OTPs
  sanitized = sanitized.replace(/\b(otp|code|pin)[:\s]*\d{4,6}\b/gi, '$1: ******');

  // Mask Passwords in text
  sanitized = sanitized.replace(/\b(password|passwd|pwd)[:\s]*[^\s]+\b/gi, '$1: ********');

  return sanitized;
}

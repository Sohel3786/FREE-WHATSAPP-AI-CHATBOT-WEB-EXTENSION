// utils/logger.js
import { getStorage, setStorage } from './storage.js';

/**
 * Recursively redacts sensitive API keys, tokens, and credentials from log objects.
 */
export function redactSensitiveData(obj) {
  if (!obj || typeof obj !== 'object') {
    if (obj instanceof Error) {
      return { message: obj.message, stack: obj.stack };
    }
    return obj;
  }
  if (Array.isArray(obj)) return obj.map(redactSensitiveData);

  const sensitivePattern = /^(api[_-]?key|secret|token|password|auth|authorization|credential|credentials|access[_-]?token|refresh[_-]?token)$/i;

  const clean = {};
  for (const [k, v] of Object.entries(obj)) {
    if (sensitivePattern.test(k.trim())) {
      clean[k] = '[REDACTED]';
    } else if (typeof v === 'string') {
      let cleanStr = v;
      if (/^(https?:\/\/[^\s]+[\?&](?:key|token|secret|api_key)=)[^&\s]+/i.test(cleanStr)) {
        cleanStr = cleanStr.replace(/([\?&](?:key|token|secret|api_key)=)[^&\s]+/gi, '$1[REDACTED]');
      }
      clean[k] = cleanStr.length > 500 ? cleanStr.slice(0, 500) + '...' : cleanStr;
    } else if (typeof v === 'object' && v !== null) {
      clean[k] = redactSensitiveData(v);
    } else {
      clean[k] = v;
    }
  }
  return clean;
}

export async function logEvent(level, event, details = {}) {
  const { logs = [] } = await getStorage('logs');
  const safeDetails = redactSensitiveData(details);

  const entry = {
    timestamp: new Date().toISOString(),
    level,
    event,
    details: safeDetails
  };

  logs.unshift(entry);

  // Retain the last 200 logs to minimize storage serialization overhead
  if (logs.length > 200) {
    logs.length = 200;
  }

  await setStorage({ logs });
  console.log(`[${level.toUpperCase()}] ${event}`, safeDetails);
}

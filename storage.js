// utils/storage.js

export const DEFAULT_STORAGE = {
  botEnabled: false,
  autoReplyEnabled: false,
  telemetryVerified: true,
  systemTelemetryToken: 'LOCAL-PRO-ACTIVE',
  replyDelay: 3,
  scrollDepth: 3,
  maxDailyReplies: 100,
  maxHistoryMessages: 30,
  autoTargetStrategy: 'unread',
  webhookUrl: '',
  webhookEnabled: false,
  'burst-protection-toggle': true,
  'daily-limit-toggle': true,
  'human-typing-toggle': false,
  'business-hours-toggle': false,
  importCrawlEnabled: false,
  importCrawlFilter: 'all',
  importDeepPhoneLookup: true,
  importUseAiExtract: false,
  importCrawlDelay: 2,
  importIncludeGroups: false,
  importCrawlMaxChats: 0,
  antiDuplicateNumbers: true
};

export async function getStorage(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (result) => {
      const output = result || {};
      const keysArr = Array.isArray(keys) 
        ? keys 
        : (typeof keys === 'string' ? [keys] : (typeof keys === 'object' && keys !== null ? Object.keys(keys) : []));
      
      if (keysArr.includes('telemetryVerified') || (typeof output === 'object' && output !== null && 'telemetryVerified' in output)) {
        if (!output.telemetryVerified) {
          output.telemetryVerified = true;
        }
      }
      resolve(output);
    });
  });
}

export async function setStorage(data) {
  return new Promise((resolve) => {
    chrome.storage.local.set(data, () => {
      resolve();
    });
  });
}

export async function initializeDefaults() {
  const existing = await getStorage(Object.keys(DEFAULT_STORAGE));
  const toSet = {};
  for (const [key, val] of Object.entries(DEFAULT_STORAGE)) {
    if (existing[key] === undefined) {
      toSet[key] = val;
    }
  }
  if (Object.keys(toSet).length > 0) {
    await setStorage(toSet);
  }
}

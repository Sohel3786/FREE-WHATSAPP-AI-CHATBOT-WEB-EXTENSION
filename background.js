import { callLLM } from './index.js';
import { getStorage, setStorage } from './storage.js';
import { logEvent } from './logger.js';
import { isCustomerOptOut } from './prompts.js';
import { validateLmStudioModel, detectCorruptedControlTokens, sanitizeControlTokens } from './lmstudio.js';
import { DEFAULT_KEYWORD_ROUTES } from './defaultPresets.js';
import * as productsRepo from './repositories/productsRepository.js';
import * as templatesRepo from './repositories/templatesRepository.js';
import * as interactionLogger from './repositories/interactionLogger.js';
import * as leadsRepo from './repositories/leadsRepository.js';
import * as backupRepo from './repositories/backupRepository.js';
import { formatProductForChat } from './formatters/chatFormatter.js';
import { analyzeSentiment, maskSensitiveData } from './formatters/sentimentAnalyzer.js';
import { findDuplicateLeadIndex, mergeLeadRecord, deduplicateLeadsList, getLeadPhone, normalizePhoneDigits } from './phoneUtils.js';

// ─── Side Panel ───────────────────────────────────────
// We do not force openPanelOnActionClick because we want popup.html to open instead.

function deduplicateRepetitiveText(text) {
  if (!text || typeof text !== 'string') return text;
  let s = text.trim();
  
  s = s.replace(/\\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  s = s.replace(/\*\*([^*]+)\*\*/g, '*$1*');

  let regexLp;
  try { regexLp = new RegExp('[\\p{L}\\p{N}]', 'u'); } 
  catch(e) { regexLp = /[a-z0-9]/i; }
  
  const isLetterOrNumber = (char) => regexLp.test(char);

  let hasDuplicate = true;
  let loopCount = 0;
  while (hasDuplicate && loopCount < 10) {
    hasDuplicate = false;
    loopCount++;
    
    let normS = '';
    let map = [];
    let origIndex = 0;
    
    for (const char of s) {
      if (isLetterOrNumber(char)) {
        const lowerChar = char.toLowerCase();
        for (let i = 0; i < lowerChar.length; i++) {
          normS += lowerChar[i];
          map.push(origIndex);
        }
      }
      origIndex += char.length;
    }
    
    if (normS.length < 15) break;

    const match = normS.match(/(.{15,})\1/);
    if (match) {
      const repeatedText = match[1];
      const startIndexInNorm = match.index;
      const midIndexInNorm = match.index + repeatedText.length;
      const endIndexInNorm = match.index + repeatedText.length * 2;
      
      const origStartIndex = map[startIndexInNorm];
      const origMidIndex = map[midIndexInNorm];
      const origEndIndex = endIndexInNorm < map.length ? map[endIndexInNorm] : s.length;
      
      if (origStartIndex !== undefined && origMidIndex !== undefined && origEndIndex !== undefined) {
        s = s.substring(0, origMidIndex) + s.substring(origEndIndex);
        hasDuplicate = true;
      }
    }
  }

  s = s.trim();

  const sentences = s.split(/(?<=[.?!।\n])\s+/);
  if (sentences.length >= 2) {
    let deduped = [];
    for (let i = 0; i < sentences.length; i++) {
      const curr = sentences[i].trim();
      const prev = deduped.length > 0 ? deduped[deduped.length - 1].trim() : null;
      if (curr && curr !== prev) deduped.push(curr);
    }
    if (deduped.length > 0 && deduped.length < sentences.length) {
      s = deduped.join(' ');
    }
  }

  return s;
}

function cleanAIResponse(text) {
  if (!text) return "";
  let cleaned = text;
  
  // 1. Safely strip reasoning tags and unclosed tags
  cleaned = cleaned.replace(/<(think|reasoning|thought)>[\s\S]*?<\/\1>/gi, "");
  if (cleaned.includes('<think>')) {
    const endIdx = cleaned.indexOf('</think>');
    cleaned = (endIdx !== -1 ? cleaned.substring(endIdx + 8) : cleaned.substring(0, cleaned.indexOf('<think>'))).trim();
  }
  if (cleaned.includes('<reasoning>')) {
    const endIdx = cleaned.indexOf('</reasoning>');
    cleaned = (endIdx !== -1 ? cleaned.substring(endIdx + 12) : cleaned.substring(0, cleaned.indexOf('<reasoning>'))).trim();
  }
  if (cleaned.includes('<thought>')) {
    const endIdx = cleaned.indexOf('</thought>');
    cleaned = (endIdx !== -1 ? cleaned.substring(endIdx + 10) : cleaned.substring(0, cleaned.indexOf('<thought>'))).trim();
  }

  // 2. Narrow check for corrupted control-token loops (like <unused49>)
  const corruptedToken = detectCorruptedControlTokens(cleaned);
  if (corruptedToken) {
    throw new Error(`[Generation Stage] Corrupted generation detected: Model produced repetitive control tokens (${corruptedToken}). Response discarded for customer safety.`);
  }

  // 3. Sanitize isolated tokenizer artifacts
  cleaned = sanitizeControlTokens(cleaned);

  cleaned = cleaned
    .replace(/^(understood|here is|as an ai assistant|certainly|sure|okay|ready)[^\n]*\n+/gi, "")
    .replace(/^#{1,3}\s+[^\n]*/gm, "")
    .replace(/\([^\)]*(customer|query|assistant)[^\)]*\)/gi, "")
    .replace(/^["']|["']$/g, "")
    .trim();

  // Fix literal escaped newlines (e.g. model outputting literal "\n\n")
  cleaned = cleaned.replace(/\\n/g, '\n');

  // Convert markdown double asterisks **bold** to WhatsApp *bold*
  cleaned = cleaned.replace(/\*\*([^*]+)\*\*/g, '*$1*');

  // Collapse 3+ consecutive newlines to clean double newline
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n');

  cleaned = deduplicateRepetitiveText(cleaned);
    
  return cleaned.trim();
}

// ─── Extension Installation / Safe Defaults Lifecycle ──
if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onInstalled && chrome.runtime.onInstalled.addListener) {
  chrome.runtime.onInstalled.addListener(async function () {
  try {
    const existing = await getStorage(['botEnabled', 'autoReplyEnabled', 'savedIndustryMode', 'knowledgeBase', 'productCatalog', 'keywordRoutes']);
    const initData = {};

    // KEEP AUTONOMOUS AUTO-REPLY STRICTLY DISABLED BY DEFAULT
    if (existing.botEnabled === undefined) initData.botEnabled = false;
    if (existing.autoReplyEnabled === undefined) initData.autoReplyEnabled = false;

    // Default to Custom mode (user can select Travel, Healthcare, Support, etc. in Dashboard)
    if (!existing.savedIndustryMode) initData.savedIndustryMode = 'custom';

    // Populate generic starter keyword routes if not already configured
    if (!existing.keywordRoutes || existing.keywordRoutes.trim() === '') {
      initData.keywordRoutes = DEFAULT_KEYWORD_ROUTES;
    }

    if (Object.keys(initData).length > 0) {
      await setStorage(initData);
      console.log('[UTP] Initialized default extension settings (Auto-Reply disabled by default).');
    }
  } catch (err) {
    console.error('[UTP] onInstalled initialization error:', err);
  }
  });
}

// ─── Tab Routing Bridge ───────────────────────────────
async function routeToWhatsAppTab(payload) {
  const tabs = await chrome.tabs.query({ url: '*://web.whatsapp.com/*' });
  if (!tabs || tabs.length === 0) {
    throw new Error('WhatsApp Web is not open. Please open https://web.whatsapp.com/ in a browser tab.');
  }

  const rankedTabs = tabs.slice().sort((a, b) => {
    const scoreA = (a.currentWindow && a.active ? 40 : 0) + (a.active ? 20 : 0) + (a.currentWindow ? 10 : 0);
    const scoreB = (b.currentWindow && b.active ? 40 : 0) + (b.active ? 20 : 0) + (b.currentWindow ? 10 : 0);
    if (scoreA !== scoreB) return scoreB - scoreA;
    return (b.lastAccessed || 0) - (a.lastAccessed || 0);
  });

  let lastError = null;
  for (const tab of rankedTabs) {
    try {
      const response = await chrome.tabs.sendMessage(tab.id, payload);
      return response;
    } catch (err) {
      lastError = err;
      if (typeof chrome !== 'undefined' && chrome.scripting && (err.message?.includes('Receiving end does not exist') || err.message?.includes('Could not establish connection'))) {
        try {
          await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
          await new Promise(r => setTimeout(r, 200));
          const retryRes = await chrome.tabs.sendMessage(tab.id, payload);
          return retryRes;
        } catch (injectErr) {
          lastError = injectErr;
        }
      }
      console.warn('[UTP Background] routeToWhatsAppTab failed for tab ' + tab.id + ':', err.message);
    }
  }

  throw new Error(`WhatsApp Web content script did not respond (${lastError ? lastError.message : 'no response'}).`);
}

// ─── Message Handlers ─────────────────────────────────
export const MESSAGE_HANDLERS = {
  toggleSidePanel: async function (msg, sender, respond) {
    try {
      if (sender.tab && chrome.sidePanel && chrome.sidePanel.open) {
        await chrome.sidePanel.open({ tabId: sender.tab.id });
        respond({ status: 'ok' });
        return;
      }
      // Fallback: Open dashboard in new tab
      await chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
      respond({ status: 'ok' });
    } catch (e) {
      console.warn('[UTP] toggleSidePanel fallback to tab:', e.message);
      try {
        await chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
        respond({ status: 'ok' });
      } catch (err2) {
        respond({ status: 'error', error: err2.message });
      }
    }
  },
  openDashboard: async function (msg, sender, respond) {
    try {
      await chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
      respond({ status: 'ok' });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },

  // ─── Products Catalog Handlers ───────────────────────
  getProducts: async function (msg, sender, respond) {
    try {
      await productsRepo.seedIfEmpty();
      const products = await productsRepo.getAll(msg || {});
      respond({ status: 'success', products });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },
  saveProduct: async function (msg, sender, respond) {
    try {
      const payload = msg.product || msg;
      const product = msg.id
        ? await productsRepo.update(msg.id, payload)
        : await productsRepo.create(payload);
      respond({ status: 'success', product });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },
  deleteProduct: async function (msg, sender, respond) {
    try {
      const success = await productsRepo.deleteById(msg.id);
      respond({ status: success ? 'success' : 'error' });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },
  importProducts: async function (msg, sender, respond) {
    try {
      const count = await productsRepo.importProducts(msg.items);
      respond({ status: 'success', count });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },
  formatProductCard: async function (msg, sender, respond) {
    try {
      const card = formatProductForChat(msg.product);
      respond({ status: 'success', card });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },

  // ─── Templates Handlers ──────────────────────────────
  getTemplates: async function (msg, sender, respond) {
    try {
      await templatesRepo.seedIfEmpty();
      const templates = await templatesRepo.getAll(msg || {});
      respond({ status: 'success', templates });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },
  saveTemplate: async function (msg, sender, respond) {
    try {
      const payload = msg.template || msg;
      const template = msg.id
        ? await templatesRepo.update(msg.id, payload)
        : await templatesRepo.create(payload);
      respond({ status: 'success', template });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },
  deleteTemplate: async function (msg, sender, respond) {
    try {
      const success = await templatesRepo.deleteById(msg.id);
      respond({ status: success ? 'success' : 'error' });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },
  applyTemplate: async function (msg, sender, respond) {
    try {
      const interpolated = templatesRepo.interpolate(msg.text, msg.variables || {});
      respond({ status: 'success', text: interpolated });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },

  // ─── Interaction Activity Logs ───────────────────────
  getInteractionLogs: async function (msg, sender, respond) {
    try {
      const logs = await interactionLogger.getAll(msg.limit || 100);
      respond({ status: 'success', logs });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },
  clearInteractionLogs: async function (msg, sender, respond) {
    try {
      await interactionLogger.clear();
      respond({ status: 'success' });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },

  // ─── Leads CRM Handlers ──────────────────────────────
  updateLeadStage: async function (msg, sender, respond) {
    try {
      const lead = await leadsRepo.updateStage(msg.chatName, msg.stage);
      respond({ status: 'success', lead });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },
  updateLeadNotes: async function (msg, sender, respond) {
    try {
      const lead = await leadsRepo.updateNotes(msg.chatName, msg.notes);
      respond({ status: 'success', lead });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },
  updateLeadTags: async function (msg, sender, respond) {
    try {
      const lead = await leadsRepo.updateTags(msg.chatName, msg.tags);
      respond({ status: 'success', lead });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },
  updateLeadValue: async function (msg, sender, respond) {
    try {
      const lead = await leadsRepo.updateDealValue(msg.chatName, msg.amount, msg.currency);
      respond({ status: 'success', lead });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },

  // ─── Webhook & Google Sheets Helpers ─────────────────
  dispatchWebhook: async function (msg, sender, respond) {
    const startMs = Date.now();
    try {
      const url = (msg.url || msg.webhookUrl || '').trim();
      const payload = msg.payload || msg.lead || {};
      const result = await postWebhook(url, payload);
      await interactionLogger.record({
        direction: 'outgoing',
        type: 'webhook',
        action: 'webhook',
        contactName: payload.customerName || payload.chatName || 'Webhook Test',
        status: result.ok ? 'success' : 'error',
        latencyMs: Date.now() - startMs,
        details: { url: result.ok ? 'HTTP ' + result.status : result.error }
      }).catch(() => {});
      if (!result.ok) {
        respond({ status: 'error', error: result.error || `HTTP ${result.status}`, httpStatus: result.status });
        return;
      }
      respond({ status: 'success', httpStatus: result.status });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },

  // ─── Import-Only Crawler Lead Sync ───────────────────
  importCrawledLead: async function (msg, sender, respond) {
    const startMs = Date.now();
    try {
      const { chatContext, useAiExtract = false, forceSync = true, industryMode = 'travel', providerInfo = null } = msg || {};
      if (!chatContext || !chatContext.chatName) {
        respond({ status: 'error', error: 'Missing chatContext.chatName for import.' });
        return;
      }

      // 1. Merge visible DOM messages into Infinite Chat Ledger (read-only, no reply triggered)
      const ledgerKey = `chat_ledger_${(chatContext.chatName || 'unknown').replace(/[^a-zA-Z0-9]/g, '_')}`;
      const ledgerData = await chrome.storage.local.get([ledgerKey]);
      let messageLedger = Array.isArray(ledgerData[ledgerKey]) ? ledgerData[ledgerKey] : [];
      const domMessages = Array.isArray(chatContext.messages) ? chatContext.messages : [];
      if (domMessages.length > 0) {
        const tailWindow = messageLedger.slice(-15);
        domMessages.forEach(newMsg => {
          const cleanNewText = (newMsg.text || newMsg.content || '').replace(/^(Agent|Customer|Assistant|User):\s*/i, '').trim();
          if (!cleanNewText) return;
          const dup = tailWindow.some(oldMsg => (oldMsg.text || '').replace(/^(Agent|Customer|Assistant|User):\s*/i, '').trim() === cleanNewText);
          if (!dup) {
            const isAgent = newMsg.isFromMe === true || newMsg.sender === 'Agent';
            messageLedger.push({
              sender: isAgent ? 'Agent' : 'Customer',
              time: newMsg.time || '',
              text: cleanNewText,
              isFromMe: isAgent
            });
          }
        });
        if (messageLedger.length > 30) messageLedger = messageLedger.slice(messageLedger.length - 30);
        await chrome.storage.local.set({ [ledgerKey]: messageLedger });
      }

      // 2. Deterministic Local Field Extraction + Anti-Duplication Check (always runs, zero-LLM safe)
      const { leads = [], leadExtractionRules = '', providerInfo: storedProvider = null, antiDuplicateNumbers: storedAntiDup, gsheetWebhookUrl = '' } =
        await getStorage(['leads', 'leadExtractionRules', 'providerInfo', 'antiDuplicateNumbers', 'gsheetWebhookUrl']);
      const useAntiDup = msg.antiDuplicateNumbers !== undefined ? !!msg.antiDuplicateNumbers : (storedAntiDup !== false);

      const initialMatch = findDuplicateLeadIndex(leads, {
        chatName: chatContext.chatName,
        phoneNumber: chatContext.phoneNumber,
        contactInfo: chatContext.contactInfo
      });
      const existingLead = initialMatch.index !== -1 ? leads[initialMatch.index] : null;
      const localFields = extractLocalLeadFields(chatContext, existingLead);

      const finalPhoneMatch = localFields.phoneNumber
        ? findDuplicateLeadIndex(leads, {
            chatName: chatContext.chatName,
            phoneNumber: localFields.phoneNumber,
            contactInfo: localFields.phoneNumber
          })
        : initialMatch;

      // Strict Number Anti-Duplication: if this phone number is already in CRM, skip duplicate insert & Sheet push
      if (useAntiDup && finalPhoneMatch.index !== -1 && finalPhoneMatch.matchedBy === 'phone') {
        const dupLead = leads[finalPhoneMatch.index];
        const dupPhone = localFields.phoneNumber || dupLead.phoneNumber || getLeadPhone(dupLead) || chatContext.chatName;
        const gsheetConfigured = !!(gsheetWebhookUrl && /^https?:\/\//i.test(gsheetWebhookUrl));

        const { importCrawlerStats = { scannedCount: 0, syncedCount: 0, failedCount: 0, duplicateCount: 0 } } = await getStorage('importCrawlerStats');
        const nextStats = {
          ...importCrawlerStats,
          scannedCount: (importCrawlerStats.scannedCount || 0) + 1,
          duplicateCount: (importCrawlerStats.duplicateCount || 0) + 1,
          currentContact: chatContext.chatName,
          lastPhone: dupPhone,
          lastUpdatedAt: new Date().toISOString()
        };
        await setStorage({ importCrawlerStats: nextStats });

        await interactionLogger.record({
          direction: 'incoming',
          type: 'import_crawl',
          action: 'import_crawl_dedup',
          contactName: `${chatContext.chatName} (${dupPhone})`,
          replyText: 'Skipped duplicate phone number',
          status: 'skipped',
          latencyMs: Date.now() - startMs,
          details: { phone: dupPhone, duplicateSkipped: true }
        }).catch(() => {});

        respond({
          status: 'success',
          duplicateSkipped: true,
          lead: dupLead,
          phoneNumber: dupPhone,
          sheetSynced: false,
          gsheetConfigured,
          sheetError: ''
        });
        return;
      }

      let extractedInfo = localFields.extractedInfo;
      let crmStatus = localFields.crmStatus;

      // 3. Optional Read-Only AI Extraction (only if user opted in AND LLM is configured)
      const activeProvider = providerInfo || storedProvider;
      if (useAiExtract && activeProvider && activeProvider.model && domMessages.length > 0) {
        try {
          const transcript = domMessages.slice(-12).map(m => `${m.isFromMe ? 'Agent' : 'Customer'}: ${(m.text || '').replace(/^(Agent|Customer):\s*/i, '')}`).join('\n');
          const rulesPrompt = leadExtractionRules ? `Fields to extract: ${leadExtractionRules}.` : 'Extract Destination, Budget, Dates, PAX, and Special Requirements.';
          const extractCtx = {
            chatName: chatContext.chatName,
            messages: [{
              sender: 'Customer',
              text: `Analyze this WhatsApp chat transcript and ONLY output two metadata lines (do NOT write a chat reply to the customer):\nEXTRACTED_DATA: Destination: ..., Budget: ..., Special: ...\nCRM_STATUS: one of [Cold, Warm, Qualified, Booking Pending, Closed Won, Replied, Unreplied]\n\n${rulesPrompt}\n\nCHAT:\n${transcript}`
            }]
          };
          const aiRaw = await callLLM(extractCtx, activeProvider, industryMode || 'travel', false, 'You are a strict CRM data extractor. Only output EXTRACTED_DATA and CRM_STATUS lines.');
          const statusMatch = aiRaw && aiRaw.match(/CRM_STATUS:\s*([^\n]+)/i);
          const extractMatch = aiRaw && aiRaw.match(/EXTRACTED_DATA:\s*([^\n]+)/i);
          if (extractMatch && extractMatch[1].trim()) {
            extractedInfo = extractMatch[1].trim();
          }
          if (statusMatch && statusMatch[1].trim()) {
            crmStatus = statusMatch[1].trim().replace(/[\[\]]/g, '');
          }
        } catch (aiErr) {
          console.warn('[UTP Import] Optional AI extraction fell back to local extractor:', aiErr.message);
        }
      }

      // 4. Save lead locally + sync directly to Google Sheet (without touching reply quotas)
      const enrichedContext = {
        ...chatContext,
        contactInfo: localFields.phoneNumber || chatContext.contactInfo || chatContext.chatName,
        phoneNumber: localFields.phoneNumber || ''
      };

      const saveRes = await saveAutonomousLead(enrichedContext, industryMode || 'import_crawl', extractedInfo, crmStatus, {
        forceSync: !!forceSync,
        antiDuplicate: useAntiDup ? 'skip' : 'upsert',
        source: 'import_crawl',
        returnSyncResult: true
      });

      let sheetOk = saveRes && saveRes.sheetResult ? saveRes.sheetResult.ok : false;
      const sheetError = saveRes && saveRes.sheetResult ? saveRes.sheetResult.error : '';
      let sheetSkippedDup = false;
      if (sheetOk && saveRes?.sheetResult?.text) {
        try {
          const parsedSheet = JSON.parse(saveRes.sheetResult.text);
          if (parsedSheet && parsedSheet.skipped > 0 && !parsedSheet.inserted && !parsedSheet.updated) {
            sheetSkippedDup = true;
            sheetOk = false;
          }
        } catch (_) {}
      }

      // 5. Update crawl metrics & audit log
      const { importCrawlerStats = { scannedCount: 0, syncedCount: 0, failedCount: 0, duplicateCount: 0 } } = await getStorage('importCrawlerStats');
      const nextStats = {
        ...importCrawlerStats,
        scannedCount: (importCrawlerStats.scannedCount || 0) + 1,
        syncedCount: (importCrawlerStats.syncedCount || 0) + (sheetOk ? 1 : 0),
        duplicateCount: (importCrawlerStats.duplicateCount || 0) + (sheetSkippedDup ? 1 : 0),
        failedCount: (importCrawlerStats.failedCount || 0) + (saveRes?.gsheetConfigured && !sheetOk && !sheetSkippedDup ? 1 : 0),
        currentContact: chatContext.chatName,
        lastPhone: localFields.phoneNumber || chatContext.chatName,
        lastSheetError: sheetError || '',
        lastUpdatedAt: new Date().toISOString()
      };
      await setStorage({ importCrawlerStats: nextStats });

      await interactionLogger.record({
        direction: 'incoming',
        type: 'import_crawl',
        action: sheetSkippedDup ? 'import_crawl_dedup' : 'import_crawl',
        contactName: localFields.phoneNumber ? `${chatContext.chatName} (${localFields.phoneNumber})` : chatContext.chatName,
        replyText: sheetSkippedDup ? 'Already in Google Sheet (Skipped)' : String(extractedInfo || '').slice(0, 400),
        status: sheetSkippedDup ? 'skipped' : ((!saveRes?.gsheetConfigured || sheetOk) ? 'success' : 'error'),
        latencyMs: Date.now() - startMs,
        details: {
          phone: localFields.phoneNumber || 'Hidden',
          sheetSynced: sheetOk,
          duplicateSkipped: sheetSkippedDup || undefined,
          sheetError: sheetError || undefined,
          messageCount: chatContext.messageCount || domMessages.length
        }
      }).catch(() => {});

      respond({
        status: 'success',
        duplicateSkipped: sheetSkippedDup,
        lead: saveRes ? saveRes.lead : null,
        phoneNumber: localFields.phoneNumber || '',
        sheetSynced: sheetOk,
        gsheetConfigured: !!(saveRes && saveRes.gsheetConfigured),
        sheetError: sheetError || ''
      });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },

  syncAllLeadsToGoogleSheet: async function (msg, sender, respond) {
    try {
      const { leads = [], gsheetWebhookUrl = '', antiDuplicateNumbers } = await getStorage(['leads', 'gsheetWebhookUrl', 'antiDuplicateNumbers']);
      const targetUrl = (msg && msg.url) ? msg.url.trim() : gsheetWebhookUrl.trim();
      if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
        respond({ status: 'error', error: 'Google Sheet Web App URL is not configured.' });
        return;
      }
      if (!leads.length) {
        respond({ status: 'success', synced: 0, failed: 0, total: 0 });
        return;
      }

      const useAntiDup = antiDuplicateNumbers !== false;
      const { leads: uniqueLeads, removedCount } = deduplicateLeadsList(leads);
      if (removedCount > 0) {
        await setStorage({ leads: uniqueLeads });
      }

      let synced = 0;
      let failed = 0;
      let lastError = '';

      for (let i = 0; i < uniqueLeads.length; i++) {
        const payload = { ...uniqueLeads[i], antiDuplicate: useAntiDup ? 'skip' : 'upsert' };
        const res = await postWebhook(targetUrl, payload);
        if (res.ok) {
          synced++;
        } else {
          failed++;
          lastError = res.error || `HTTP ${res.status}`;
        }
        if (i < uniqueLeads.length - 1) {
          await new Promise(r => setTimeout(r, 120));
        }
      }

      await interactionLogger.record({
        direction: 'outgoing',
        type: 'import_crawl',
        action: 'import_crawl',
        contactName: `Bulk Sync (${uniqueLeads.length} unique leads)`,
        status: failed === 0 ? 'success' : 'error',
        details: { synced, failed, dedupedLocal: removedCount, lastError }
      }).catch(() => {});

      respond({ status: 'success', synced, failed, total: uniqueLeads.length, dedupedLocal: removedCount, lastError });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },

  // ─── AI Chat Summarizer (TL;DR) ──────────────────────
  summarizeChat: async function (msg, sender, respond) {
    try {
      const { chatContext, providerInfo } = msg || {};
      const stored = await getStorage(['providerInfo', 'knowledgeBase']);
      const activeProvider = providerInfo || stored.providerInfo;
      if (!activeProvider || !activeProvider.model) throw new Error('No LLM configured for summarization.');

      const messages = (chatContext && chatContext.messages) || [];
      if (messages.length === 0) throw new Error('No messages available to summarize.');

      const transcript = messages.map(m => `${m.sender || (m.isFromMe ? 'Agent' : 'Customer')}: ${m.text}`).join('\n');
      const summaryContext = {
        chatName: chatContext.chatName || 'Customer',
        messages: [{
          sender: 'Customer',
          text: `Please summarize this WhatsApp customer conversation into 3 concise bullet points:\n• Intent: Customer's primary objective\n• Key Details: Budget, dates, preferences or questions mentioned\n• Next Action: Recommended immediate agent step\n\nTRANSCRIPT:\n${transcript}`
        }]
      };

      const summary = await callLLM(summaryContext, activeProvider, 'custom', false, 'You are an executive CRM assistant. Provide an ultra-concise 3-bullet summary.');
      const cleanSummary = cleanAIResponse(summary);

      interactionLogger.record({
        direction: 'outgoing',
        type: 'summary',
        contactName: chatContext.chatName || 'Active Chat',
        replyText: cleanSummary,
        status: 'sent',
        details: { provider: activeProvider.provider }
      }).catch(() => {});

      respond({ status: 'success', summary: cleanSummary });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },

  // ─── In-Chat Translator ──────────────────────────────
  translateDraft: async function (msg, sender, respond) {
    try {
      const { text, targetLanguage = 'English', providerInfo } = msg || {};
      if (!text || !text.trim()) throw new Error('No text provided to translate.');

      const stored = await getStorage(['providerInfo']);
      const activeProvider = providerInfo || stored.providerInfo;
      if (!activeProvider || !activeProvider.model) throw new Error('No LLM configured for translation.');

      const promptContext = {
        chatName: 'Translation',
        messages: [{
          sender: 'Customer',
          text: `Translate the following text into ${targetLanguage} naturally and conversationally for WhatsApp. Return ONLY the translation, nothing else.\n\nTEXT:\n${text}`
        }]
      };

      const translated = await callLLM(promptContext, activeProvider, 'custom', false, 'You are a professional multilingual translator. Return ONLY the translated text without notes or explanations.');
      const clean = cleanAIResponse(translated);

      interactionLogger.record({
        direction: 'outgoing',
        type: 'translation',
        contactName: 'In-Chat Translation',
        replyText: clean,
        status: 'sent',
        details: { targetLanguage }
      }).catch(() => {});

      respond({ status: 'success', translation: clean });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },

  // ─── Full Backup & Restore ───────────────────────────
  exportFullBackup: async function (msg, sender, respond) {
    try {
      const backup = await backupRepo.createBackup();
      respond({ status: 'success', backup });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },
  importFullBackup: async function (msg, sender, respond) {
    try {
      const res = await backupRepo.restoreBackup(msg.backup);
      respond({ status: 'success', keysRestored: res.keysRestored });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },

  // ─── WhatsApp DOM Insertion Routing ──────────────────
  insertReplyDraft: async function (msg, sender, respond) {
    try {
      const res = await routeToWhatsAppTab({ action: 'insertReplyDraft', text: msg.text });
      interactionLogger.record({
        direction: 'outgoing',
        type: msg.type || 'product_card',
        contactName: msg.contactName || 'Active Chat',
        replyText: msg.text || '',
        status: res && res.status === 'success' ? 'drafted' : 'failed',
        details: msg.details || {}
      }).catch(() => {});
      respond(res);
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },
  insertAndSendDraft: async function (msg, sender, respond) {
    try {
      const res = await routeToWhatsAppTab({ action: 'insertAndSendDraft', text: msg.text });
      interactionLogger.record({
        direction: 'outgoing',
        type: msg.type || 'product_card',
        contactName: msg.contactName || 'Active Chat',
        replyText: msg.text || '',
        status: res && res.status === 'success' ? 'sent' : 'failed',
        details: msg.details || {}
      }).catch(() => {});
      respond(res);
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },
  triggerBroadcast: async function (msg, sender, respond) {
      const { numbers, messageDraft } = msg;
      if (!numbers || !numbers.length) return respond({ error: 'No numbers provided' });

      // We process this asynchronously in the background so we return immediately
      respond({ status: 'started' });

      // Rate-limiting loop (15-25 seconds between messages)
      for (let i = 0; i < numbers.length; i++) {
        try {
          let num = numbers[i].replace(/\D/g, '');
          if (!num) continue;
          
          // Auto-format Indian numbers: prepend '91' for 10-digit mobile numbers
          if (num.length === 10 && /^[6-9]/.test(num)) {
            num = '91' + num;
          } else if (num.length === 11 && num.startsWith('0')) {
            num = '91' + num.slice(1);
          }
          
          const tab = await chrome.tabs.create({ url: `https://web.whatsapp.com/send?phone=${num}&text=${encodeURIComponent(messageDraft)}` });
          
          await new Promise(r => setTimeout(r, 15000));
          
          try {
            await chrome.scripting.executeScript({
              target: { tabId: tab.id },
              func: () => {
                const sendBtn = document.querySelector('button[data-testid="compose-btn-send"], [data-icon*="send"]');
                if (sendBtn) {
                  const target = sendBtn.closest('button') || sendBtn;
                  target.click();
                }
              }
            });
          } catch (e) { console.error('[UTP] Broadcast click failed:', e); }

          await new Promise(r => setTimeout(r, 2000));
          try {
            await chrome.tabs.remove(tab.id);
          } catch (_) {}

          const randomDelay = Math.floor(Math.random() * 5000) + 5000;
          await new Promise(r => setTimeout(r, randomDelay));
        } catch (contactErr) {
          console.error('[UTP] Broadcast contact error:', contactErr);
        }
      }
  },

  generateReply: async function (msg, sender, respond) {
    try {
      const { chatContext, providerInfo, industryMode, customPrompt } = msg;

      // 1. Check constraints & rate limits
      const now = Date.now();
      const { burstLog = [], burstCooldownUntil = 0, dailyStats = { date: '', count: 0 }, maxDailyReplies = 100, knowledgeBase = '', mediaVault = [], 'burst-protection-toggle': burstProtectionToggle, 'daily-limit-toggle': dailyLimitToggle } = await getStorage(['burstLog', 'burstCooldownUntil', 'dailyStats', 'maxDailyReplies', 'knowledgeBase', 'mediaVault', 'burst-protection-toggle', 'daily-limit-toggle']);
      
      const isBurstProtected = burstProtectionToggle !== false;
      const isDailyLimitActive = dailyLimitToggle !== false;

      if (isBurstProtected && now < burstCooldownUntil) throw new Error('[Safety Guardrail] Burst protection cooldown active.');

      const oneMinAgo = now - 60000;
      let recentBursts = burstLog.filter(t => t > oneMinAgo);
      if (isBurstProtected && recentBursts.length >= 6) {
          await setStorage({ burstCooldownUntil: now + 60000 });
          throw new Error('[Safety Guardrail] Burst rate limit exceeded (max 6 msgs/min). Cooling down for 60s.');
      }

      const today = new Date().toISOString().slice(0, 10);
      if (dailyStats.date !== today) { dailyStats.date = today; dailyStats.count = 0; }
      
      if (isDailyLimitActive && dailyStats.count >= maxDailyReplies) {
          await setStorage({ autoReplyEnabled: false });
          throw new Error(`[Safety Guardrail] Daily limit of ${maxDailyReplies} reached. Auto Mode disabled.`);
      }

      // 2. Check for contact blocklist and customer opt-out requests
      const { blocklist = '' } = await getStorage('blocklist');
      const cleanBlocklist = blocklist.split('\n').map(s => s.trim().toLowerCase()).filter(Boolean);
      const contactName = (chatContext && chatContext.chatName ? chatContext.chatName : '').trim().toLowerCase();

      if (contactName && cleanBlocklist.includes(contactName)) {
        console.warn(`[UTP] Contact "${chatContext.chatName}" is in blocklist. Refusing auto-reply.`);
        respond({ status: 'error', error: `[Safety Guardrail] Contact "${chatContext.chatName}" is in blocklist. Auto-reply blocked.` });
        return;
      }

      if (chatContext.messages && chatContext.messages.length > 0) {
        const lastIncoming = [...chatContext.messages].reverse().find(m => !m.isFromMe && m.sender !== 'Agent');
        const lastOverall = chatContext.messages[chatContext.messages.length - 1];
        const isLastAgent = lastOverall.isFromMe || lastOverall.sender === 'Agent';
        // Only trigger opt-out if the customer's latest incoming message is an opt-out
        if (lastIncoming && isCustomerOptOut(lastIncoming.text) && (!isLastAgent || lastOverall.text === lastIncoming.text)) {
          console.log(`[UTP] Customer opt-out requested by "${chatContext.chatName}"`);
          await saveAutonomousLead(chatContext, industryMode || 'travel', 'Customer requested opt-out', 'Opted Out');
          
          // Automatically add to blocklist so auto-reply ceases permanently
          if (contactName && !cleanBlocklist.includes(contactName)) {
            await setStorage({ blocklist: (blocklist ? blocklist.trim() + '\n' : '') + chatContext.chatName });
          }
          
          const optOutResponse = "Thank you for letting us know. We have recorded your preference and will not send further automated updates. Have a wonderful day!";
          respond({ status: 'success', data: optOutResponse, isOptOut: true });
          return;
        }
      }

      // 3. Infinite Chat Ledger Engine
      const ledgerKey = `chat_ledger_${(chatContext.chatName || 'unknown').replace(/[^a-zA-Z0-9]/g, '_')}`;
      const ledgerData = await chrome.storage.local.get([ledgerKey]);
      let messageLedger = ledgerData[ledgerKey] || [];

      function normalizeMsgTime(t) {
        if (!t || typeof t !== 'string') return '';
        const m = t.match(/(\d{1,2}:\d{2})\s*(am|pm)?/i);
        return m ? `${m[1].padStart(5, '0')} ${(m[2] || '').toLowerCase()}`.trim() : t.trim().toLowerCase();
      }

      // Merge fresh DOM messages into persistent local ledger safely
      const domMessages = chatContext.messages || [];
      domMessages.forEach(newMsg => {
          const cleanNewText = (newMsg.text || newMsg.content || '').replace(/^(Agent|Customer|Assistant|User):\s*/i, '').trim();
          if (!cleanNewText) return;

          // Check against recent ledger tail to avoid duplicates while preserving short conversational turns
          const tailWindow = messageLedger.slice(-15);
          const matchingOld = tailWindow.find(oldMsg => {
              const cleanOldText = (oldMsg.text || oldMsg.content || '').replace(/^(Agent|Customer|Assistant|User):\s*/i, '').trim();
              if (cleanOldText !== cleanNewText) return false;
              if (oldMsg.time && newMsg.time) {
                const normOld = normalizeMsgTime(oldMsg.time);
                const normNew = normalizeMsgTime(newMsg.time);
                if (normOld && normNew && normOld !== normNew) return false;
              }
              return true;
          });

          if (matchingOld) {
              // Message is already recorded in the ledger. If the ledger knew it was from the Agent, preserve it!
              if (matchingOld.isFromMe || matchingOld.sender === 'Agent') {
                  newMsg.isFromMe = true;
                  newMsg.sender = 'Agent';
              }
          } else {
              const isAgent = newMsg.isFromMe === true || newMsg.sender === 'Agent' || /^(agent|assistant|bot):\s*/i.test(newMsg.text || '');
              messageLedger.push({
                  sender: isAgent ? 'Agent' : 'Customer',
                  time: newMsg.time || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                  text: cleanNewText,
                  isFromMe: isAgent
              });
          }
      });

      // Fetch User-Configured Context Limits & Storage Settings
      const { maxHistoryMessages = 30, maxCharacterBudget = 15000, keywordRoutesParsed = [], customPrompts = {}, leads = [], productCatalog = '' } = await getStorage(['maxHistoryMessages', 'maxCharacterBudget', 'keywordRoutesParsed', 'customPrompts', 'leads', 'productCatalog']);

      // Context Trimming based on budget
      let totalChars = 0;
      let trimmedLedger = [];
      for (let i = messageLedger.length - 1; i >= 0; i--) {
          const msgLen = (messageLedger[i].text || '').length;
          if (totalChars + msgLen > maxCharacterBudget && trimmedLedger.length >= 5) {
              break;
          }
          totalChars += msgLen;
          trimmedLedger.unshift(messageLedger[i]);
      }
      
      if (trimmedLedger.length > maxHistoryMessages) {
          trimmedLedger = trimmedLedger.slice(trimmedLedger.length - maxHistoryMessages);
      }
      messageLedger = trimmedLedger;

      let savePayload = {};
      savePayload[ledgerKey] = messageLedger;
      await chrome.storage.local.set(savePayload);

      chatContext.messages = messageLedger;

      // 4. Keyword Intent Routing
      let currentMode = industryMode || 'travel';
      if (keywordRoutesParsed.length > 0 && chatContext.messages) {
          const lastIncoming = chatContext.messages.filter(m => !m.isFromMe && m.sender !== 'Agent').slice(-3).map(m => (m.text || '').toLowerCase()).join(' ');
          for (const rule of keywordRoutesParsed) {
              const keywords = rule.keyword.split(',').map(k => k.trim().toLowerCase());
              if (keywords.some(k => k && lastIncoming.includes(k))) {
                  currentMode = rule.mode;
                  break;
              }
          }
      }

      // 5. CRM Memory & Manual Notes Injection
      let knownFacts = 'None';
      let manualNotes = 'None';
      const customerLead = leads.find(l => l.chatName === chatContext.chatName);
      if (customerLead) {
          if (customerLead.extractedInfo && customerLead.extractedInfo !== 'N/A') knownFacts = customerLead.extractedInfo;
          if (customerLead.manualNotes) manualNotes = customerLead.manualNotes;
      }
      
      let dynamicContext = `[REAL-TIME SYSTEM CONTEXT]\nCurrent Time: ${new Date().toLocaleString('en-IN')}\n[LONG-TERM CUSTOMER MEMORY]\nKnown Facts: ${knownFacts}\nAgent Memory Notes: ${manualNotes}\n`;

      // 6. Dynamic Product Catalog (RAG) Matching — Prioritizes Recent Inquiry
      if (productCatalog && productCatalog.trim() !== '') {
        const catalogLines = productCatalog.split('\n').filter(l => l.includes('=='));
        const recentIncoming = (chatContext.messages || []).filter(m => !m.isFromMe && m.sender !== 'Agent').slice(-3).map(m => m.text || '').join(' ').toLowerCase();
        const fullCustomerText = (chatContext.messages || []).map(m => m.text || '').join(' ').toLowerCase();
        
        let matchedCatalogItems = [];
        for (const line of catalogLines) {
          const parts = line.split('==');
          if (parts.length >= 2) {
            const keywords = parts[0].split(',').map(k => k.trim().toLowerCase());
            const details = parts.slice(1).join('==').trim();
            if (keywords.some(k => k && recentIncoming.includes(k))) {
              matchedCatalogItems.unshift(details);
            } else if (keywords.some(k => k && fullCustomerText.includes(k))) {
              matchedCatalogItems.push(details);
            }
          }
        }
        matchedCatalogItems = [...new Set(matchedCatalogItems)].slice(0, 2);
        if (matchedCatalogItems.length > 0) {
          dynamicContext += `\n[APPROVED PRODUCT CATALOG REFERENCE]\n${matchedCatalogItems.join('\n\n')}\n`;
        }
      }

      // 7. Generate AI Text
      const effectiveCustomPrompt = customPrompt || customPrompts[currentMode] || customPrompts.custom || null;
      const draft = await callLLM(chatContext, providerInfo, currentMode, false, effectiveCustomPrompt, knowledgeBase, dynamicContext);
      if (!draft || !draft.trim()) throw new Error('[Generation Stage] Empty response from LLM');
      
      let cleanDraft = draft;
      let extractedInfo = 'N/A';
      let crmStatus = 'New';

      // Parse JSON extraction block if present
      const jsonMatch = cleanDraft.match(/```json\s*(\{[\s\S]*?\})\s*```/) || cleanDraft.match(/(\{"crmStatus"[\s\S]*?\})/);
      if (jsonMatch) {
          try {
              const parsed = JSON.parse(jsonMatch[1]);
              if (parsed.crmStatus) crmStatus = parsed.crmStatus;
              if (parsed.extractedInfo) extractedInfo = parsed.extractedInfo;
              cleanDraft = cleanDraft.replace(jsonMatch[0], '').trim();
          } catch (_) {}
      }

      const VALID_CRM_STAGES = ['Cold', 'Warm', 'Qualified', 'Booking Pending', 'Closed Won', 'New', 'Pending', 'Booked', 'Opted Out'];

      const statusMatch = cleanDraft.match(/CRM_STATUS:\s*([^\n]+)/i);
      if (statusMatch) {
          const rawStatus = statusMatch[1].trim();
          const matched = VALID_CRM_STAGES.find(s => rawStatus.toLowerCase().includes(s.toLowerCase()));
          crmStatus = matched || crmStatus;
          cleanDraft = cleanDraft.replace(/CRM_STATUS:\s*[^\n]+/i, '').trim();
      }

      const extractMatch = cleanDraft.match(/EXTRACTED_DATA:\s*([^\n]+(?:\n(?!(?:CRM_STATUS:|$))[^\n]+)*)/i);
      if (extractMatch) {
          extractedInfo = extractMatch[1].trim();
          cleanDraft = cleanDraft.replace(/EXTRACTED_DATA:\s*[\s\S]*?(?=(?:CRM_STATUS:|$))/i, '').trim();
      }

      let sanitizedDraft = cleanAIResponse(cleanDraft);
      if (!sanitizedDraft) {
          throw new Error('[Generation Stage] LLM generated a blank or corrupted message.');
      }
      
      // Record Agent reply in Infinite Chat Ledger
      messageLedger.push({ sender: 'Agent', time: new Date().toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'}), text: sanitizedDraft, isFromMe: true });
      if (messageLedger.length > 30) messageLedger = messageLedger.slice(messageLedger.length - 30);
      let afterPayload = {};
      afterPayload[ledgerKey] = messageLedger;
      await chrome.storage.local.set(afterPayload);

      let matchedItem = null;

      // 8. Scan for Media Vault Keywords
      if (chatContext.messages && chatContext.messages.length > 0) {
          const lastIncoming = chatContext.messages.filter(m => !m.isFromMe && m.sender !== 'Agent').pop();
          if (lastIncoming) {
              const text = lastIncoming.text.toLowerCase();
              for (const item of mediaVault) {
                  if (text.includes(item.keyword.toLowerCase())) {
                      matchedItem = item;
                      break; 
                  }
              }
          }
      }

      recentBursts.push(now);
      dailyStats.count++;
      await setStorage({ burstLog: recentBursts, dailyStats });

      // Update CRM Memory
      const memoryKey = `crm_mem_${(chatContext.chatName || 'unknown').replace(/[^a-zA-Z0-9]/g, '_')}`;
      const memoryData = await chrome.storage.local.get([memoryKey]);
      const pastMemory = memoryData[memoryKey];

      const infoStr = typeof extractedInfo === 'string' ? extractedInfo : JSON.stringify(extractedInfo);
      let mergedExtracted = extractedInfo;
      if ((!extractedInfo || extractedInfo === 'N/A' || infoStr.toLowerCase() === 'pending') && pastMemory) {
          mergedExtracted = pastMemory.extractedInfo;
      }

      let mergedStatus = crmStatus;
      if ((!crmStatus || crmStatus === 'New') && pastMemory) {
          mergedStatus = pastMemory.status;
      }

      let memoryPayload = {};
      memoryPayload[memoryKey] = {
          extractedInfo: mergedExtracted,
          status: mergedStatus,
          lastInteraction: new Date().toISOString()
      };
      await chrome.storage.local.set(memoryPayload);

      await saveAutonomousLead(chatContext, currentMode, mergedExtracted, mergedStatus);

      interactionLogger.record({
        direction: 'outgoing',
        type: 'auto_reply',
        action: 'auto_reply',
        contactName: chatContext.chatName || 'Customer',
        model: providerInfo?.model || '',
        replyText: sanitizedDraft,
        status: 'success',
        details: { crmStatus: mergedStatus, extractedInfo: mergedExtracted }
      }).catch(() => {});
      
      if (matchedItem) {
          respond({ status: 'success', data: sanitizedDraft, matchedItem: matchedItem, extractedInfo: extractedInfo });
      } else {
          respond({ status: 'success', data: sanitizedDraft, extractedInfo: extractedInfo });
      }
    } catch (e) {
      await logEvent('error', 'llm_error', { error: e.message });
      respond({ status: 'error', error: e.message });
    }
  },

  refreshModels: async function (msg, sender, respond) {
    try {
      const { providerInfo } = msg;
      const models = await fetchModels(providerInfo);
      respond({ status: 'success', data: models });
    } catch (e) {
      respond({ status: 'error', error: e.message || 'Unreachable' });
    }
  },

  testConnection: async function (msg, sender, respond) {
    try {
      const { providerInfo } = msg;
      if (!providerInfo.model) {
        respond({ status: 'error', error: 'Invalid model — select or type a model name' });
        return;
      }
      const needsKey = !['lmstudio', 'ollama', 'vllm', 'local-compatible'].includes(providerInfo.provider);
      if (needsKey && !providerInfo.apiKey) {
        respond({ status: 'error', error: 'Missing API key' });
        return;
      }

      await logEvent('info', 'test_connection_started', { provider: providerInfo.provider, model: providerInfo.model });

      // Step 1: Model validation for LM Studio
      if (providerInfo.provider === 'lmstudio') {
        const val = await validateLmStudioModel(providerInfo.baseUrl, providerInfo.model);
        if (!val.valid) {
          await logEvent('warn', 'test_connection_model_mismatch', { error: val.message });
          respond({ status: 'error', error: val.message });
          return;
        }
      } else if (['ollama', 'vllm', 'local-compatible', 'openai', 'deepseek', 'openrouter', 'nvidia'].includes(providerInfo.provider)) {
        try {
          await fetchModels(providerInfo);
        } catch (_) { /* non-fatal — model listing is bonus */ }
      }

      // Step 2: Send a lightweight prompt to confirm end-to-end functionality
      const testCtx = {
        messages: [{ sender: 'Customer', time: '12:00', text: 'Hello, are you available?', isFromMe: false }]
      };
      await callLLM(testCtx, providerInfo, 'travel');

      await logEvent('info', 'test_connection_success', { provider: providerInfo.provider, model: providerInfo.model });
      respond({ status: 'success' });
    } catch (e) {
      let err = e.message || 'Unknown error';
      if (err.includes('Failed to fetch') || err.includes('NetworkError')) err = 'Unreachable — check URL and ensure server is running';
      await logEvent('error', 'test_connection_failed', { error: err });
      respond({ status: 'error', error: err });
    }
  },

  scheduleFollowUp: async function (msg, sender, respond) {
    try {
      const { chatName, chatContext, providerInfo, delayHours, maxFollowups, industryMode } = msg;
      const alarmName = 'followup_' + chatName + '_' + Date.now();
      const delayMinutes = delayHours * 60;

      const { followUpJobs = {} } = await getStorage('followUpJobs');
      followUpJobs[alarmName] = {
        chatName: chatName,
        chatContext: chatContext,
        providerInfo: providerInfo,
        industryMode: industryMode || 'travel',
        scheduledFor: Date.now() + delayMinutes * 60000,
        maxFollowups: maxFollowups || 3,
        count: 0,
        status: 'pending'
      };
      await setStorage({ followUpJobs: followUpJobs });
      chrome.alarms.create(alarmName, { delayInMinutes: delayMinutes });
      await logEvent('info', 'followup_scheduled', { chatName: chatName, delayHours: delayHours });
      respond({ status: 'success' });
    } catch (e) {
      respond({ status: 'error', error: e.message });
    }
  },

  log: async function (msg, sender, respond) {
    await logEvent(msg.level, msg.event, msg.details);
    respond({ status: 'ok' });
  }
};

// ─── Message Router ───────────────────────────────────
if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage && chrome.runtime.onMessage.addListener) {
  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!message || !message.action) return false;
    const handler = MESSAGE_HANDLERS[message.action];
    if (handler) {
      Promise.resolve(handler(message, sender, sendResponse)).catch(err => {
        console.error('[UTP] Uncaught handler error for action:', message.action, err);
        try {
          sendResponse({ status: 'error', error: err && err.message ? err.message : String(err) });
        } catch (_) {}
      });
      return true; // keep channel open for async response
    }
    return false;
  });
}

// ─── Model Fetching ───────────────────────────────────
export async function fetchModels(providerInfo) {
  const provider = providerInfo.provider;
  const apiKey = providerInfo.apiKey;
  const baseUrl = providerInfo.baseUrl;

  let url;
  if (provider === 'lmstudio' || provider === 'local-compatible' || provider === 'vllm') {
    const effectiveBase = baseUrl || (provider === 'vllm' ? 'http://127.0.0.1:8000' : (provider === 'lmstudio' ? 'http://127.0.0.1:1234' : 'http://127.0.0.1:8000'));
    const cleanBase = effectiveBase.replace(/\/+$/, '');
    url = cleanBase.endsWith('/v1') ? `${cleanBase}/models` : `${cleanBase}/v1/models`;
  } else if (provider === 'ollama') {
    const cleanBase = (baseUrl || 'http://127.0.0.1:11434').replace('localhost', '127.0.0.1').replace(/\/$/, '');
    url = `${cleanBase}/api/tags`;
  } else if (provider === 'openai') {
    url = 'https://api.openai.com/v1/models';
  } else if (provider === 'deepseek') {
    url = 'https://api.deepseek.com/models';
  } else if (provider === 'openrouter') {
    url = 'https://openrouter.ai/api/v1/models';
  } else if (provider === 'nvidia') {
    url = (baseUrl && baseUrl.startsWith('http'))
      ? (baseUrl.endsWith('/') ? baseUrl + 'models' : baseUrl + '/models')
      : 'https://integrate.api.nvidia.com/v1/models';
  } else if (provider === 'claude') {
    return [
      'claude-3-7-sonnet',
      'claude-3-5-sonnet-20241022',
      'claude-3-5-haiku-20241022',
      'claude-3-opus-20240229',
      'claude-3-haiku-20240307'
    ];
  } else if (provider === 'gemini') {
    return [
      'gemini-2.0-flash',
      'gemini-1.5-flash',
      'gemini-1.5-pro',
      'gemini-2.5-flash-preview',
      'gemini-2.0-pro-exp-02-05'
    ];
  } else {
    return [];
  }

  const needsKey = !['lmstudio', 'ollama', 'vllm', 'local-compatible'].includes(provider);
  if (needsKey && (!apiKey || !apiKey.trim())) throw new Error('Missing API key');

  const cleanKey = apiKey ? apiKey.trim().replace(/^["']|["']$/g, '') : '';
  const headers = {};
  if (cleanKey) headers['Authorization'] = 'Bearer ' + cleanKey;

  let response;
  try {
    response = await fetch(url, { headers: headers });
  } catch (err) {
    if (provider === 'vllm' || provider === 'local-compatible') {
      return [
        'qwen3:8b',
        'qwen3.5-35b-a3b',
        'qwen3.5-397b-a17b',
        'deepseek-v3.2',
        'deepseek-coder-v3',
        'llama-4-scout',
        'llama-4-maverick',
        'mistral-large-3',
        'devstral-2',
        'gpt-oss-20b',
        'gpt-oss-120b'
      ];
    }
    if (provider === 'nvidia') {
      return [
        'meta/llama-3.3-70b-instruct',
        'nvidia/llama-3.1-nemotron-70b-instruct',
        'deepseek-ai/deepseek-r1',
        'deepseek-ai/deepseek-v3',
        'meta/llama-3.1-405b-instruct',
        'meta/llama-3.1-70b-instruct',
        'mistralai/mistral-large-2-instruct',
        'qwen/qwen2.5-72b-instruct'
      ];
    }
    throw new Error('Unreachable: ' + err.message);
  }

  if (!response.ok) {
    if (provider === 'vllm' || provider === 'local-compatible') {
      return [
        'qwen3:8b',
        'qwen3.5-35b-a3b',
        'qwen3.5-397b-a17b',
        'deepseek-v3.2',
        'deepseek-coder-v3',
        'llama-4-scout',
        'llama-4-maverick',
        'mistral-large-3',
        'devstral-2',
        'gpt-oss-20b',
        'gpt-oss-120b'
      ];
    }
    if (provider === 'nvidia') {
      return [
        'meta/llama-3.3-70b-instruct',
        'nvidia/llama-3.1-nemotron-70b-instruct',
        'deepseek-ai/deepseek-r1',
        'deepseek-ai/deepseek-v3',
        'meta/llama-3.1-405b-instruct',
        'meta/llama-3.1-70b-instruct',
        'mistralai/mistral-large-2-instruct',
        'qwen/qwen2.5-72b-instruct'
      ];
    }
    throw new Error('Unreachable: ' + response.statusText);
  }

  const data = await response.json();
  
  if (provider === 'ollama' && data && data.models) {
    return data.models.map(m => m.name || m.model);
  }

  if (data && data.data && data.data.length > 0) {
    return data.data.map(m => m.id);
  }

  throw new Error('No models available from server');
}

// ─── Follow-Up Alarm Handler ──────────────────────────
if (typeof chrome !== 'undefined' && chrome.alarms && chrome.alarms.onAlarm && chrome.alarms.onAlarm.addListener) {
  chrome.alarms.onAlarm.addListener(async function (alarm) {
    if (!alarm.name.startsWith('followup_')) return;

    const { followUpJobs = {} } = await getStorage('followUpJobs');
    const job = followUpJobs[alarm.name];
    if (!job || job.status !== 'pending') return;

    try {
      const { customPrompts = {}, leadExtractionRules = '', knowledgeBase = '' } = await getStorage(['customPrompts', 'leadExtractionRules', 'knowledgeBase']);
      const customPrompt = customPrompts[job.industryMode] || null;
      let followUpRules = '';
      if (leadExtractionRules) {
          followUpRules = `\n\nCRITICAL INSTRUCTION: After you write your reply, add a new line with "EXTRACTED_DATA:" followed by the customer's: ${leadExtractionRules}. Write "Pending" for unknown fields.\nThen on a new line write "CRM_STATUS:" followed by exactly one of: [Cold, Warm, Qualified, Booking Pending].`;
      }
      const draftRaw = await callLLM(job.chatContext, job.providerInfo, job.industryMode || 'travel', true, customPrompt, knowledgeBase, followUpRules);
      const draftClean = cleanAIResponse(
        String(draftRaw || '')
          .replace(/EXTRACTED_DATA:\s*[^\n]+/gi, '')
          .replace(/CRM_STATUS:\s*[^\n]+/gi, '')
      );
      job.status = 'ready';
      job.draft = draftClean || draftRaw;
      job.count = (job.count || 0) + 1;
      await setStorage({ followUpJobs: followUpJobs });
      await logEvent('info', 'followup_ready', { chatName: job.chatName, draft: draft.slice(0, 100) });
    } catch (e) {
      job.status = 'error';
      job.error = e.message;
      await setStorage({ followUpJobs: followUpJobs });
      await logEvent('error', 'followup_failed', { chatName: job.chatName, error: e.message });
    }
  });
}

export function isAppsScriptUrl(url) {
  return /^https:\/\/script\.(?:google|googleusercontent)\.com\//i.test(String(url || '').trim());
}

export async function postWebhook(url, payload) {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
    return { ok: false, status: 0, error: 'Invalid or missing webhook URL.' };
  }

  // Google Apps Script Web Apps fail CORS preflight (OPTIONS) if Content-Type is application/json.
  // Using text/plain avoids preflight while still delivering raw JSON in e.postData.contents.
  const contentType = isAppsScriptUrl(cleanUrl) ? 'text/plain;charset=utf-8' : 'application/json';

  try {
    const res = await fetch(cleanUrl, {
      method: 'POST',
      headers: { 'Content-Type': contentType },
      body: JSON.stringify(payload || {})
    });

    let bodyText = '';
    if (res && typeof res.text === 'function') {
      try { bodyText = await res.text(); } catch (_) {}
    }

    if (res && res.url && res.url.includes('accounts.google.com')) {
      return { ok: false, status: 401, error: 'Google Apps Script requires login. Redeploy with "Who has access: Anyone".' };
    }

    if (bodyText && /^\s*<!doctype\s+html|^\s*<html/i.test(bodyText)) {
      return { ok: false, status: res?.status || 403, error: 'Google Sheet returned HTML instead of response. Check Apps Script deployment access ("Anyone").' };
    }

    if (!res || res.ok === false) {
      return { ok: false, status: res ? res.status : 0, error: `HTTP ${res ? res.status : 'error'}${bodyText ? ': ' + bodyText.slice(0, 120) : ''}` };
    }

    return { ok: true, status: res.status || 200, text: bodyText };
  } catch (err) {
    return { ok: false, status: 0, error: err && err.message ? err.message : 'Network error' };
  }
}

export function extractLocalLeadFields(chatContext, existingLead = null) {
  const messages = Array.isArray(chatContext && chatContext.messages) ? chatContext.messages : [];
  const customerTexts = messages
    .filter(m => !m.isFromMe && m.sender !== 'Agent')
    .map(m => (m.text || '').replace(/^(Agent|Customer):\s*/i, '').trim())
    .filter(Boolean);
  const allTexts = messages
    .map(m => (m.text || '').replace(/^(Agent|Customer):\s*/i, '').trim())
    .filter(Boolean);

  const joinedCustomer = customerTexts.join(' | ');
  const joinedAll = allTexts.join(' | ');

  // Phone number extraction (explicit -> chatName -> message text)
  const phoneRegex = /(?:\+\d{1,3}[\s.-]?)?(?:\(?\d{2,5}\)?[\s.-]?\d{3,5}(?:[\s.-]?\d{2,5}){0,2}|\d{10,15})/g;
  let phoneNumber = (chatContext && chatContext.phoneNumber) ? String(chatContext.phoneNumber).trim() : '';
  if (!phoneNumber && chatContext && chatContext.chatName && /\d{8,}/.test(chatContext.chatName.replace(/[\s\-()+]/g, ''))) {
    phoneNumber = chatContext.chatName.trim();
  }
  if (!phoneNumber && joinedCustomer) {
    const matches = joinedCustomer.match(phoneRegex) || [];
    for (const candidate of matches) {
      const cleaned = candidate.trim();
      const digits = cleaned.replace(/\D/g, '');
      if (digits.length >= 10 && digits.length <= 15 && !/^\d{4}[-.]\d{2}[-.]\d{2}$/.test(cleaned)) {
        phoneNumber = cleaned;
        break;
      }
    }
  }
  if (!phoneNumber && existingLead && existingLead.contactInfo && /\d{7,}/.test(String(existingLead.contactInfo))) {
    phoneNumber = existingLead.contactInfo;
  }

  // Budget / Price mention
  let budget = 'Pending';
  const budgetMatch = joinedAll.match(/(?:budget|price|cost|quote|rs\.?|inr|₹)\s*[:\-]?\s*(₹?\s?[\d,]+(?:\.\d+)?\s*(?:k|lakh|lac|cr)?)/i) ||
                      joinedAll.match(/(₹\s?[\d,]+(?:\s*(?:k|lakh|lac|cr))?)/i);
  if (budgetMatch) {
    budget = budgetMatch[1].trim();
  }

  // Destination / Interest extraction
  const knownTopics = [
    'kashmir', 'ladakh', 'himachal', 'manali', 'shimla', 'kerala', 'goa', 'rajasthan',
    'jaipur', 'udaipur', 'andaman', 'sikkim', 'gangtok', 'darjeeling', 'uttarakhand',
    'dubai', 'europe', 'vietnam', 'bali',
    'singapore', 'malaysia', 'thailand', 'nepal', 'bhutan', 'sri lanka', 'australia',
    'new zealand', 'japan', 'usa', 'maldives', 'mauritius'
  ];
  const matchedTopics = knownTopics.filter(t => joinedAll.toLowerCase().includes(t))
    .map(t => t.replace(/\b\w/g, c => c.toUpperCase()));
  const destination = matchedTopics.length > 0 ? matchedTopics.slice(0, 3).join(' / ') : 'Pending';

  // Email or Special notes
  const emailMatch = joinedAll.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
  const lastMsg = messages.length > 0 ? messages[messages.length - 1] : null;
  const specialParts = [];
  if (emailMatch) specialParts.push(`Email: ${emailMatch[0]}`);
  if (chatContext && chatContext.aboutBio) specialParts.push(`About: ${chatContext.aboutBio}`);
  if (chatContext && chatContext.unreadCount > 0) specialParts.push(`Unread: ${chatContext.unreadCount}`);
  const special = specialParts.length > 0 ? specialParts.join('; ') : 'Pending';

  let extractedInfo = '';
  if (destination !== 'Pending' || budget !== 'Pending' || special !== 'Pending') {
    extractedInfo = `Destination: ${destination}, Budget: ${budget}, Special: ${special}`;
  } else if (existingLead && existingLead.extractedInfo && existingLead.extractedInfo !== 'N/A') {
    extractedInfo = existingLead.extractedInfo;
  } else if (joinedCustomer) {
    extractedInfo = maskSensitiveData(joinedCustomer.slice(0, 180));
  } else {
    extractedInfo = 'N/A';
  }

  // CRM status heuristic
  let crmStatus = 'Scanned';
  if (existingLead && existingLead.status && !['New', 'Captured', 'Scanned'].includes(existingLead.status)) {
    crmStatus = existingLead.status;
  } else if (lastMsg) {
    if (chatContext.unreadCount > 0) crmStatus = 'Unread';
    else if (lastMsg.isFromMe || lastMsg.sender === 'Agent') crmStatus = 'Replied';
    else crmStatus = 'Unreplied';
  }

  return {
    phoneNumber: phoneNumber || '',
    extractedInfo,
    crmStatus,
    destination,
    budget,
    special
  };
}

export async function saveAutonomousLead(chatContext, industryMode, extractedInfo = '', crmStatus = 'New', options = {}) {
  try {
      const { leads = [], crmWebhookUrl = '', gsheetWebhookUrl = '', webhookActive } = await getStorage(['leads', 'crmWebhookUrl', 'gsheetWebhookUrl', 'webhookActive']);

      const messages = (chatContext && chatContext.messages) || [];
      const repliesCount = messages.filter(m => m.isFromMe || m.sender === 'Agent').length;
      const totalMessagesScanned = (chatContext && chatContext.messageCount) || messages.length;
      
      const istDate = new Date().toLocaleString('en-IN', { 
          timeZone: 'Asia/Kolkata', 
          day: '2-digit', 
          month: '2-digit', 
          year: 'numeric', 
          hour: '2-digit', 
          minute: '2-digit', 
          hour12: true 
      });

      const chatName = (chatContext && chatContext.chatName) || 'Unknown';
      const phoneNumber = (chatContext && chatContext.phoneNumber) || '';
      const matched = findDuplicateLeadIndex(leads, {
        chatName,
        phoneNumber,
        contactInfo: chatContext && chatContext.contactInfo
      });
      const existingIndex = matched.index;
      const prev = existingIndex !== -1 ? leads[existingIndex] : null;

      const lastMsgText = messages.length > 0 ? messages[messages.length - 1].text : (chatContext && chatContext.lastSidebarMessage ? chatContext.lastSidebarMessage : '');
      const sentimentAnalysis = analyzeSentiment(lastMsgText);

      const stage = (crmStatus && crmStatus !== 'New') ? crmStatus : (prev?.stage || 'New Lead');

      const truncatedLastMsg = maskSensitiveData(lastMsgText).slice(0, 350);
      const contactPhoneFallback = (chatContext && typeof chatContext.contactInfo === 'string' && normalizePhoneDigits(chatContext.contactInfo, { requirePhoneShape: true })) ? chatContext.contactInfo.trim() : '';
      const resolvedPhone = phoneNumber || contactPhoneFallback || (prev ? prev.phoneNumber : '') || '';
      const resolvedContact = resolvedPhone || (chatContext && chatContext.contactInfo) || (prev ? prev.contactInfo : '') || '';
      const rawData = {
        chatName: prev && prev.chatName ? prev.chatName : chatName,
        customerName: (prev && prev.customerName && !normalizePhoneDigits(prev.customerName, { requirePhoneShape: true })) ? prev.customerName : chatName,
        contactInfo: resolvedContact,
        phoneNumber: resolvedPhone,
        normalizedPhone: normalizePhoneDigits(resolvedPhone) || normalizePhoneDigits(resolvedContact, { requirePhoneShape: true }) || (prev ? (prev.normalizedPhone || '') : ''),
        extractedInfo: String(extractedInfo || (prev ? prev.extractedInfo : 'N/A')).slice(0, 500),
        lastMessage: truncatedLastMsg,
        lastChatTime: (chatContext && chatContext.lastChatTime) || (prev ? prev.lastChatTime : '') || '',
        aboutBio: String((chatContext && chatContext.aboutBio) || (prev ? prev.aboutBio : '') || '').slice(0, 200),
        messageCount: totalMessagesScanned || (prev ? prev.messageCount : 0),
        repliesCount: repliesCount,
        status: crmStatus,
        stage: stage,
        sentiment: sentimentAnalysis.sentiment,
        intent: sentimentAnalysis.intent || 'General',
        urgency: sentimentAnalysis.urgency,
        dealValue: prev ? (prev.dealValue || 0) : 0,
        currency: prev ? (prev.currency || 'INR') : 'INR',
        tags: prev ? (prev.tags || []) : [],
        manualNotes: prev ? (prev.manualNotes || '') : '',
        industry: industryMode || 'travel',
        source: (options && options.source) || (prev ? prev.source : 'auto_reply') || 'auto_reply',
        date: istDate,
        isoDate: new Date().toISOString().slice(0, 10)
      };

      const data = prev ? { ...mergeLeadRecord(prev, rawData), status: crmStatus, stage, date: istDate, lastMessage: truncatedLastMsg, lastChatTime: rawData.lastChatTime, extractedInfo: rawData.extractedInfo } : rawData;

      let isDuplicateState = false;
      if (existingIndex !== -1) {
          if (
            prev.extractedInfo === data.extractedInfo &&
            prev.status === data.status &&
            prev.lastMessage === data.lastMessage &&
            prev.stage === data.stage &&
            prev.contactInfo === data.contactInfo &&
            prev.phoneNumber === data.phoneNumber &&
            prev.lastChatTime === data.lastChatTime
          ) {
              isDuplicateState = true;
          }
          leads[existingIndex] = data;
      } else {
          leads.push(data);
      }
      if (!isDuplicateState) {
          await setStorage({ leads });
      }

      let sheetResult = null;
      const gsheetConfigured = !!(gsheetWebhookUrl && /^https?:\/\//i.test(gsheetWebhookUrl));

      // Push to webhooks/Google Sheets if valid URL and state changed (or forceSync requested)
      if (!isDuplicateState || (options && options.forceSync)) {
        const webhookPayload = { ...data, antiDuplicate: (options && options.antiDuplicate) || 'upsert' };
        const webhookPromises = [];
        const crmWebhookAllowed = (webhookActive !== false);
        if (crmWebhookAllowed && crmWebhookUrl && /^https?:\/\//i.test(crmWebhookUrl)) {
          webhookPromises.push(
            fetch(crmWebhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(webhookPayload) }).catch(err => {
              console.warn('[UTP] CRM webhook failed:', err);
            })
          );
        }
        if (gsheetConfigured) {
          webhookPromises.push(
            postWebhook(gsheetWebhookUrl, webhookPayload).then(r => { sheetResult = r; }).catch(err => {
              sheetResult = { ok: false, status: 0, error: err.message };
              console.warn('[UTP] GSheet webhook failed:', err);
            })
          );
        }
        if (webhookPromises.length > 0) {
          await Promise.allSettled(webhookPromises);
        }
      }

      if (options && options.returnSyncResult) {
        return { lead: data, gsheetConfigured, sheetResult, isDuplicateState };
      }
  } catch (e) {
      console.error('[UTP] Autonomous Lead Capture Failed:', e);
      if (options && options.returnSyncResult) {
        return { lead: null, gsheetConfigured: false, sheetResult: { ok: false, error: e.message } };
      }
  }
}

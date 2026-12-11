// tests/import_crawler.test.js
import assert from 'node:assert/strict';

const mockStorage = {};

function installMockStorage() {
  if (!globalThis.chrome) globalThis.chrome = {};
  if (!globalThis.chrome.storage) globalThis.chrome.storage = {};
  if (!globalThis.chrome.runtime) {
    globalThis.chrome.runtime = {
      onInstalled: { addListener: () => {} },
      onMessage: { addListener: () => {} }
    };
  }
  if (!globalThis.chrome.alarms) {
    globalThis.chrome.alarms = {
      onAlarm: { addListener: () => {} },
      create: () => {}
    };
  }

  globalThis.chrome.storage.local = {
    get: (keys, cb) => {
      let result = {};
      if (typeof keys === 'string') {
        result[keys] = mockStorage[keys];
      } else if (Array.isArray(keys)) {
        keys.forEach(k => {
          if (mockStorage[k] !== undefined) result[k] = mockStorage[k];
        });
      } else if (typeof keys === 'object' && keys !== null) {
        result = { ...keys };
        Object.keys(keys).forEach(k => {
          if (mockStorage[k] !== undefined) result[k] = mockStorage[k];
        });
      } else if (!keys) {
        result = { ...mockStorage };
      }
      if (typeof cb === 'function') cb(result);
      return Promise.resolve(result);
    },
    set: (items, cb) => {
      Object.assign(mockStorage, items);
      if (typeof cb === 'function') cb();
      return Promise.resolve();
    }
  };
}

// Install only if missing at import time so other test suites' mocks aren't clobbered before they run
if (!globalThis.chrome?.storage?.local) {
  installMockStorage();
}

const { MESSAGE_HANDLERS, postWebhook, extractLocalLeadFields, isAppsScriptUrl } = await import('../background.js');
const productsRepo = await import('../repositories/productsRepository.js');
const templatesRepo = await import('../repositories/templatesRepository.js');

export async function runImportCrawlerTests() {
  console.log('🧪 Running Import-Only Crawler, Google Sheets & Repository Sync Tests...');

  const prevLocal = globalThis.chrome?.storage?.local;
  installMockStorage();
  for (const k in mockStorage) delete mockStorage[k];
  try {

  // Test 1: Apps Script URL detection & preflight-safe Content-Type
  {
    assert.equal(isAppsScriptUrl('https://script.google.com/macros/s/abc123/exec'), true);
    assert.equal(isAppsScriptUrl('https://hooks.zapier.com/hooks/catch/123'), false);

    const capturedRequests = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      capturedRequests.push({ url, opts });
      if (url.includes('login-fail')) {
        return { ok: true, status: 200, url: 'https://accounts.google.com/ServiceLogin', text: async () => '<html>Sign in</html>' };
      }
      return { ok: true, status: 200, url, text: async () => '{"status":"success"}' };
    };

    try {
      const gRes = await postWebhook('https://script.google.com/macros/s/test/exec', { customerName: 'Anil' });
      assert.equal(gRes.ok, true);
      assert.equal(capturedRequests[0].opts.headers['Content-Type'], 'text/plain;charset=utf-8', 'Apps Script must use text/plain to bypass CORS preflight');

      const zRes = await postWebhook('https://hooks.zapier.com/hooks/catch/1/2', { customerName: 'Anil' });
      assert.equal(zRes.ok, true);
      assert.equal(capturedRequests[1].opts.headers['Content-Type'], 'application/json', 'Standard webhooks must keep application/json');

      const loginErr = await postWebhook('https://script.google.com/macros/s/login-fail/exec', {});
      assert.equal(loginErr.ok, false, 'HTML login redirect must be detected as an error');
      assert.ok(loginErr.error.includes('Anyone'), 'Error message must explain permission fix');

      console.log('  ✓ Google Apps Script CORS preflight bypass & auth-redirect detection verified');
    } finally {
      globalThis.fetch = origFetch;
    }
  }

  // Test 2: extractLocalLeadFields works deterministically without any LLM
  {
    const fields = extractLocalLeadFields({
      chatName: 'Meera Joshi',
      messages: [
        { isFromMe: false, text: 'Customer: Hi, looking for Kashmir package Budget ₹25,000 call +91 98201 11223' }
      ]
    });

    assert.equal(fields.phoneNumber, '+91 98201 11223', 'Should extract phone from message text when saved under contact name');
    assert.equal(fields.destination, 'Kashmir', 'Should extract destination keyword');
    assert.ok(fields.budget.includes('25,000'), 'Should extract INR budget');
    assert.equal(fields.crmStatus, 'Unreplied');
    console.log('  ✓ Deterministic local field extraction (Phone, Destination, Budget, Status) verified');
  }

  // Test 3: importCrawledLead handler (Read-Only, Zero-LLM, does NOT touch dailyStats.count, pushes to Google Sheet)
  {
    for (const k in mockStorage) delete mockStorage[k];
    mockStorage.gsheetWebhookUrl = 'https://script.google.com/macros/s/crawl-sheet/exec';
    mockStorage.dailyStats = { date: new Date().toISOString().slice(0, 10), count: 7 };
    mockStorage.leads = [];

    const sheetPayloads = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      sheetPayloads.push({ url, body: JSON.parse(opts.body) });
      return { ok: true, status: 200, url, text: async () => '{"status":"success"}' };
    };

    try {
      let res = null;
      await new Promise(resolve => {
        MESSAGE_HANDLERS.importCrawledLead({
          chatContext: {
            chatName: '+91 98765 43210',
            phoneNumber: '+91 98765 43210',
            lastChatTime: 'Yesterday',
            unreadCount: 2,
            messageCount: 5,
            messages: [
              { isFromMe: false, time: '10:30 AM', text: 'Customer: Need quote for Europe 10 days for 4 adults' }
            ]
          },
          useAiExtract: false,
          forceSync: true
        }, {}, r => { res = r; resolve(); });
      });

      assert.ok(res && res.status === 'success', 'importCrawledLead must succeed without LLM');
      assert.equal(res.sheetSynced, true, 'Must report Google Sheet sync success');
      assert.equal(mockStorage.dailyStats.count, 7, 'Import-Only crawl must NEVER increment daily reply count');
      assert.equal(mockStorage.leads.length, 1);
      assert.equal(mockStorage.leads[0].phoneNumber, '+91 98765 43210');
      assert.equal(mockStorage.leads[0].lastChatTime, 'Yesterday');
      assert.equal(mockStorage.leads[0].source, 'import_crawl');
      assert.equal(sheetPayloads.length, 1);
      assert.equal(sheetPayloads[0].body.phoneNumber, '+91 98765 43210');
      assert.equal(mockStorage.importCrawlerStats.scannedCount, 1);
      assert.equal(mockStorage.importCrawlerStats.syncedCount, 1);

      // Test 4: Bulk push syncAllLeadsToGoogleSheet
      let bulkRes = null;
      await new Promise(resolve => {
        MESSAGE_HANDLERS.syncAllLeadsToGoogleSheet({}, {}, r => { bulkRes = r; resolve(); });
      });
      assert.equal(bulkRes.status, 'success');
      assert.equal(bulkRes.synced, 1);
      assert.equal(bulkRes.failed, 0);

      console.log('  ✓ Import-Only Lead Crawler & Bulk Google Sheet Sync verified');
    } finally {
      globalThis.fetch = origFetch;
    }
  }

  // Test 5: Product & Template Seeding + Title/Name Update Synchronization
  {
    await productsRepo.clearAll();
    const seededProds = await productsRepo.seedIfEmpty();
    assert.ok(seededProds.length >= 5);
    assert.ok(seededProds[0].title, 'Seeded products must include title for Dashboard rendering');
    assert.ok(seededProds[0].stockStatus, 'Seeded products must include stockStatus');

    const updatedProd = await productsRepo.update(seededProds[0].id, { title: 'Updated Kashmir VIP' });
    assert.equal(updatedProd.name, 'Updated Kashmir VIP', 'Updating title must synchronize name');
    assert.equal(updatedProd.title, 'Updated Kashmir VIP');

    await templatesRepo.clearAll();
    const seededTmpls = await templatesRepo.seedIfEmpty();
    assert.ok(seededTmpls.length >= 5);
    assert.ok(seededTmpls[0].title && seededTmpls[0].content, 'Seeded templates must include title and content');

    const updatedTmpl = await templatesRepo.update(seededTmpls[0].id, { content: 'Hi {{name}}, updated!' });
    assert.equal(updatedTmpl.text, 'Hi {{name}}, updated!', 'Updating content must synchronize text');
    assert.deepEqual(updatedTmpl.variables, ['name']);

    console.log('  ✓ Product & Template repository seeding and field sync verified');
  }

  // Test 6: Webhook Active Toggle, vLLM TestConnection, Summarizer, Translator & Export XSS Sanitization
  {
    const { saveAutonomousLead } = await import('../background.js');
    const { exportToHTML } = await import('../formatters/leadsExporter.js');

    // 6A: webhookActive === false must suppress CRM webhook dispatch
    for (const k in mockStorage) delete mockStorage[k];
    mockStorage.crmWebhookUrl = 'https://hooks.zapier.com/hooks/catch/disabled/test';
    mockStorage.webhookActive = false;
    mockStorage.leads = [];

    let webhookFired = false;
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      webhookFired = true;
      return { ok: true, status: 200, url, text: async () => '{"status":"success"}' };
    };

    try {
      await saveAutonomousLead({ chatName: 'Webhook Disabled Lead', messages: [{ isFromMe: false, text: 'Hi' }] }, 'travel', 'N/A', 'Warm');
      assert.equal(webhookFired, false, 'Disabled webhookActive toggle must prevent CRM webhook POST');

      // 6B: dispatchWebhook must support both { url, payload } and { webhookUrl, lead }
      webhookFired = false;
      let dispatchRes = null;
      await new Promise(resolve => {
        MESSAGE_HANDLERS.dispatchWebhook({ url: 'https://hooks.zapier.com/hooks/catch/1/2', payload: { ok: true } }, {}, r => { dispatchRes = r; resolve(); });
      });
      assert.equal(webhookFired, true);
      assert.equal(dispatchRes.status, 'success');

      // 6C: vLLM testConnection should NOT reject with Missing API key
      globalThis.fetch = async (url) => {
        if (url.endsWith('/models')) {
          return { ok: true, status: 200, json: async () => ({ data: [{ id: 'qwen3:8b' }] }) };
        }
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'Namaste! Yes, available.' } }] }) };
      };
      let vllmTestRes = null;
      await new Promise(resolve => {
        MESSAGE_HANDLERS.testConnection({ providerInfo: { provider: 'vllm', baseUrl: 'http://127.0.0.1:8000', model: 'qwen3:8b', apiKey: '' } }, {}, r => { vllmTestRes = r; resolve(); });
      });
      assert.equal(vllmTestRes.status, 'success', 'vLLM testConnection must allow empty API key');

      // 6D: summarizeChat & translateDraft contracts
      let sumRes = null;
      await new Promise(resolve => {
        MESSAGE_HANDLERS.summarizeChat({
          chatContext: { chatName: 'Priya', messages: [{ isFromMe: false, text: 'Need Bali tour 5N' }] },
          providerInfo: { provider: 'vllm', baseUrl: 'http://127.0.0.1:8000', model: 'qwen3:8b' }
        }, {}, r => { sumRes = r; resolve(); });
      });
      assert.equal(sumRes.status, 'success');
      assert.ok(sumRes.summary.includes('Namaste'), 'summarizeChat must return summary field');

      let transRes = null;
      await new Promise(resolve => {
        MESSAGE_HANDLERS.translateDraft({
          text: 'Hello Priya',
          targetLanguage: 'Hindi',
          providerInfo: { provider: 'vllm', baseUrl: 'http://127.0.0.1:8000', model: 'qwen3:8b' }
        }, {}, r => { transRes = r; resolve(); });
      });
      assert.equal(transRes.status, 'success');
      assert.ok(transRes.translation, 'translateDraft must return translation field');
    } finally {
      globalThis.fetch = origFetch;
    }

    // 6E: exportToHTML XSS escaping verification
    const unsafeHtml = exportToHTML([
      { customerName: '<img src=x onerror=alert(1)>', stage: 'Qualified', dealValue: 5000, extractedInfo: '<script>evil()</script>', manualNotes: '<b>note</b>', date: '2026-11-28' }
    ]);
    assert.ok(!unsafeHtml.includes('<script>evil()</script>'), 'exportToHTML must escape raw <script> tags');
    assert.ok(!unsafeHtml.includes('<img src=x'), 'exportToHTML must escape raw HTML attributes');
    assert.ok(unsafeHtml.includes('&lt;script&gt;evil()&lt;/script&gt;'), 'exportToHTML must HTML-encode injected tags');

    console.log('  ✓ Webhook active guard, vLLM testConnection, Summarizer, Translator & HTML XSS escaping verified');
  }

  // Test 7: Anti-Duplication (Canonical phone matching, crawler skip, Sheet duplicate response, and CRM dedupe)
  {
    const {
      normalizePhoneDigits,
      phonesMatch,
      findDuplicateLeadIndex,
      deduplicateLeadsList
    } = await import('../phoneUtils.js');
    const { saveAutonomousLead } = await import('../background.js');

    // 7A: Canonical phone normalization & international non-collision
    assert.equal(normalizePhoneDigits('+91 98765 43210'), '919876543210');
    assert.equal(normalizePhoneDigits('09876543210'), '9876543210');
    assert.equal(phonesMatch('+91 98765 43210', '09876543210'), true, 'National trunk 0 vs +91 must match');
    assert.equal(phonesMatch('98765-43210', '919876543210'), true, '10-digit local vs country code E.164 must match');
    assert.equal(phonesMatch('+1 9876543210', '+44 9876543210'), false, 'Distinct international country codes must NOT collide');

    // 7B: importCrawledLead anti-duplication prevents pushing same number twice (even with saved name vs unsaved number)
    for (const k in mockStorage) delete mockStorage[k];
    mockStorage.gsheetWebhookUrl = 'https://script.google.com/macros/s/crawl-sheet/exec';
    mockStorage.leads = [];
    mockStorage.antiDuplicateNumbers = true;

    const sheetPayloads = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      sheetPayloads.push(JSON.parse(opts.body));
      return { ok: true, status: 200, url, text: async () => '{"status":"success","inserted":1,"skipped":0}' };
    };

    try {
      let firstRes = null;
      await new Promise(resolve => {
        MESSAGE_HANDLERS.importCrawledLead({
          chatContext: {
            chatName: '+91 98765 43210',
            phoneNumber: '+91 98765 43210',
            messages: [{ isFromMe: false, text: 'Customer: Interested in Goa package' }]
          }
        }, {}, r => { firstRes = r; resolve(); });
      });
      assert.equal(firstRes.status, 'success');
      assert.equal(firstRes.sheetSynced, true);
      assert.equal(mockStorage.leads.length, 1);
      assert.equal(sheetPayloads.length, 1);

      // Same phone number scanned again under saved contact name and '0'-prefixed local format
      let dupRes = null;
      await new Promise(resolve => {
        MESSAGE_HANDLERS.importCrawledLead({
          chatContext: {
            chatName: 'Rahul Sharma',
            phoneNumber: '09876543210',
            messages: [{ isFromMe: false, text: 'Customer: Interested in Goa package' }]
          }
        }, {}, r => { dupRes = r; resolve(); });
      });
      assert.equal(dupRes.status, 'success');
      assert.equal(dupRes.duplicateSkipped, true, 'Duplicate phone number must be skipped');
      assert.equal(dupRes.sheetSynced, false, 'Duplicate phone number must NOT be sent to Google Sheet twice');
      assert.equal(mockStorage.leads.length, 1, 'CRM must still contain only 1 lead');
      assert.equal(sheetPayloads.length, 1, 'Webhook must only fire once for the unique phone number');
      assert.equal(mockStorage.importCrawlerStats.duplicateCount, 1);

      // 7C: Server-side Sheet skipped response detection (e.g. fresh local storage but number already on Sheet)
      mockStorage.leads = [];
      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        url: 'https://script.google.com/macros/s/crawl-sheet/exec',
        text: async () => '{"status":"success","inserted":0,"updated":0,"skipped":1}'
      });
      let sheetSkippedRes = null;
      await new Promise(resolve => {
        MESSAGE_HANDLERS.importCrawledLead({
          chatContext: {
            chatName: '+91 98111 22334',
            phoneNumber: '+91 98111 22334',
            messages: [{ isFromMe: false, text: 'Customer: Hello' }]
          }
        }, {}, r => { sheetSkippedRes = r; resolve(); });
      });
      assert.equal(sheetSkippedRes.duplicateSkipped, true, 'Sheet skipped JSON must mark duplicateSkipped=true');
      assert.equal(sheetSkippedRes.sheetSynced, false);

      // 7D: saveAutonomousLead merges into existing number instead of creating a duplicate row
      mockStorage.leads = [];
      globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => '{"status":"success"}' });
      await saveAutonomousLead({ chatName: '+91 99887 76655', phoneNumber: '+91 99887 76655', messages: [{ isFromMe: false, text: 'Hi' }] }, 'travel', 'N/A', 'New');
      await saveAutonomousLead({ chatName: 'Priya Mehta', phoneNumber: '09988776655', messages: [{ isFromMe: false, text: 'Need Dubai quote' }] }, 'travel', 'Destination: Dubai', 'Qualified');
      assert.equal(mockStorage.leads.length, 1, 'saveAutonomousLead must never create a duplicate row for the same subscriber number');
      assert.equal(mockStorage.leads[0].customerName, 'Priya Mehta', 'Prefer non-numeric saved contact name on merge');

      // 7E: deduplicateLeadsList & syncAllLeadsToGoogleSheet clean up existing dirty duplicates
      const pushedBulk = [];
      globalThis.fetch = async (url, opts) => {
        pushedBulk.push(JSON.parse(opts.body));
        return { ok: true, status: 200, url, text: async () => '{"status":"success","inserted":1,"skipped":0}' };
      };
      mockStorage.leads = [
        { chatName: '+91 91111 22222', phoneNumber: '+91 91111 22222', extractedInfo: 'N/A', dealValue: 0 },
        { chatName: 'Amit Kumar', phoneNumber: '09111122222', extractedInfo: 'Destination: Ladakh', dealValue: 45000, tags: ['VIP'] },
        { chatName: '+91 93333 44444', phoneNumber: '+91 93333 44444', extractedInfo: 'Destination: Kerala', dealValue: 20000 }
      ];
      const dedupCheck = deduplicateLeadsList(mockStorage.leads);
      assert.equal(dedupCheck.removedCount, 1);
      assert.equal(dedupCheck.leads.length, 2);

      let bulkRes = null;
      await new Promise(resolve => {
        MESSAGE_HANDLERS.syncAllLeadsToGoogleSheet({}, {}, r => { bulkRes = r; resolve(); });
      });
      assert.equal(bulkRes.status, 'success');
      assert.equal(bulkRes.total, 2, 'Bulk push must deduplicate before pushing');
      assert.equal(bulkRes.dedupedLocal, 1);
      assert.equal(pushedBulk.length, 2);
      assert.equal(pushedBulk[0].antiDuplicate, 'skip');
    } finally {
      globalThis.fetch = origFetch;
    }

    console.log('  ✓ Anti-Duplication (Phone normalization, Crawler skip, Sheet dedupe & CRM merge) verified');
  }

  } finally {
    if (prevLocal) {
      globalThis.chrome.storage.local = prevLocal;
    }
  }

  console.log('✅ All Import-Only Crawler & Google Sheets tests passed!\n');
}

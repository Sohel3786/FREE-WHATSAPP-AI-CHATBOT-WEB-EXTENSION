// tests/background_integration.test.js
import assert from 'node:assert/strict';

// In-memory mock storage for chrome.storage.local
const mockStorage = {};

globalThis.chrome = {
  storage: {
    local: {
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
        if (cb) cb(result);
        return Promise.resolve(result);
      },
      set: (items, cb) => {
        Object.assign(mockStorage, items);
        if (cb) cb();
        return Promise.resolve();
      }
    }
  },
  runtime: {
    onInstalled: { addListener: () => {} },
    onMessage: { addListener: () => {} }
  },
  alarms: {
    onAlarm: { addListener: () => {} },
    create: () => {}
  },
  tabs: {
    create: async () => ({ id: 1 }),
    remove: async () => {}
  },
  scripting: {
    executeScript: async () => {}
  },
  sidePanel: {
    open: async () => {}
  }
};

// Import background handlers and lead sync
const { MESSAGE_HANDLERS, saveAutonomousLead } = await import('../background.js');

export async function runBackgroundIntegrationTests() {
  console.log('🧪 Running Background Integration & CRM Tests...');

  // Reset storage
  for (const k in mockStorage) delete mockStorage[k];

  // --- Test 1: Customer Opt-Out via generateReply ---
  {
    mockStorage.blocklist = 'existing_blocked_user\n';
    mockStorage.leads = [];

    const chatContext = {
      chatName: 'Ramesh Patel',
      contactInfo: '+91 98765 43210',
      messages: [
        { isFromMe: false, text: 'Namaste, what tours do you have?' },
        { isFromMe: true, text: 'Namaste Ramesh ji! We offer Pure Veg & Jain tours.' },
        { isFromMe: false, text: 'Not interested, please stop messaging me' }
      ]
    };

    let responseResult = null;
    await new Promise((resolve) => {
      MESSAGE_HANDLERS.generateReply(
        { chatContext, industryMode: 'travel' },
        {},
        (res) => {
          responseResult = res;
          resolve();
        }
      );
    });

    assert.ok(responseResult, 'generateReply must respond');
    assert.equal(responseResult.status, 'success');
    assert.equal(responseResult.isOptOut, true, 'Must flag as opt-out');
    assert.ok(responseResult.data.includes('recorded your preference'), 'Must give polite opt-out message');

    // Verify contact was added to blocklist
    assert.ok(mockStorage.blocklist.toLowerCase().includes('ramesh patel'), 'Contact must be appended to blocklist');

    // Verify lead was recorded as Opted Out
    const rameshLead = mockStorage.leads.find(l => l.chatName === 'Ramesh Patel');
    assert.ok(rameshLead, 'Lead must be recorded in storage');
    assert.equal(rameshLead.status, 'Opted Out');
    assert.equal(rameshLead.extractedInfo, 'Customer requested opt-out');

    console.log('  ✓ Customer opt-out correctly sets status to Opted Out and adds contact to blocklist');
  }

  // --- Test 2: Contact Blocklisting Rejection ---
  {
    // Ramesh Patel is now in the blocklist
    const chatContext = {
      chatName: 'Ramesh Patel',
      messages: [
        { isFromMe: false, text: 'Hello again, tell me about Kashmir' }
      ]
    };

    let responseResult = null;
    await new Promise((resolve) => {
      MESSAGE_HANDLERS.generateReply(
        { chatContext, industryMode: 'travel' },
        {},
        (res) => {
          responseResult = res;
          resolve();
        }
      );
    });

    assert.ok(responseResult, 'generateReply must respond');
    assert.equal(responseResult.status, 'error');
    assert.ok(responseResult.error.includes('is in blocklist'), 'Must block reply generation for blocklisted contact');

    console.log('  ✓ Contact blocklisting strictly blocks auto-reply generation');
  }

  // --- Test 3: Autonomous Lead Capture & Webhook Sync Deduplication ---
  {
    mockStorage.leads = [];
    mockStorage.crmWebhookUrl = 'https://crm.example.com/api/leads';
    mockStorage.gsheetWebhookUrl = 'https://script.google.com/macros/s/xyz/exec';

    const webhookCalls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      webhookCalls.push({ url, body: JSON.parse(options.body) });
      return { ok: true, status: 200, json: async () => ({}) };
    };

    try {
      const chatContext = {
        chatName: 'Kavita Shah',
        contactInfo: '+91 91234 56789',
        messages: [
          { isFromMe: false, text: 'Need Kashmir 06N package for 2 adults in November' }
        ]
      };

      // 3A: First capture -> Dispatches webhooks
      await saveAutonomousLead(chatContext, 'travel', 'Destination: Kashmir, PAX: 2, Food: Jain', 'Qualified');

      assert.equal(mockStorage.leads.length, 1, 'Lead should be stored in CRM');
      assert.equal(mockStorage.leads[0].chatName, 'Kavita Shah');
      assert.equal(mockStorage.leads[0].status, 'Qualified');
      assert.equal(webhookCalls.length, 2, 'Should push to CRM and GSheet webhooks on new lead');

      // 3B: Duplicate capture with identical state -> Deduplicated, NO webhooks sent
      webhookCalls.length = 0; // reset counter
      await saveAutonomousLead(chatContext, 'travel', 'Destination: Kashmir, PAX: 2, Food: Jain', 'Qualified');

      assert.equal(mockStorage.leads.length, 1, 'Should not create duplicate lead entries in storage');
      assert.equal(webhookCalls.length, 0, 'Duplicate state must not trigger redundant webhook requests');

      // 3C: State updated -> Dispatches webhooks with updated data
      await saveAutonomousLead(chatContext, 'travel', 'Destination: Kashmir, PAX: 2, Food: Jain, Dates: 11 Nov', 'Booking Pending');

      assert.equal(mockStorage.leads.length, 1);
      assert.equal(mockStorage.leads[0].status, 'Booking Pending');
      assert.equal(webhookCalls.length, 2, 'State transition must trigger webhook sync');
      assert.equal(webhookCalls[0].body.status, 'Booking Pending');

      // 3D: Invalid/non-http webhook URL safety
      mockStorage.crmWebhookUrl = 'javascript:alert(1)';
      mockStorage.gsheetWebhookUrl = '';
      webhookCalls.length = 0;
      await saveAutonomousLead(chatContext, 'travel', 'New note', 'Warm');
      assert.equal(webhookCalls.length, 0, 'Malformed or non-http webhook URLs must be rejected');

      console.log('  ✓ Lead capture, state deduplication, and webhook sync verified');
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  console.log('✅ All background integration tests passed!\n');
}

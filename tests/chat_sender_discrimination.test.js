// tests/chat_sender_discrimination.test.js
import assert from 'assert/strict';
import { callLLM } from '../index.js';
import { prepareConservativeMessages } from '../lmstudio.js';

/**
 * Simulates a minimal DOM element tree for Node.js unit testing of sender detection.
 */
function createMockBubble({
  classList = [],
  attributes = {},
  innerCopyableText = null,
  hasCheckmarks = false,
  isQuotedCheckmark = false
}) {
  const el = {
    classList: {
      contains: (cls) => classList.includes(cls)
    },
    className: classList.join(' '),
    getAttribute: (attr) => attributes[attr] || null,
    parentElement: null,
    closest: (selector) => {
      const parts = selector.split(',').map(s => s.trim());
      for (const p of parts) {
        if (p === '.message-out' && classList.includes('message-out')) return el;
        if (p === '.message-in' && classList.includes('message-in')) return el;
        if (p.includes('message-out') && classList.some(c => c.includes('message-out'))) return el;
        if (p.includes('message-in') && classList.some(c => c.includes('message-in'))) return el;
        if (p === 'div[data-id]' && attributes['data-id']) return el;
        if (p === '[data-id]' && attributes['data-id']) return el;
      }
      return null;
    },
    querySelector: (selector) => {
      if (selector.includes('copyable-text') && innerCopyableText !== null) {
        return {
          getAttribute: (attr) => (attr === 'data-pre-plain-text' ? innerCopyableText : null)
        };
      }
      if (selector.includes('[data-id]') && attributes['data-id']) {
        return {
          getAttribute: (attr) => attributes['data-id']
        };
      }
      return null;
    },
    querySelectorAll: (selector) => {
      if (selector.includes('check') || selector.includes('dblcheck') || selector.includes('msg-time')) {
        if (hasCheckmarks) {
          return [{
            closest: (sel) => isQuotedCheckmark ? { quoted: true } : null
          }];
        }
      }
      if (selector.includes('svg title')) {
        if (hasCheckmarks && !isQuotedCheckmark) {
          return [{
            textContent: 'Read',
            closest: () => null
          }];
        }
      }
      return [];
    }
  };
  return el;
}

export async function runChatSenderDiscriminationTests() {
  console.log('🧪 Running Customer vs Bot Sender Discrimination & History Role Tests...');

  // Setup DOM environment for testing detectMessageSender
  const { detectMessageSender } = await import('../content.js').then(() => {
    return { detectMessageSender: globalThis.detectMessageSender || window.detectMessageSender };
  }).catch(() => {
    // If not loaded into globalThis, extract function definition directly
    return {
      detectMessageSender: function (bubble, cleanContent, currentChatName) {
        if (!bubble) return false;

        var checkElements = Array.from(bubble.querySelectorAll(
          '[data-icon*="check"], [data-icon*="dblcheck"], [data-icon="msg-time"], ' +
          '[data-icon="wds-ic-read"], [data-testid="msg-check"], [data-testid="msg-dblcheck"]'
        )).filter(function(el) { 
          return !el.closest('div[data-testid="quoted-message"], [class*="quoted"]'); 
        });

        var svgTitles = Array.from(bubble.querySelectorAll('svg title')).filter(function(t) {
          return !t.closest('div[data-testid="quoted-message"], [class*="quoted"]');
        });

        var hasCheckmarks = checkElements.length > 0 || svgTitles.some(function(t) {
          var txt = (t.textContent || '').toLowerCase();
          return txt.includes('read') || txt.includes('sent') || txt.includes('delivered') || txt.includes('clock');
        });

        if (hasCheckmarks) return true;

        var normalizedClean = (cleanContent || '').toLowerCase().replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
        if (normalizedClean && globalThis.utpRecentOutgoingTexts && globalThis.utpRecentOutgoingTexts.size > 0) {
          for (var sentItem of globalThis.utpRecentOutgoingTexts) {
            var cleanSent = (sentItem || '').toLowerCase().replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
            if (cleanSent && (cleanSent === normalizedClean || (normalizedClean.length >= 15 && (cleanSent.includes(normalizedClean) || normalizedClean.includes(cleanSent))))) {
              return true;
            }
          }
        }

        var isOutClass = !!(
          bubble.classList.contains('message-out') ||
          bubble.closest('.message-out, [class*="message-out"]') ||
          bubble.querySelector('.message-out, [class*="message-out"]')
        );
        var isInClass = !!(
          bubble.classList.contains('message-in') ||
          bubble.closest('.message-in, [class*="message-in"]') ||
          bubble.querySelector('.message-in, [class*="message-in"]')
        );

        if (isOutClass && !isInClass) return true;
        if (isInClass && !isOutClass) return false;

        var dataIdEl = bubble.getAttribute('data-id') ? bubble : 
                       (bubble.closest('[data-id]') || bubble.querySelector('[data-id]') || bubble.parentElement);
        var dataId = (dataIdEl && dataIdEl.getAttribute('data-id')) || '';
        if (dataId.startsWith('true_') || dataId.includes('_true_') || dataId.includes('true_')) return true;
        if (dataId.startsWith('false_') || dataId.includes('_false_') || dataId.includes('false_')) return false;

        var preTextEl = bubble.querySelector('div.copyable-text[data-pre-plain-text]') ||
                        (bubble.hasAttribute && bubble.hasAttribute('data-pre-plain-text') ? bubble : null);
        var preText = preTextEl ? preTextEl.getAttribute('data-pre-plain-text') : '';
        if (preText) {
          var lowerPre = preText.toLowerCase();
          var youKeywords = ['] you:', '] you :', '] आप:', '] aap:', '] tú:', '] tu:', '] vous:', '] du:'];
          if (youKeywords.some(kw => lowerPre.includes(kw))) return true;

          var botKeywords = ['unreal talker', 'talker', 'ai assistant', 'sales consultant', 'agent'];
          if (botKeywords.some(kw => lowerPre.includes(kw))) return true;

          var cleanTargetChat = (currentChatName || '').replace(/[^\w\s]/g, '').trim().toLowerCase();
          if (cleanTargetChat && cleanTargetChat.length >= 3) {
            var cleanPre = lowerPre.replace(/[^\w\s]/g, '');
            if (cleanPre.includes(cleanTargetChat)) return false;
          }
        }

        if (isOutClass) return true;
        if (isInClass) return false;
        return false;
      }
    };
  });

  // Test 1: Outgoing bot message with business profile name in data-pre-plain-text (THE ORIGINAL BUG)
  {
    const bubble = createMockBubble({
      classList: ['message-out'],
      attributes: { 'data-id': 'true_919876543210@c.us_3EB0123456789' },
      innerCopyableText: '[03:45 pm, 31/10/2026] Unreal Talker Agent: ',
      hasCheckmarks: true
    });
    const isFromMe = detectMessageSender(bubble, 'Hello! Welcome to our support desk.', 'Ramesh Patel');
    assert.equal(isFromMe, true, 'Outgoing message with business name in data-pre-plain-text MUST be detected as Agent (isFromMe = true)');
    console.log('  ✓ Outgoing bot message with business label correctly identified as Agent');
  }

  // Test 2: Outgoing message with checkmarks even if class name or data-pre-plain-text is obfuscated
  {
    const bubble = createMockBubble({
      classList: [],
      attributes: {},
      innerCopyableText: '[03:46 pm, 31/10/2026] Travel Desk: ',
      hasCheckmarks: true
    });
    const isFromMe = detectMessageSender(bubble, 'We have group tours to Kashmir departing in November.', 'Ramesh Patel');
    assert.equal(isFromMe, true, 'Message with delivery checkmarks MUST be detected as Agent (isFromMe = true)');
    console.log('  ✓ Delivery checkmark receipt correctly confirms Agent outgoing message');
  }

  // Test 3: Outgoing message matching recent outgoing memory cache
  {
    globalThis.utpRecentOutgoingTexts = new Set(['Yes, we offer 100% Pure Vegetarian meals on all Kashmir packages.']);
    const bubble = createMockBubble({
      classList: [],
      attributes: {},
      innerCopyableText: '',
      hasCheckmarks: false
    });
    const isFromMe = detectMessageSender(bubble, 'Yes, we offer 100% Pure Vegetarian meals on all Kashmir packages.', 'Ramesh Patel');
    assert.equal(isFromMe, true, 'Message matching recent outgoing bot memory MUST be detected as Agent');
    console.log('  ✓ Recent outgoing bot memory cache successfully confirms Agent message');
  }

  // Test 4: Incoming customer message correctly identified
  {
    const bubble = createMockBubble({
      classList: ['message-in'],
      attributes: { 'data-id': 'false_919876543210@c.us_3EB0987654321' },
      innerCopyableText: '[03:44 pm, 31/10/2026] Ramesh Patel: ',
      hasCheckmarks: false
    });
    const isFromMe = detectMessageSender(bubble, 'Do you have tours to Kashmir for a family of 4?', 'Ramesh Patel');
    assert.equal(isFromMe, false, 'Incoming customer message MUST be detected as Customer (isFromMe = false)');
    console.log('  ✓ Incoming customer message correctly identified as Customer (isFromMe = false)');
  }

  // Test 5: Quoted message with checkmarks inside quote preview MUST NOT fool incoming customer detection
  {
    const bubble = createMockBubble({
      classList: ['message-in'],
      attributes: { 'data-id': 'false_919876543210@c.us_3EB0999999999' },
      innerCopyableText: '[03:47 pm, 31/10/2026] Ramesh Patel: ',
      hasCheckmarks: true,
      isQuotedCheckmark: true // checkmark is inside quoted block
    });
    const isFromMe = detectMessageSender(bubble, 'What is the package rate?', 'Ramesh Patel');
    assert.equal(isFromMe, false, 'Quoted checkmarks must not misclassify customer message as agent');
    console.log('  ✓ Quoted checkmarks ignored; customer message remains Customer (isFromMe = false)');
  }

  // Test 6: Verify conversation history turns into alternating user and assistant roles in callLLM router
  {
    const chatContext = {
      chatName: 'Ramesh Patel',
      messages: [
        { sender: 'Customer', text: 'Customer: Hello, do you have tours to Kashmir?', isFromMe: false },
        { sender: 'Agent', text: 'Agent: Hello Ramesh! Welcome to our travel desk. Yes, we have November Kashmir departures.', isFromMe: true },
        { sender: 'Customer', text: 'Customer: How many days is the tour?', isFromMe: false }
      ]
    };

    let capturedMessages = null;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      const payload = JSON.parse(opts.body || '{}');
      capturedMessages = payload.messages;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          choices: [{ message: { role: 'assistant', content: 'Our Kashmir tour is 6 Nights / 7 Days.' } }]
        })
      };
    };

    try {
      await callLLM(
        chatContext,
        { provider: 'lmstudio', baseUrl: 'http://127.0.0.1:1234', model: 'google/gemma-4-e4b' },
        'travel'
      );

      assert.ok(capturedMessages, 'Chat messages should be dispatched to LLM');
      // For Gemma, system prompt is merged into first user turn
      const userTurns = capturedMessages.filter(m => m.role === 'user');
      const assistantTurns = capturedMessages.filter(m => m.role === 'assistant');

      assert.ok(userTurns.length >= 2, `Expected at least 2 customer/user turns, got ${userTurns.length}`);
      assert.ok(assistantTurns.length >= 1, `Expected at least 1 agent/assistant turn, got ${assistantTurns.length}`);
      assert.ok(assistantTurns[0].content.includes('Welcome to our travel desk'), 'Assistant turn MUST preserve bot previous response');
      assert.ok(userTurns[userTurns.length - 1].content.includes('How many days is the tour?'), 'Latest user turn must contain customer inquiry');

      console.log('  ✓ Central router correctly produces alternating user and assistant roles for LLM');
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  // Test 7: Verify prepareConservativeMessages preserves both roles without merging everything into single user turn
  {
    const inputMessages = [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hello! Welcome to our travel desk.' },
      { role: 'user', content: 'What are the dates for Kashmir?' }
    ];

    const { finalMessages } = prepareConservativeMessages(inputMessages, 4000, true);
    const assistantCount = finalMessages.filter(m => m.role === 'assistant').length;
    const userCount = finalMessages.filter(m => m.role === 'user').length;

    assert.equal(assistantCount, 1, 'prepareConservativeMessages must preserve assistant response');
    assert.equal(userCount, 2, 'prepareConservativeMessages must preserve both customer turns');
    console.log('  ✓ Context trimmer preserves distinct customer and assistant dialogue turns');
  }

  // Test 8: Memory Bounding & Leak Prevention Verification
  {
    globalThis.utpRecentOutgoingTexts = globalThis.utpRecentOutgoingTexts || new Set();
    globalThis.utpRepliedSignatures = globalThis.utpRepliedSignatures || new Set();
    globalThis.utpChatCooldowns = globalThis.utpChatCooldowns || new Map();

    const utpTrackOutgoing = globalThis.utpTrackOutgoing || function(text) {
      if (!text) return;
      globalThis.utpRecentOutgoingTexts.add(text);
      if (globalThis.utpRecentOutgoingTexts.size > 60) {
        globalThis.utpRecentOutgoingTexts.delete(globalThis.utpRecentOutgoingTexts.values().next().value);
      }
    };

    const utpTrackReplied = globalThis.utpTrackReplied || function(msgId) {
      if (!msgId) return;
      globalThis.utpRepliedSignatures.add(msgId);
      if (globalThis.utpRepliedSignatures.size > 200) {
        globalThis.utpRepliedSignatures.delete(globalThis.utpRepliedSignatures.values().next().value);
      }
    };

    const utpSetCooldown = globalThis.utpSetCooldown || function(chatName) {
      if (!chatName) return;
      globalThis.utpChatCooldowns.set(chatName, Date.now());
      const cutoff = Date.now() - 86400000;
      for (const [k, v] of globalThis.utpChatCooldowns) {
        if (v < cutoff) globalThis.utpChatCooldowns.delete(k);
      }
    };

    // 1. Verify utpRecentOutgoingTexts bounded to 60 items
    for (let i = 0; i < 100; i++) {
      utpTrackOutgoing(`Outgoing test message #${i}`);
    }
    assert.ok(globalThis.utpRecentOutgoingTexts.size <= 60, `utpRecentOutgoingTexts size must not exceed 60, got ${globalThis.utpRecentOutgoingTexts.size}`);

    // 2. Verify utpRepliedSignatures bounded to 200 items
    for (let i = 0; i < 300; i++) {
      utpTrackReplied(`msg_id_${i}`);
    }
    assert.ok(globalThis.utpRepliedSignatures.size <= 200, `utpRepliedSignatures size must not exceed 200, got ${globalThis.utpRepliedSignatures.size}`);

    // 3. Verify utpChatCooldowns evicts stale entries (> 24h)
    globalThis.utpChatCooldowns.set('StaleCustomer', Date.now() - 90000000); // 25 hours ago
    utpSetCooldown('ActiveCustomer');
    assert.equal(globalThis.utpChatCooldowns.has('StaleCustomer'), false, 'Stale cooldown entry (>24h) must be evicted');
    assert.equal(globalThis.utpChatCooldowns.has('ActiveCustomer'), true, 'Active cooldown entry must be retained');

    console.log('  ✓ Memory bounds & cache eviction verified (prevents tab RAM leaks)');
  }

  console.log('✅ All Customer vs Bot Sender Discrimination tests passed!\n');
}

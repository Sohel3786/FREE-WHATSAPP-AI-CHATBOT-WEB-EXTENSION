// tests/lmstudio_regression.test.js
import assert from 'node:assert/strict';
import {
  normalizeLmStudioUrl,
  detectCorruptedControlTokens,
  sanitizeControlTokens,
  prepareConservativeMessages,
  validateLmStudioModel,
  generateWithLMStudio
} from '../lmstudio.js';

// Setup chrome mock for node testing environment
if (typeof globalThis.chrome === 'undefined') {
  globalThis.chrome = {
    storage: {
      local: {
        get: async (keys) => ({
          llmTimeout: 180,
          maxCharacterBudget: 8000,
          maxOutputTokens: 512,
          lmStudioUseStreaming: false
        }),
        set: async () => {}
      }
    }
  };
}

export async function runLmStudioTests() {
  console.log('🧪 Running LM Studio & Gemma 4 Regression Tests...');

  // Test 1: URL Normalization
  {
    assert.equal(normalizeLmStudioUrl('http://127.0.0.1:1234', 'chat'), 'http://127.0.0.1:1234/v1/chat/completions');
    assert.equal(normalizeLmStudioUrl('http://localhost:1234/', 'chat'), 'http://127.0.0.1:1234/v1/chat/completions');
    assert.equal(normalizeLmStudioUrl('http://127.0.0.1:1234/v1', 'chat'), 'http://127.0.0.1:1234/v1/chat/completions');
    assert.equal(normalizeLmStudioUrl('http://127.0.0.1:1234/v1/chat/completions', 'chat'), 'http://127.0.0.1:1234/v1/chat/completions');
    assert.equal(normalizeLmStudioUrl('http://127.0.0.1:1234', 'models'), 'http://127.0.0.1:1234/v1/models');
    assert.equal(normalizeLmStudioUrl('http://127.0.0.1:1234/v1', 'models'), 'http://127.0.0.1:1234/v1/models');
    console.log('  ✓ URL normalization passed for all input variations');
  }

  // Test 2: Detection of Corrupted Control Tokens (<unused49>)
  {
    const corrupted1 = 'Hello! <unused49><unused49><unused49> repeated tokens';
    const corrupted2 = '<start_of_turn><start_of_turn> corrupted output';
    const corrupted3 = '<eos><eos><eos> Gemma eos loop';
    const corrupted4 = '<bos><bos><bos> bos storm';
    const corrupted5 = '<|im_start|><|im_start|> Mistral loop';
    const corrupted6 = '<|eot_id|><|eot_id|> Llama eot loop';
    const corrupted7 = 'Some text <unk><unk><unk> more text';          // generic repeat
    const highDensity = '<tok><tok2><tok3><tok4><tok5><tok6><tok7><tok8><tok9><tok10><tok11> dense';
    const normalText  = 'Hello! Welcome to Acme Travel. Which destination are you planning to visit?';
    const angleInUrl  = 'Visit <b>Kashmir</b> for ₹45,000 per person.';  // HTML must NOT be flagged

    assert.ok(detectCorruptedControlTokens(corrupted1), 'Should detect repeated <unused49>');
    assert.ok(detectCorruptedControlTokens(corrupted2), 'Should detect repeated <start_of_turn>');
    assert.ok(detectCorruptedControlTokens(corrupted3), 'Should detect repeated <eos>');
    assert.ok(detectCorruptedControlTokens(corrupted4), 'Should detect repeated <bos>');
    assert.ok(detectCorruptedControlTokens(corrupted5), 'Should detect repeated <|im_start|>');
    assert.ok(detectCorruptedControlTokens(corrupted6), 'Should detect repeated <|eot_id|>');
    assert.ok(detectCorruptedControlTokens(corrupted7), 'Should detect repeated <unk>');
    assert.ok(detectCorruptedControlTokens(highDensity), 'Should detect high-density token leak');
    assert.equal(detectCorruptedControlTokens(normalText), null, 'Should not flag normal text');
    // Ensure returned label is never empty string (so log always shows meaningful info)
    const label = detectCorruptedControlTokens(corrupted1);
    assert.ok(typeof label === 'string' && label.length > 0, 'Returned label must be non-empty string');

    const sanitized = sanitizeControlTokens('Namaste! <start_of_turn>We offer Pure Veg tours.<end_of_turn>');
    assert.equal(sanitized, 'Namaste! We offer Pure Veg tours.');

    const sanitized2 = sanitizeControlTokens('<bos><eos><pad><unk>Clean text here.');
    assert.equal(sanitized2, 'Clean text here.');

    const sanitized3 = sanitizeControlTokens('Hello<|eot_id|><|end_header_id|>World');
    assert.equal(sanitized3, 'HelloWorld');

    console.log('  ✓ Corrupted token detection & sanitization passed');
  }

  // Test 3: Conservative Context Trimming
  {
    const longHistory = [];
    for (let i = 1; i <= 40; i++) {
      longHistory.push({
        role: i % 2 === 1 ? 'user' : 'assistant',
        content: `This is historical turn #${i} discussing tour requirements in detail.`
      });
    }
    const messages = [
      { role: 'system', content: 'You are an AI assistant from Acme Travel. Guidelines: Helpful and concise.' },
      ...longHistory,
      { role: 'user', content: 'FINAL_LATEST_QUESTION: What is the price of Kashmir tour for 4 people?' }
    ];

    const { finalMessages } = prepareConservativeMessages(messages, 2500);

    // Verify system message is preserved
    assert.equal(finalMessages[0].role, 'system');
    assert.ok(finalMessages[0].content.includes('Acme Travel'));

    // Verify latest customer message is preserved in full
    const lastMsg = finalMessages[finalMessages.length - 1];
    assert.equal(lastMsg.role, 'user');
    assert.ok(lastMsg.content.includes('FINAL_LATEST_QUESTION'));

    // Verify total size fits in conservative budget
    const totalChars = finalMessages.reduce((sum, m) => sum + m.content.length, 0);
    assert.ok(totalChars <= 2700, `Context size (${totalChars}) should fit budget limit`);
    console.log('  ✓ Conservative context trimming strictly preserved system guidelines & latest user question');

    // Test 3b: Gemma-Specific Conservative Context Formatting (No system role)
    const { finalMessages: gemmaMessages } = prepareConservativeMessages(messages, 2500, true);
    assert.ok(!gemmaMessages.some(m => m.role === 'system'), 'Gemma messages must NEVER contain role: system');
    assert.equal(gemmaMessages[0].role, 'user', 'First turn for Gemma must be user');
    assert.ok(gemmaMessages[0].content.includes('Acme Travel'), 'System guidelines must be merged into user turn');
    console.log('  ✓ Gemma-specific format eliminates system role and merges instructions into user turn');
  }

  // Test 4: Mock Non-Streaming Successful Generation
  {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Hello! Welcome to Acme Travel 😊 Kashmir is a wonderful choice for November.'
              }
            }
          ]
        })
      };
    };

    try {
      const messages = [
        { role: 'system', content: 'You are an AI assistant for Acme Travel.' },
        { role: 'user', content: 'Tell me about Kashmir.' }
      ];
      const reply = await generateWithLMStudio(messages, 'http://127.0.0.1:1234', 'google/gemma-4-e4b', { stream: false });
      assert.ok(reply.includes('Acme Travel'));
      console.log('  ✓ Non-streaming generation verified');
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  // Test 5: Mock Streaming SSE & Channel Error Fallback
  {
    const originalFetch = globalThis.fetch;
    let streamAttemptCount = 0;

    globalThis.fetch = async (url, options) => {
      const body = JSON.parse(options.body || '{}');
      if (body.stream === true) {
        streamAttemptCount++;
        // Simulate LM Studio Channel Error / Stream disconnect
        throw new Error('Channel Error: client disconnected prematurely');
      }

      // Fallback non-streaming path succeeds
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Fall-back non-streaming response from LM Studio after stream channel failure.'
              }
            }
          ]
        })
      };
    };

    try {
      const messages = [{ role: 'user', content: 'Test streaming channel failure fallback' }];
      const reply = await generateWithLMStudio(messages, 'http://127.0.0.1:1234', 'google/gemma-4-e4b', { stream: true });
      assert.equal(streamAttemptCount, 1, 'Stream path should have been attempted once');
      assert.ok(reply.includes('Fall-back non-streaming response'), 'Should execute bounded non-streaming fallback');
      console.log('  ✓ Channel Error stream failure automatically recovered via non-streaming fallback');
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  // Test 6: Rejection of Corrupted Control Tokens (<unused49>)
  {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              role: 'assistant',
              content: '<unused49><unused49><unused49><unused49> corrupted loop'
            }
          }
        ]
      })
    });

    try {
      const messages = [{ role: 'user', content: 'Test corrupted token detection' }];
      await assert.rejects(
        async () => {
          await generateWithLMStudio(messages, 'http://127.0.0.1:1234', 'google/gemma-4-e4b', { stream: false });
        },
        /Corrupted generation detected/
      );
      console.log('  ✓ Corrupted token output successfully intercepted and prevented from reaching chat');
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  // Test 7: Empty Output Rejection
  {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              role: 'assistant',
              content: '   '
            }
          }
        ]
      })
    });

    try {
      const messages = [{ role: 'user', content: 'Test blank response' }];
      await assert.rejects(
        async () => {
          await generateWithLMStudio(messages, 'http://127.0.0.1:1234', 'google/gemma-4-e4b', { stream: false });
        },
        /LM Studio returned a blank response/
      );
      console.log('  ✓ Blank response successfully rejected with clear diagnostic');
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  // Test 8: Model Validation & Diagnostics
  {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        data: [{ id: 'google/gemma-4-e4b' }, { id: 'meta-llama-3.1-8b' }]
      })
    });

    try {
      const validRes = await validateLmStudioModel('http://127.0.0.1:1234', 'google/gemma-4-e4b');
      assert.equal(validRes.valid, true);

      const invalidRes = await validateLmStudioModel('http://127.0.0.1:1234', 'non-existent-model');
      assert.equal(invalidRes.valid, false);
      assert.ok(invalidRes.message.includes('not found among loaded models'));
      console.log('  ✓ Model-ID validation and diagnostics verified');
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  // Test 9: Explicit SSE Stream Error payload triggers non-streaming recovery
  {
    const originalFetch = globalThis.fetch;
    let streamAttempted = false;
    let fallbackAttempted = false;

    globalThis.fetch = async (url, options) => {
      const body = JSON.parse(options.body || '{}');
      if (body.stream === true) {
        streamAttempted = true;
        const encoder = new TextEncoder();
        const sseData = 'data: {"error": {"message": "GPU worker crashed", "type": "server_error"}}\n\n';
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(sseData));
            controller.close();
          }
        });
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/event-stream' }),
          body: stream
        };
      }

      fallbackAttempted = true;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Recovered via non-streaming after explicit SSE stream error.'
              }
            }
          ]
        })
      };
    };

    try {
      const messages = [{ role: 'user', content: 'Test explicit SSE error recovery' }];
      const reply = await generateWithLMStudio(messages, 'http://127.0.0.1:1234', 'google/gemma-4-e4b', { stream: true });
      assert.ok(streamAttempted, 'Streaming was attempted first');
      assert.ok(fallbackAttempted, 'Non-streaming fallback was executed');
      assert.ok(reply.includes('Recovered via non-streaming after explicit SSE stream error'));
      console.log('  ✓ Explicit SSE stream error correctly triggered bounded non-streaming recovery');
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  // Test 10: Incomplete / empty SSE generation triggers non-streaming recovery
  {
    const originalFetch = globalThis.fetch;
    let streamAttempted = false;
    let fallbackAttempted = false;

    globalThis.fetch = async (url, options) => {
      const body = JSON.parse(options.body || '{}');
      if (body.stream === true) {
        streamAttempted = true;
        const encoder = new TextEncoder();
        const sseData = 'data: [DONE]\n\n';
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(sseData));
            controller.close();
          }
        });
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/event-stream' }),
          body: stream
        };
      }

      fallbackAttempted = true;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Recovered via non-streaming after empty stream generation.'
              }
            }
          ]
        })
      };
    };

    try {
      const messages = [{ role: 'user', content: 'Test empty stream recovery' }];
      const reply = await generateWithLMStudio(messages, 'http://127.0.0.1:1234', 'google/gemma-4-e4b', { stream: true });
      assert.ok(streamAttempted, 'Streaming was attempted first');
      assert.ok(fallbackAttempted, 'Non-streaming fallback was executed');
      assert.ok(reply.includes('Recovered via non-streaming after empty stream generation'));
      console.log('  ✓ Empty SSE stream generation correctly triggered bounded non-streaming recovery');
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  // Test 11: SSE chunk finish_reason: error triggers non-streaming recovery
  {
    const originalFetch = globalThis.fetch;
    let streamAttempted = false;
    let fallbackAttempted = false;

    globalThis.fetch = async (url, options) => {
      const body = JSON.parse(options.body || '{}');
      if (body.stream === true) {
        streamAttempted = true;
        const encoder = new TextEncoder();
        const sseData = 'data: {"choices": [{"delta": {"content": "Starting..."}, "finish_reason": "error"}]}\n\n';
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(sseData));
            controller.close();
          }
        });
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/event-stream' }),
          body: stream
        };
      }

      fallbackAttempted = true;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Recovered via non-streaming after stream finish_reason error.'
              }
            }
          ]
        })
      };
    };

    try {
      const messages = [{ role: 'user', content: 'Test stream finish_reason error recovery' }];
      const reply = await generateWithLMStudio(messages, 'http://127.0.0.1:1234', 'google/gemma-4-e4b', { stream: true });
      assert.ok(streamAttempted, 'Streaming was attempted first');
      assert.ok(fallbackAttempted, 'Non-streaming fallback was executed');
      assert.ok(reply.includes('Recovered via non-streaming after stream finish_reason error'));
      console.log('  ✓ SSE finish_reason error correctly triggered bounded non-streaming recovery');
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  // Test 11: Gemma 4 Stop Sequences and Token Headroom Payload Verification
  {
      const originalFetch = globalThis.fetch;
      let capturedPayload = null;

      globalThis.fetch = async (url, options) => {
        if (options && options.body) {
          capturedPayload = JSON.parse(options.body);
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: 'Hello! Welcome to Acme Travel.'
                }
              }
            ]
          })
        };
      };

      try {
        const messages = [{ role: 'user', content: 'Details on Kashmir package' }];
        await generateWithLMStudio(messages, 'http://127.0.0.1:1234', 'google/gemma-4-e4b', { stream: false });
        assert.ok(capturedPayload, 'Payload should be captured');
        assert.ok(Array.isArray(capturedPayload.stop), 'Stop tokens array should be present');
        assert.ok(capturedPayload.stop.includes('<unused49>'), 'Stop tokens must include <unused49>');
        assert.ok(capturedPayload.stop.includes('<unused'), 'Stop tokens must include <unused');
        assert.ok(capturedPayload.stop.includes('<start_of_turn>'), 'Gemma stop tokens must include <start_of_turn> to prevent chat-template loops');
        assert.ok(capturedPayload.stop.includes('<end_of_turn>'), 'Stop tokens must include <end_of_turn>');
        assert.ok(capturedPayload.max_tokens >= 768, 'Thinking model headroom must be at least 768');
        console.log('  ✓ Gemma 4 stop sequences and thinking headroom verified in payload');
      } finally {
        globalThis.fetch = originalFetch;
      }
    }

  console.log('✅ All LM Studio & Gemma 4 regression tests passed!\n');
}

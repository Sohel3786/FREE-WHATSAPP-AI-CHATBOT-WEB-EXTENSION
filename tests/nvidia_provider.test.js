// tests/nvidia_provider.test.js
import assert from 'node:assert/strict';
import { generateWithNvidia } from '../nvidia.js';
import { callLLM } from '../index.js';

export async function runNvidiaProviderTests() {
  console.log('🧪 Running NVIDIA NIM & Multi-Provider API Key Regression Tests...');

  const originalFetch = globalThis.fetch;

  try {
    // --- Test 1: Missing API Key validation ---
    {
      await assert.rejects(
        async () => {
          await generateWithNvidia([{ role: 'user', content: 'Hi' }], '', 'meta/llama-3.3-70b-instruct');
        },
        /NVIDIA API key is missing/,
        'Should reject empty API key'
      );

      await assert.rejects(
        async () => {
          await generateWithNvidia([{ role: 'user', content: 'Hi' }], '   ', 'meta/llama-3.3-70b-instruct');
        },
        /NVIDIA API key is missing/,
        'Should reject whitespace-only API key'
      );
      console.log('  ✓ Missing or blank NVIDIA API key correctly intercepted');
    }

    // --- Test 2: Clean API Key and Endpoint Normalization ---
    {
      let capturedUrl = null;
      let capturedHeaders = null;
      let capturedPayload = null;

      globalThis.fetch = async (url, options) => {
        capturedUrl = url;
        capturedHeaders = options.headers;
        capturedPayload = JSON.parse(options.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 'chatcmpl-test-123',
            choices: [
              {
                message: { role: 'assistant', content: 'Hello! Welcome to Acme Travel Services.' },
                finish_reason: 'stop'
              }
            ]
          })
        };
      };

      // Pass key with whitespace and quotes, and custom baseUrl with trailing slash and /chat/completions
      const reply = await generateWithNvidia(
        [{ role: 'user', content: 'Hello' }],
        '  "nvapi-secret-key-12345"  ',
        'meta/llama-3.3-70b-instruct',
        'https://integrate.api.nvidia.com/v1/chat/completions/'
      );

      assert.equal(reply, 'Hello! Welcome to Acme Travel Services.');
      assert.equal(capturedUrl, 'https://integrate.api.nvidia.com/v1/chat/completions');
      assert.equal(capturedHeaders['Authorization'], 'Bearer nvapi-secret-key-12345');
      assert.equal(capturedPayload.model, 'meta/llama-3.3-70b-instruct');
      console.log('  ✓ API key sanitization and endpoint normalization passed');
    }

    // --- Test 3: Thinking/Reasoning Tag Stripping (<think> and <reasoning>) ---
    {
      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '<think>User wants travel itinerary. I will suggest Kashmir.</think>Namaste! We offer complete Pure Veg Kashmir tour packages.'
              },
              finish_reason: 'stop'
            }
          ]
        })
      });

      const reply = await generateWithNvidia(
        [{ role: 'user', content: 'I need a Kashmir tour' }],
        'nvapi-test-key',
        'deepseek-ai/deepseek-r1'
      );

      assert.equal(reply, 'Namaste! We offer complete Pure Veg Kashmir tour packages.');
      assert.ok(!reply.includes('<think>'), 'Response must not contain <think> tags');
      console.log('  ✓ DeepSeek R1 / Reasoning <think> tags cleanly stripped');
    }

    // --- Test 4: Token Exhaustion during Thinking Handling ---
    {
      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '<think>User wants itinerary. Step 1: analyze PAX. Step 2:'
              },
              finish_reason: 'length'
            }
          ]
        })
      });

      await assert.rejects(
        async () => {
          await generateWithNvidia(
            [{ role: 'user', content: 'Tell me about Kashmir' }],
            'nvapi-test-key',
            'deepseek-ai/deepseek-r1'
          );
        },
        /Token limit reached before the model finished thinking/,
        'Should catch thinking truncation due to length'
      );
      console.log('  ✓ Reasoning token exhaustion correctly diagnosed');
    }

    // --- Test 5: Specific HTTP Error Diagnostics (401, 404, 429) ---
    {
      // 5A: 401 Unauthorized
      globalThis.fetch = async () => ({
        ok: false,
        status: 401,
        json: async () => ({ error: { message: 'Invalid API Key', code: 401 } })
      });

      await assert.rejects(
        async () => {
          await generateWithNvidia([{ role: 'user', content: 'Hi' }], 'nvapi-bad', 'meta/llama-3.3-70b-instruct');
        },
        /Invalid or unauthorized API key/,
        'Should report clear auth guidance'
      );

      // 5B: 404 Model Not Found
      globalThis.fetch = async () => ({
        ok: false,
        status: 404,
        json: async () => ({ error: { message: 'Model nonexistent not found', code: 404 } })
      });

      await assert.rejects(
        async () => {
          await generateWithNvidia([{ role: 'user', content: 'Hi' }], 'nvapi-good', 'nonexistent-model');
        },
        /was not found on NVIDIA NIM/,
        'Should report clear model guidance'
      );

      // 5C: 429 Rate Limit
      globalThis.fetch = async () => ({
        ok: false,
        status: 429,
        headers: { get: (k) => k.toLowerCase() === 'retry-after' ? '0' : null },
        json: async () => ({ error: { message: 'Rate limit exceeded: credit balance exhausted', code: 429 } })
      });

      await assert.rejects(
        async () => {
          await generateWithNvidia([{ role: 'user', content: 'Hi' }], 'nvapi-good', 'meta/llama-3.3-70b-instruct');
        },
        /Rate limit or credit quota exceeded/,
        'Should report clear rate limit guidance'
      );

      console.log('  ✓ NVIDIA 401, 404, and 429 error diagnostics verified');
    }

    // --- Test 6: Router Integration via callLLM ---
    {
      let routedToNvidia = false;
      globalThis.fetch = async (url) => {
        if (url.includes('nvidia')) routedToNvidia = true;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { role: 'assistant', content: 'AI Assistant here! Happy to help.' } }]
          })
        };
      };

      const result = await callLLM(
        { messages: [{ sender: 'Customer', text: 'Hello' }] },
        { provider: 'nvidia', apiKey: 'nvapi-test', model: 'meta/llama-3.3-70b-instruct' },
        'travel'
      );

      assert.ok(routedToNvidia, 'callLLM must route nvidia provider to NVIDIA NIM endpoint');
      assert.equal(result, 'AI Assistant here! Happy to help.');
      console.log('  ✓ callLLM central router smoothly dispatches to NVIDIA NIM');
    }

  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log('✅ All NVIDIA NIM provider tests passed!\n');
}

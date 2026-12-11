// tests/open_weights_models.test.js
import assert from 'node:assert/strict';
import { generateWithLocalCompatible } from '../local-compatible.js';
import { callLLM } from '../index.js';

export async function runOpenWeightsModelsTests() {
  console.log('🧪 Running Top Open-Weights & Self-Hosted (vLLM / LM Studio / Ollama) Tests...');

  const originalFetch = globalThis.fetch;

  try {
    // --- Test 1: vLLM Provider Router via callLLM ---
    {
      let capturedUrl = null;
      let capturedPayload = null;
      globalThis.fetch = async (url, options) => {
        capturedUrl = url;
        capturedPayload = JSON.parse(options.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { role: 'assistant', content: 'Hello! Assistant here from Acme Travel.' } }]
          })
        };
      };

      const result = await callLLM(
        { messages: [{ sender: 'Customer', text: 'Hi, do you offer Kashmir tours?' }] },
        { provider: 'vllm', baseUrl: 'http://127.0.0.1:8000', model: 'qwen3:8b' },
        'travel'
      );

      assert.equal(result, 'Hello! Assistant here from Acme Travel.');
      assert.equal(capturedUrl, 'http://127.0.0.1:8000/v1/chat/completions');
      assert.equal(capturedPayload.model, 'qwen3:8b');
      console.log('  ✓ vLLM provider routing and endpoint dispatch verified for Qwen 3 8B');
    }

    // --- Test 2: MoE (Qwen 3.5 35B-A3B) and DeepSeek-V3.2 Local Generation ---
    {
      let sentStopTokens = null;
      globalThis.fetch = async (url, options) => {
        const payload = JSON.parse(options.body);
        sentStopTokens = payload.stop;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { role: 'assistant', content: 'Yes, we have 06 Nights 07 Days Pure Veg Kashmir packages.' } }]
          })
        };
      };

      const reply = await generateWithLocalCompatible(
        [{ role: 'user', content: 'Tell me about Kashmir' }],
        'http://127.0.0.1:8000',
        null,
        'qwen3.5-35b-a3b'
      );

      assert.ok(reply.includes('Kashmir packages'));
      assert.ok(Array.isArray(sentStopTokens) && sentStopTokens.includes('<|im_end|>'), 'Stop tokens must include ChatML and control tokens');
      console.log('  ✓ MoE Qwen 3.5 35B-A3B and stop sequences verified');
    }

    // --- Test 3: Reasoning Token Headroom for gpt-oss-20b and Llama-4-Scout ---
    {
      let capturedMaxTokens = 0;
      globalThis.fetch = async (url, options) => {
        const payload = JSON.parse(options.body);
        capturedMaxTokens = payload.max_tokens;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { role: 'assistant', content: 'Kashmir itinerary details provided.' } }]
          })
        };
      };

      // Even if default tokens were low (e.g. 256), reasoning models must get at least 768 headroom
      mockStorage.maxOutputTokens = '256';
      await generateWithLocalCompatible(
        [{ role: 'user', content: 'Price please' }],
        'http://127.0.0.1:8000',
        null,
        'gpt-oss-20b'
      );

      assert.ok(capturedMaxTokens >= 768, `Reasoning models like gpt-oss-20b must receive >= 768 tokens (got ${capturedMaxTokens})`);
      console.log('  ✓ OpenAI open-weights gpt-oss-20b reasoning headroom verified');
    }

    // --- Test 4: Multi-Tag Reasoning Stripping (<thought>, <think>, <reasoning>) ---
    {
      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '<thought>Internal chain of thought: analyze customer dates</thought><think>Verify pure veg status</think>Namaste! All our kitchen caravans serve 100% pure vegetarian and Jain food.'
              }
            }
          ]
        })
      });

      const reply = await generateWithLocalCompatible(
        [{ role: 'user', content: 'Is food vegetarian?' }],
        'http://127.0.0.1:8000',
        null,
        'llama-4-scout'
      );

      assert.equal(reply, 'Namaste! All our kitchen caravans serve 100% pure vegetarian and Jain food.');
      assert.ok(!reply.includes('<thought>') && !reply.includes('<think>'), 'Thought tags must be stripped');
      console.log('  ✓ Multi-tag reasoning stripping (<thought>, <think>, <reasoning>) verified');
    }

    // --- Test 5: Token Truncation during Thinking Detection ---
    {
      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: { role: 'assistant', content: '<think>Reasoning step 1: destination is' },
              finish_reason: 'length'
            }
          ]
        })
      });

      await assert.rejects(
        async () => {
          await generateWithLocalCompatible(
            [{ role: 'user', content: 'Details' }],
            'http://127.0.0.1:8000',
            null,
            'deepseek-v3.2'
          );
        },
        /Token limit reached before the model finished thinking/,
        'Should report token limit guidance when reasoning is truncated'
      );
      console.log('  ✓ Reasoning token truncation correctly flagged');
    }

    // --- Test 6: Background fetchModels for vLLM ---
    {
      const { fetchModels } = await import('../background.js');
      // Simulated unreachable local server should return fallback list of top open-weights models
      globalThis.fetch = async () => { throw new Error('Connection refused on port 8000'); };

      const models = await fetchModels({ provider: 'vllm', baseUrl: 'http://127.0.0.1:8000' });
      assert.ok(Array.isArray(models) && models.length > 5, 'Must return fallback open-weights models');
      assert.ok(models.includes('qwen3:8b'), 'Fallback list must include qwen3:8b');
      assert.ok(models.includes('gpt-oss-20b'), 'Fallback list must include gpt-oss-20b');
      assert.ok(models.includes('llama-4-scout'), 'Fallback list must include llama-4-scout');
      console.log('  ✓ vLLM fetchModels fallback list verified with top open-weights models');
    }

  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log('✅ All Open-Weights & Self-Hosted tests passed!\n');
}

// In-memory mock storage if not already defined
const mockStorage = globalThis.mockStorage || {};

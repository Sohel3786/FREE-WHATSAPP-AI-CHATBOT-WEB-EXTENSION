// providers/lmstudio.js
import { fetchWithBackoff } from './fetchWithBackoff.js';

/**
 * Normalizes LM Studio URLs regardless of how the user formats the input.
 * Supports base URLs like:
 * - "http://127.0.0.1:1234"
 * - "http://localhost:1234/"
 * - "http://127.0.0.1:1234/v1"
 * - "http://127.0.0.1:1234/v1/chat/completions"
 */
export function normalizeLmStudioUrl(rawBaseUrl, endpoint = 'chat') {
  let base = (rawBaseUrl || 'http://127.0.0.1:1234').trim().replace('localhost', '127.0.0.1');
  base = base.replace(/\/+$/, '');

  if (endpoint === 'models') {
    if (base.endsWith('/v1/chat/completions')) {
      return base.replace(/\/v1\/chat\/completions$/, '/v1/models');
    }
    if (base.endsWith('/v1')) {
      return `${base}/models`;
    }
    return `${base}/v1/models`;
  }

  // chat endpoint
  if (base.endsWith('/v1/chat/completions')) {
    return base;
  }
  if (base.endsWith('/v1')) {
    return `${base}/chat/completions`;
  }
  return `${base}/v1/chat/completions`;
}

/**
 * Detects corrupted control-token loops or leaked tokenizer tokens.
 * Covers Gemma, Mistral, Qwen, Llama, DeepSeek and generic chat-template tokens.
 *
 * Returns a short, display-safe label for the matched pattern (never an empty string),
 * or null when the text is clean.
 */
export function detectCorruptedControlTokens(text) {
  if (!text || typeof text !== 'string') return null;

  // --- Pattern 1: Explicitly known repeated control tokens ---
  // Matches 2+ adjacent occurrences of Gemma / Mistral / Qwen / Llama chat-template tokens.
  const knownTokenPattern = /(?:<unused\d+>|<eos>|<bos>|<pad>|<unk>|<\|tool_response\|?>|<start_of_turn>|<end_of_turn>|<\|im_start\|?>|<\|im_end\|?>|<\|eot_id\|>|<\|start_header_id\|>|<\|end_header_id\|>){2,}/i;
  const knownMatch = text.match(knownTokenPattern);
  if (knownMatch && knownMatch[0]) return knownMatch[0].substring(0, 80); // cap label length

  // --- Pattern 2: 3+ <unused…> tokens anywhere in the text ---
  const unusedMatches = text.match(/<unused\d+>/gi);
  if (unusedMatches && unusedMatches.length >= 3) {
    return unusedMatches[0] || '<unknown-control-token>';
  }

  // --- Pattern 3: Any generic <token-name> repeated 3+ times consecutively ---
  // Catches novel tokenizer tokens (e.g. <bos><bos><bos>) not in the explicit list above.
  const genericRepeat = /(<[a-zA-Z][a-zA-Z0-9_|/-]{1,30}>)\1{2,}/;
  const genericMatch = text.match(genericRepeat);
  if (genericMatch && genericMatch[1]) return genericMatch[1].substring(0, 80);

  // --- Pattern 4: Extremely high density of any angle-bracket token (>= 10 in 500 chars) ---
  const sampleWindow = text.substring(0, 500);
  const tokenCount = (sampleWindow.match(/<[a-zA-Z][a-zA-Z0-9_|/-]{1,30}>/g) || []).length;
  if (tokenCount >= 10) return '<high-density-control-token-leak>';

  return null;
}

/**
 * Strips isolated control tokens (tokenizer artifacts) while preserving normal user text.
 * Covers Gemma, Mistral, Qwen, Llama 3/4, DeepSeek, and generic chat-template tokens.
 */
export function sanitizeControlTokens(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    // Gemma / PaLM tokens
    .replace(/<start_of_turn>/gi, '')
    .replace(/<end_of_turn>/gi, '')
    .replace(/<unused\d+>/gi, '')
    .replace(/<eos>/gi, '')
    .replace(/<bos>/gi, '')
    .replace(/<pad>/gi, '')
    .replace(/<unk>/gi, '')
    // Mistral / Mixtral tokens
    .replace(/<\|im_start\|?>/gi, '')
    .replace(/<\|im_end\|?>/gi, '')
    .replace(/<\|tool_response\|?>/gi, '')
    // Llama 3/4 tokens
    .replace(/<\|eot_id\|>/gi, '')
    .replace(/<\|start_header_id\|>/gi, '')
    .replace(/<\|end_header_id\|>/gi, '')
    .trim();
}

/**
 * Conservative conversation-history trimming:
 * 1. Strictly preserves essential system instructions and assistant identity.
 * 2. Strictly preserves the latest customer message in full.
 * 3. Trims intermediate history from oldest to newest while maintaining alternating user/assistant roles.
 */
export function prepareConservativeMessages(messages, maxCharacterBudget = 8000, isGemma = false) {
  let systemContent = '';
  let history = [];

  for (const msg of messages || []) {
    if (msg.role === 'system') {
      systemContent += (systemContent ? '\n\n' : '') + (msg.content || '');
    } else {
      history.push({
        role: msg.role === 'assistant' ? 'assistant' : 'user',
        content: msg.content || ''
      });
    }
  }

  // System content (core instructions) is essential. Allow up to 65% of budget.
  const maxSysChars = Math.floor(maxCharacterBudget * 0.65);
  let safeSystem = systemContent;
  if (safeSystem.length > maxSysChars) {
    safeSystem = safeSystem.substring(0, maxSysChars).trim() + '\n...[System prompt budget limit reached]';
  }

  const lastUserMsg = [...history].reverse().find(m => m.role === 'user');
  const remainingBudget = Math.max(maxCharacterBudget - safeSystem.length, 1200);

  let safeHistory = [];
  let currentChars = 0;

  for (let i = history.length - 1; i >= 0; i--) {
    const item = history[i];
    const isLatestUser = (item === lastUserMsg);

    if (isLatestUser || (currentChars + item.content.length <= remainingBudget) || safeHistory.length < 2) {
      safeHistory.unshift({ role: item.role, content: item.content });
      currentChars += item.content.length;
    } else {
      break;
    }
  }

  // Merge consecutive turns with the same role into alternating turns
  const mergedHistory = [];
  for (const m of safeHistory) {
    if (mergedHistory.length > 0 && mergedHistory[mergedHistory.length - 1].role === m.role) {
      mergedHistory[mergedHistory.length - 1].content += '\n\n' + m.content;
    } else {
      mergedHistory.push({ role: m.role, content: m.content });
    }
  }

  // Ensure conversation history starts with a user turn (strip leading orphaned assistant turns)
  while (mergedHistory.length > 0 && mergedHistory[0].role === 'assistant') {
    mergedHistory.shift();
  }

  const finalMessages = [];
  if (isGemma) {
    // Gemma models (Gemma 2, Gemma 4) strictly forbid role: "system" in standard Jinja chat templates.
    // Injecting role: 'system' in LM Studio / llama.cpp causes HTTP 400 (predict request failed)
    // or tokenizer corruption (<unused49> repeating loops).
    // Prepending system instructions into the first user turn is the official Google Gemma specification.
    if (mergedHistory.length > 0) {
      mergedHistory[0].content = safeSystem.trim()
        ? `${safeSystem.trim()}\n\n[CUSTOMER QUERY]\n${mergedHistory[0].content}`
        : mergedHistory[0].content;
      if (mergedHistory[mergedHistory.length - 1].role !== 'user') {
        mergedHistory.push({ role: 'user', content: 'Say hello and ask how you can help.' });
      }
      finalMessages.push(...mergedHistory);
    } else {
      finalMessages.push({ role: 'user', content: safeSystem.trim() || 'Say hello and ask how you can help.' });
    }
  } else {
    if (safeSystem.trim()) {
      finalMessages.push({ role: 'system', content: safeSystem.trim() });
    }

    if (mergedHistory.length > 0) {
      if (mergedHistory[mergedHistory.length - 1].role !== 'user') {
        mergedHistory.push({ role: 'user', content: 'Say hello and ask how you can help.' });
      }
      finalMessages.push(...mergedHistory);
    } else {
      finalMessages.push({ role: 'user', content: 'Say hello and ask how you can help.' });
    }
  }

  return { finalMessages, safeSystem, mergedHistory };
}

/**
 * Validates whether the specified model is currently loaded in LM Studio.
 */
export async function validateLmStudioModel(rawBaseUrl, model) {
  if (!model) {
    return { valid: false, models: [], message: 'Model name is required.' };
  }
  const url = normalizeLmStudioUrl(rawBaseUrl, 'models');
  try {
    const res = await fetch(url, { headers: { 'Content-Type': 'application/json' } });
    if (!res.ok) {
      return { valid: false, models: [], message: `[Connection Stage] Unable to reach LM Studio models endpoint (HTTP ${res.status}).` };
    }
    const data = await res.json();
    const models = (data && data.data) ? data.data.map(m => m.id) : [];
    const normalizedTarget = model.toLowerCase().trim();
    const exactMatch = models.find(m => m.toLowerCase().trim() === normalizedTarget);
    const partialMatch = models.find(m => m.toLowerCase().includes(normalizedTarget) || normalizedTarget.includes(m.toLowerCase()));

    if (exactMatch || partialMatch) {
      return { valid: true, models, matchedModel: exactMatch || partialMatch };
    }
    return {
      valid: false,
      models,
      message: `[Model Validation Stage] Model '${model}' was not found among loaded models in LM Studio. Loaded: [${models.join(', ') || 'None'}].`
    };
  } catch (err) {
    return { valid: false, models: [], message: `[Connection Stage] Could not connect to LM Studio at ${url}: ${err.message}` };
  }
}

/**
 * Executes a streaming chat completion request to LM Studio with SSE parsing.
 */
async function executeStreamingLMStudio(url, payload, signal) {
  const streamPayload = { ...payload, stream: true };
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(streamPayload),
    signal
  });

  if (!response.ok) {
    let errText = '';
    try {
      const errJson = await response.json();
      errText = (errJson && errJson.error) ? (typeof errJson.error === 'string' ? errJson.error : errJson.error.message) : '';
    } catch (_) {}
    throw new Error(`[Streaming Stage] HTTP ${response.status}: ${errText || response.statusText}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let accumulatedText = '';
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || ''; // Keep remainder in buffer

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith(':')) continue; // Skip comments/empty lines
        if (line === 'data: [DONE]') break;

        if (line.startsWith('data: ')) {
          const jsonStr = line.slice(6);
          if (jsonStr === '[DONE]') break;
          try {
            const parsed = JSON.parse(jsonStr);
            // Handle explicit stream error payload emitted in SSE data
            if (parsed.error) {
              const streamErrMsg = typeof parsed.error === 'string' ? parsed.error : (parsed.error.message || JSON.stringify(parsed.error));
              throw new Error(`[Streaming Stage] Server emitted stream error: ${streamErrMsg}`);
            }
            if (parsed.choices && parsed.choices.length > 0) {
              const choice = parsed.choices[0];
              if (choice.delta && choice.delta.content) {
                accumulatedText += choice.delta.content;
              }
              if (choice.finish_reason === 'error') {
                throw new Error('[Streaming Stage] Stream chunk reported finish_reason: error');
              }
            }
          } catch (parseErr) {
            if (parseErr.message && parseErr.message.includes('[Streaming Stage]')) {
              throw parseErr;
            }
            // Malformed chunk line - ignore or continue
          }
        }
      }
    }
  } catch (streamErr) {
    // If stream broke midway with channel error or explicit error, bubble up for bounded non-streaming fallback
    throw new Error(`[Streaming Stage] Stream parsing interrupted: ${streamErr.message}`);
  }

  // Reject empty or incomplete generations from stream
  if (!accumulatedText || accumulatedText.trim() === '') {
    throw new Error('[Streaming Stage] Stream completed with empty generation.');
  }

  return accumulatedText;
}

/**
 * Executes a non-streaming chat completion request to LM Studio.
 */
async function executeNonStreamingLMStudio(url, payload, signal) {
  const nonStreamPayload = { ...payload, stream: false };
  const response = await fetchWithBackoff(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(nonStreamPayload),
    signal
  });

  const data = await response.json();
  if (data.error) {
    const errMsg = typeof data.error === 'string' ? data.error : (data.error.message || JSON.stringify(data.error));
    if (errMsg.includes('Context size') || errMsg.includes('exceeded') || errMsg.includes('500') || errMsg.includes('n_ctx')) {
      throw new Error('[Context Stage] LM Studio context limit exceeded (n_ctx). Lower Max Character Budget in Dashboard Settings or increase Context Length (n_ctx) in LM Studio.');
    }
    throw new Error(`[Generation Stage] ${errMsg}`);
  }

  if (data.choices && data.choices.length > 0 && data.choices[0].message) {
    const choice = data.choices[0];
    const content = choice.message.content || '';
    if (!content && choice.finish_reason === 'length') {
      throw new Error('[Generation Stage] LM Studio model exhausted tokens during reasoning before completing output. Increase Max Output Tokens in Dashboard Settings.');
    }
    return content;
  }

  throw new Error('[Parsing Stage] LM Studio returned empty choices or invalid format.');
}

/**
 * Primary entry point to generate replies via LM Studio.
 * Handles timeouts, conservative context trimming, streaming with bounded non-streaming fallback,
 * thought-block extraction, and corrupted token detection.
 */
export async function generateWithLMStudio(messages, rawBaseUrl, model, options = {}) {
  const url = normalizeLmStudioUrl(rawBaseUrl, 'chat');

  const storageData = await chrome.storage.local.get(['llmTimeout', 'maxCharacterBudget', 'maxOutputTokens', 'lmStudioUseStreaming']);
  const timeoutSeconds = parseInt(storageData.llmTimeout, 10) || 180;
  const maxCharacterBudget = parseInt(storageData.maxCharacterBudget, 10) || 8000;
  const rawMaxTokens = parseInt(storageData.maxOutputTokens, 10) || 768;
  const modelName = (model || 'google/gemma-4-e4b').toLowerCase();
  const isGemma = modelName.includes('gemma');
  const isThinkingModel = isGemma || modelName.includes('r1') || modelName.includes('reason');
  
  // Thinking models (like Gemma 4) need token headroom so internal reasoning does not starve customer reply
  const minRequiredTokens = isThinkingModel ? 768 : 512;
  const safeMaxTokens = Math.min(Math.max(rawMaxTokens, minRequiredTokens), 4096);
  const timeoutMs = timeoutSeconds * 1000;
  const useStreaming = options.stream !== undefined ? options.stream : (storageData.lmStudioUseStreaming === true);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort(`[Connection Stage] LM Studio timeout after ${timeoutSeconds}s. Ensure your local model is loaded and GPU/CPU is responsive.`);
  }, timeoutMs);

  const { finalMessages, safeSystem, mergedHistory } = prepareConservativeMessages(messages, maxCharacterBudget, isGemma);

  // Stop sequences to prevent repetitive control-token loops and channel leakage
  // Base stop tokens apply to all models to prevent chat-template token leakage
  const stopTokens = ["<end_of_turn>", "<eos>", "<|im_end|>", "<|eot_id|>"];
  if (isGemma) {
    // Gemma 2 / Gemma 4 specific: prevent start_of_turn loops and all unused token variants.
    // LM Studio honours prefix matches in the stop array, so "<unused" catches <unused0>…<unused99>.
    stopTokens.push("<start_of_turn>", "<unused49>", "<unused", "<bos>", "<unk>", "<pad>");
  }

  const payload = {
    messages: finalMessages,
    model: model || 'google/gemma-4-e4b',
    temperature: 0.3,
    max_tokens: safeMaxTokens,
    stop: stopTokens
  };

  function getMergedSystemPayload() {
    let fallbackMessages = [];
    const sysText = safeSystem.trim();
    const lastUser = mergedHistory.filter(m => m.role === 'user').pop();
    if (lastUser) {
      fallbackMessages = mergedHistory.map(m => m === lastUser ? { role: 'user', content: `${sysText}\n\n[CUSTOMER MESSAGE]\n${m.content}` } : m);
    } else {
      fallbackMessages = [{ role: 'user', content: sysText }, ...mergedHistory];
    }
    return { ...payload, messages: fallbackMessages };
  }

  let rawReply = '';
  try {
    if (useStreaming) {
      try {
        rawReply = await executeStreamingLMStudio(url, payload, controller.signal);
      } catch (streamErr) {
        console.warn(`[UTP LMStudio] Streaming encountered channel/read failure (${streamErr.message}). Executing bounded non-streaming fallback.`);
        const is400 = streamErr.message && streamErr.message.includes('400');
        const fallbackPayload = (is400 && safeSystem) ? getMergedSystemPayload() : payload;
        try {
          rawReply = await executeNonStreamingLMStudio(url, fallbackPayload, controller.signal);
        } catch (retryErr) {
          if (retryErr.message && retryErr.message.includes('400') && safeSystem && fallbackPayload === payload) {
            console.warn('[UTP LMStudio] Non-streaming retry rejected system role with 400. Retrying with merged system prompt.');
            rawReply = await executeNonStreamingLMStudio(url, getMergedSystemPayload(), controller.signal);
          } else {
            throw retryErr;
          }
        }
      }
    } else {
      try {
        rawReply = await executeNonStreamingLMStudio(url, payload, controller.signal);
      } catch (postErr) {
        // Fallback for models (like older Gemma / Mistral) that reject role: "system" with HTTP 400
        if (postErr.message && postErr.message.includes('400') && safeSystem) {
          console.warn('[UTP LMStudio] Server rejected system role with 400. Retrying with system prompt merged into user message.');
          rawReply = await executeNonStreamingLMStudio(url, getMergedSystemPayload(), controller.signal);
        } else {
          throw postErr;
        }
      }
    }

    clearTimeout(timeoutId);

    // 1. Strip completed thought blocks (<think>...</think>, <reasoning>...</reasoning>, or <thought>...</thought>)
    let cleanedText = rawReply.replace(/<(think|reasoning|thought)>[\s\S]*?<\/\1>/gi, '').trim();

    // 2. Strip unclosed thought blocks caused by token starvation
    if (cleanedText.includes('<think>')) {
      const endIdx = cleanedText.indexOf('</think>');
      cleanedText = (endIdx !== -1 ? cleanedText.substring(endIdx + 8) : cleanedText.substring(0, cleanedText.indexOf('<think>'))).trim();
    }
    if (cleanedText.includes('<reasoning>')) {
      const endIdx = cleanedText.indexOf('</reasoning>');
      cleanedText = (endIdx !== -1 ? cleanedText.substring(endIdx + 12) : cleanedText.substring(0, cleanedText.indexOf('<reasoning>'))).trim();
    }
    if (cleanedText.includes('<thought>')) {
      const endIdx = cleanedText.indexOf('</thought>');
      cleanedText = (endIdx !== -1 ? cleanedText.substring(endIdx + 10) : cleanedText.substring(0, cleanedText.indexOf('<thought>'))).trim();
    }

    // 3. Narrow check for corrupted control-token loops (like <unused49><unused49>)
    const corruptedToken = detectCorruptedControlTokens(cleanedText);
    if (corruptedToken) {
      throw new Error(`[Generation Stage] Corrupted generation detected: Model produced repetitive control tokens (${corruptedToken}). Response discarded for customer safety.`);
    }

    // 4. Sanitize isolated tokenizer artifacts
    cleanedText = sanitizeControlTokens(cleanedText);

    if (!cleanedText || cleanedText.trim() === '') {
      throw new Error("[Generation Stage] LM Studio returned a blank response. The model may have exhausted tokens while thinking or failed to generate text.");
    }

    return cleanedText;

  } catch (err) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError' || (err.message && err.message.includes('timeout'))) {
      throw new Error(`[Connection Stage] LM Studio request timed out after ${timeoutSeconds}s. Verify LM Studio server is running on port 1234.`);
    }
    // Network-level failure: LM Studio is offline or unreachable.
    if (err.message && (
      err.message.includes('fetch failed') ||
      err.message.includes('Failed to fetch') ||
      err.message.includes('Network connection') ||
      err.message.includes('ECONNREFUSED') ||
      err.message.includes('net::ERR_CONNECTION_REFUSED')
    )) {
      throw new Error(`[Connection Stage] Cannot reach LM Studio at ${url}. Make sure LM Studio is running and the server is started on port 1234.`);
    }
    if (err.message && (err.message.includes('Context size') || err.message.includes('exceeded'))) {
      throw new Error('[Context Stage] LM Studio context limit exceeded (n_ctx). Lower Max Character Budget in Dashboard Settings.');
    }
    // Re-wrap engine-protocol errors with a clearer hint
    if (err.message && err.message.includes('Engine protocol predict request failed')) {
      throw new Error(`[Generation Stage] LM Studio engine error: ${err.message}. Try reloading the model in LM Studio or reducing Max Output Tokens.`);
    }
    throw err;
  }
}

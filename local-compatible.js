// providers/local-compatible.js
import { fetchWithBackoff } from './fetchWithBackoff.js';
import { normalizeLmStudioUrl, prepareConservativeMessages, detectCorruptedControlTokens, sanitizeControlTokens } from './lmstudio.js';

export async function generateWithLocalCompatible(messages, rawBaseUrl, apiKey, model, options = {}) {
  const url = normalizeLmStudioUrl(rawBaseUrl, 'chat');
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

  const cleanModel = (model || 'default').trim();
  const lowModel = cleanModel.toLowerCase();
  const isGemma = lowModel.includes('gemma');
  const isReasoning = isGemma || lowModel.includes('r1') || lowModel.includes('reason') || lowModel.includes('oss') || lowModel.includes('scout') || lowModel.includes('think');

  const storageData = await chrome.storage.local.get(['llmTimeout', 'maxCharacterBudget', 'maxOutputTokens']);
  const timeoutSeconds = parseInt(storageData.llmTimeout, 10) || 180;
  const maxCharacterBudget = parseInt(storageData.maxCharacterBudget, 10) || 8000;
  const rawMaxTokens = parseInt(storageData.maxOutputTokens, 10) || (isReasoning ? 768 : 512);
  const safeMaxTokens = Math.min(Math.max(rawMaxTokens, isReasoning ? 768 : 128), 4096);
  const timeoutMs = timeoutSeconds * 1000;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort(`[Connection Stage] Local API timeout after ${timeoutSeconds}s.`);
  }, timeoutMs);

  const { finalMessages, safeSystem, mergedHistory } = prepareConservativeMessages(messages, maxCharacterBudget, isGemma);

  const stopTokens = ["<end_of_turn>", "<eos>", "<|im_end|>", "<|eot_id|>"];
  if (isGemma) {
    stopTokens.push("<start_of_turn>", "<unused49>", "<unused", "<bos>", "<unk>", "<pad>");
  } else {
    stopTokens.push("<unused49>", "<unused");
  }

  const payload = {
    messages: finalMessages,
    model: cleanModel,
    temperature: 0.3,
    max_tokens: safeMaxTokens,
    stop: stopTokens,
    stream: false
  };

  try {
    let response;
    try {
      response = await fetchWithBackoff(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal
      });
    } catch (postErr) {
      if (postErr.message && postErr.message.includes('400') && safeSystem) {
        console.warn('[UTP LocalCompatible] 400 error with system prompt. Retrying with system prompt merged into user message.');
        let fallbackMessages = [];
        const sysText = safeSystem.trim();
        const lastUser = mergedHistory.filter(m => m.role === 'user').pop();
        if (lastUser) {
          fallbackMessages = mergedHistory.map(m => m === lastUser ? { role: 'user', content: `${sysText}\n\n[CUSTOMER MESSAGE]\n${m.content}` } : m);
        } else {
          fallbackMessages = [{ role: 'user', content: sysText }, ...mergedHistory];
        }
        response = await fetchWithBackoff(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...payload, messages: fallbackMessages }),
          signal: controller.signal
        });
      } else {
        throw postErr;
      }
    }

    clearTimeout(timeoutId);

    const data = await response.json();
    if (data.error) {
      const errMsg = typeof data.error === 'string' ? data.error : (data.error.message || JSON.stringify(data.error));
      if (errMsg.includes('Context size') || errMsg.includes('exceeded') || errMsg.includes('500') || errMsg.includes('n_ctx')) {
        throw new Error('[Context Stage] Local LLM context limit exceeded (n_ctx). Reduce Max Character Budget in Dashboard Settings.');
      }
      throw new Error(`[Generation Stage] ${errMsg}`);
    }

    let replyText = '';
    if (data.choices && data.choices.length > 0 && data.choices[0].message) {
      replyText = data.choices[0].message.content || '';
    }

    // Strip thinking blocks
    replyText = replyText.replace(/<(think|reasoning|thought)>[\s\S]*?<\/\1>/gi, '').trim();
    if (replyText.includes('<think>')) {
      const endIdx = replyText.indexOf('</think>');
      replyText = (endIdx !== -1 ? replyText.substring(endIdx + 8) : replyText.substring(0, replyText.indexOf('<think>'))).trim();
    }
    if (replyText.includes('<reasoning>')) {
      const endIdx = replyText.indexOf('</reasoning>');
      replyText = (endIdx !== -1 ? replyText.substring(endIdx + 12) : replyText.substring(0, replyText.indexOf('<reasoning>'))).trim();
    }
    if (replyText.includes('<thought>')) {
      const endIdx = replyText.indexOf('</thought>');
      replyText = (endIdx !== -1 ? replyText.substring(endIdx + 10) : replyText.substring(0, replyText.indexOf('<thought>'))).trim();
    }

    // Detect corrupted control token loops
    const corruptedToken = detectCorruptedControlTokens(replyText);
    if (corruptedToken) {
      throw new Error(`[Generation Stage] Corrupted generation detected: Model produced repetitive control tokens (${corruptedToken}).`);
    }

    replyText = sanitizeControlTokens(replyText);

    if (!replyText && data.choices && data.choices[0] && data.choices[0].finish_reason === 'length') {
      throw new Error('[Generation Stage] Token limit reached before the model finished thinking. Increase Max Output Tokens in Dashboard Settings.');
    }

    if (!replyText || replyText.trim() === '') {
      throw new Error('[Generation Stage] Local LLM generated a blank message. Check token limits or model status.');
    }

    return replyText;

  } catch (err) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError' || (err.message && err.message.includes('timeout'))) {
      throw new Error(`[Connection Stage] Local API took too long to respond (Over ${timeoutSeconds}s).`);
    }
    if (err.message && (err.message.includes('Context size') || err.message.includes('exceeded'))) {
      throw new Error('[Context Stage] Local LLM context size exceeded. Reduce Max Character Budget in Dashboard Settings.');
    }
    throw err;
  }
}

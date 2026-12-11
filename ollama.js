// providers/ollama.js
import { fetchWithBackoff } from './fetchWithBackoff.js';

export async function generateWithOllama(messages, rawBaseUrl, model) {
  const baseUrl = (rawBaseUrl || 'http://127.0.0.1:11434').replace('localhost', '127.0.0.1');
  const cleanBase = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  const url = `${cleanBase}/v1/chat/completions`;

  const cleanModel = (model || 'qwen3:8b').trim();
  const lowModel = cleanModel.toLowerCase();
  const isReasoning = lowModel.includes('r1') || lowModel.includes('reason') || lowModel.includes('oss') || lowModel.includes('scout') || lowModel.includes('think');

  const storageData = await chrome.storage.local.get(['llmTimeout', 'maxCharacterBudget', 'maxOutputTokens']);
  const timeoutSeconds = parseInt(storageData.llmTimeout, 10) || 180;
  const maxCharacterBudget = parseInt(storageData.maxCharacterBudget, 10) || 8000;
  const rawMaxTokens = parseInt(storageData.maxOutputTokens, 10) || (isReasoning ? 768 : 512);
  const safeMaxTokens = Math.min(Math.max(rawMaxTokens, isReasoning ? 768 : 128), 4096);
  const timeoutMs = timeoutSeconds * 1000;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(`Ollama Timeout (${timeoutSeconds}s)`), timeoutMs);

  // Separate system prompt and trim history to fit context
  let dynamicContextBlock = "";
  let historyMessages = [];

  (messages || []).forEach(msg => {
    if (msg.role === 'system') {
      dynamicContextBlock = msg.content || "";
    } else {
      let content = msg.content || "";
      if (content.length > 800) {
        content = content.substring(0, 800) + "\n...[Truncated]";
      }
      historyMessages.push({ role: msg.role === 'user' ? 'user' : 'assistant', content });
    }
  });

  const maxSystemChars = Math.floor(maxCharacterBudget * 0.6);
  if (dynamicContextBlock.length > maxSystemChars) {
    dynamicContextBlock = dynamicContextBlock.substring(0, maxSystemChars) + "\n...[System Prompt Truncated]";
  }

  let remainingBudget = Math.max(maxCharacterBudget - dynamicContextBlock.length, 1000);
  let safeHistory = [];
  let currentChars = 0;

  for (let i = historyMessages.length - 1; i >= 0; i--) {
    let msgContent = historyMessages[i].content;
    if (currentChars + msgContent.length > remainingBudget && safeHistory.length >= 2) {
      break;
    }
    currentChars += msgContent.length;
    safeHistory.unshift(historyMessages[i]);
  }

  // Merge consecutive turns
  let mergedHistory = [];
  for (let i = 0; i < safeHistory.length; i++) {
    const msg = safeHistory[i];
    if (mergedHistory.length > 0 && mergedHistory[mergedHistory.length - 1].role === msg.role) {
      mergedHistory[mergedHistory.length - 1].content += "\n" + msg.content;
    } else {
      mergedHistory.push({ role: msg.role, content: msg.content });
    }
  }

  const payloadMessages = [
    { role: 'system', content: dynamicContextBlock },
    ...mergedHistory
  ];

  try {
    const response = await fetchWithBackoff(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: cleanModel,
        messages: payloadMessages,
        stream: false,
        max_tokens: safeMaxTokens,
        temperature: 0.3,
        options: {
          num_predict: safeMaxTokens,
          temperature: 0.3,
          stop: ["<end_of_turn>", "<eos>", "<|im_end|>", "<unused49>", "<unused"]
        }
      }),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    const data = await response.json();
    if (data.error) {
      const errMsg = typeof data.error === 'string' ? data.error : (data.error.message || JSON.stringify(data.error));
      throw new Error(errMsg);
    }

    let replyText = '';
    if (data.choices && data.choices[0] && data.choices[0].message) {
      replyText = data.choices[0].message.content || '';
    } else if (data.message && data.message.content) {
      replyText = data.message.content;
    }

    // Strip thinking tags if any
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

    if (!replyText) {
      throw new Error('Ollama generated a blank reply.');
    }

    return replyText;
  } catch (err) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError' || (err.message && err.message.includes('aborted'))) {
      throw new Error(`Ollama request timed out (${timeoutSeconds}s). Ensure Ollama is running and model is loaded.`);
    }
    if (err.message && (err.message.includes('Failed to fetch') || err.message.includes('NetworkError'))) {
      throw new Error('Could not connect to Ollama. Make sure Ollama is running with "OLLAMA_ORIGINS=*" if CORS is blocked, or check port 11434.');
    }
    throw err;
  }
}

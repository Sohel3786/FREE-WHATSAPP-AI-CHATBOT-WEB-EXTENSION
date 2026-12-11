// providers/deepseek.js
import { fetchWithBackoff } from './fetchWithBackoff.js';

export async function generateWithDeepSeek(messages, apiKey, model) {
  if (!apiKey || !apiKey.trim()) throw new Error("DeepSeek API key is missing. Please configure it in Dashboard > Settings.");

  const cleanKey = apiKey.trim().replace(/^["']|["']$/g, '');
  const modelId = model || 'deepseek-chat';
  const isReasoner = modelId.includes('reasoner');

  let safeMaxTokens = 1024;
  try {
    const storageData = await chrome.storage.local.get(['maxOutputTokens']);
    const rawTokens = parseInt(storageData.maxOutputTokens, 10);
    if (!isNaN(rawTokens) && rawTokens >= 128 && rawTokens <= 4096) {
      safeMaxTokens = rawTokens;
    }
  } catch (_) {}

  if (isReasoner && safeMaxTokens < 1024) {
    safeMaxTokens = 1024;
  }

  const payload = {
    model: modelId,
    messages,
    max_tokens: safeMaxTokens
  };

  if (!isReasoner) {
    payload.temperature = 0.7;
  }

  const response = await fetchWithBackoff('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${cleanKey}`
    },
    body: JSON.stringify(payload)
  });
  
  const data = await response.json();
  if (data.error) {
    throw new Error(data.error.message || 'DeepSeek API Error');
  }
  if (!data.choices || !data.choices[0] || !data.choices[0].message) {
    throw new Error('LLM generated a blank message.');
  }

  let text = data.choices[0].message.content || '';
  text = text.replace(/<(think|reasoning)>[\s\S]*?<\/\1>/gi, '').trim();
  if (text.includes('<think>')) {
    const endIdx = text.indexOf('</think>');
    text = (endIdx !== -1 ? text.substring(endIdx + 8) : text.substring(0, text.indexOf('<think>'))).trim();
  }
  if (text.includes('<reasoning>')) {
    const endIdx = text.indexOf('</reasoning>');
    text = (endIdx !== -1 ? text.substring(endIdx + 12) : text.substring(0, text.indexOf('<reasoning>'))).trim();
  }

  if (!text) {
    throw new Error('DeepSeek returned an empty response.');
  }

  return text.trim();
}

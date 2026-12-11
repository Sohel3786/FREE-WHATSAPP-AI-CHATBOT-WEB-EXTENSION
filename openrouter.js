// providers/openrouter.js
import { fetchWithBackoff } from './fetchWithBackoff.js';

export async function generateWithOpenRouter(messages, apiKey, model) {
  if (!apiKey || !apiKey.trim()) throw new Error("OpenRouter API key is missing. Please configure it in Dashboard > Settings.");

  const cleanKey = apiKey.trim().replace(/^["']|["']$/g, '');
  const cleanModel = model || 'meta-llama/llama-3.3-70b-instruct';

  let safeMaxTokens = 1024;
  try {
    const storageData = await chrome.storage.local.get(['maxOutputTokens']);
    const rawTokens = parseInt(storageData.maxOutputTokens, 10);
    if (!isNaN(rawTokens) && rawTokens >= 128 && rawTokens <= 4096) {
      safeMaxTokens = rawTokens;
    }
  } catch (_) {}

  const response = await fetchWithBackoff('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${cleanKey}`,
      'HTTP-Referer': 'https://github.com/whatsapp-ai-assistant', 
      'X-Title': 'Unreal Talker Pro'
    },
    body: JSON.stringify({
      messages,
      model: cleanModel,
      max_tokens: safeMaxTokens,
      temperature: 0.7
    })
  });
  
  const data = await response.json();
  if (data.error) {
    const msg = typeof data.error === 'string' ? data.error : (data.error.message || JSON.stringify(data.error));
    throw new Error(msg || 'OpenRouter API Error');
  }
  if (!data.choices || !data.choices[0] || !data.choices[0].message) {
    throw new Error('OpenRouter generated a blank message.');
  }

  let text = (data.choices[0].message.content || '').trim();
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
    throw new Error('LLM generated a blank message after stripping thoughts.');
  }
  return text;
}

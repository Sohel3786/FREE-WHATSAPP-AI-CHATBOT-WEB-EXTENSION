// providers/openai.js
import { fetchWithBackoff } from './fetchWithBackoff.js';

export async function generateWithOpenAI(messages, apiKey, model) {
  if (!apiKey || !apiKey.trim()) throw new Error("OpenAI API key is missing. Please configure it in Dashboard > Settings.");

  const cleanKey = apiKey.trim().replace(/^["']|["']$/g, '');
  const modelId = model || 'gpt-4o-mini';
  const isReasoningModel = modelId.startsWith('o1') || modelId.startsWith('o3');
  const supportsDeveloperRole = (modelId === 'o1' || modelId.startsWith('o1-20') || modelId.startsWith('o3'));
  const isLegacyO1 = isReasoningModel && !supportsDeveloperRole; // e.g. o1-mini, o1-preview

  let safeMaxTokens = 1024;
  try {
    const storageData = await chrome.storage.local.get(['maxOutputTokens']);
    const rawTokens = parseInt(storageData.maxOutputTokens, 10);
    if (!isNaN(rawTokens) && rawTokens >= 128 && rawTokens <= 4096) {
      safeMaxTokens = rawTokens;
    }
  } catch (_) {}

  let adaptedMessages = [];
  if (isLegacyO1) {
    const sysMsg = (messages || []).find(m => m.role === 'system');
    const nonSys = (messages || []).filter(m => m.role !== 'system');
    if (sysMsg) {
      const firstUserIdx = nonSys.findIndex(m => m.role === 'user');
      if (firstUserIdx !== -1) {
        nonSys[firstUserIdx] = { ...nonSys[firstUserIdx], content: `${sysMsg.content}\n\n[CUSTOMER QUERY]\n${nonSys[firstUserIdx].content}` };
        adaptedMessages = nonSys;
      } else {
        adaptedMessages = [{ role: 'user', content: sysMsg.content }, ...nonSys];
      }
    } else {
      adaptedMessages = nonSys;
    }
  } else {
    adaptedMessages = (messages || []).map(m => {
      if (isReasoningModel && m.role === 'system') {
        return { role: 'developer', content: m.content };
      }
      return m;
    });
  }

  const payload = {
    model: modelId,
    messages: adaptedMessages
  };

  if (isReasoningModel) {
    payload.max_completion_tokens = safeMaxTokens;
  } else {
    payload.temperature = 0.7;
    payload.max_tokens = safeMaxTokens;
  }

  const response = await fetchWithBackoff('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${cleanKey}`
    },
    body: JSON.stringify(payload)
  });
  
  const data = await response.json();
  if (data.error) {
    throw new Error(data.error.message || 'OpenAI API Error');
  }
  if (!data.choices || !data.choices[0] || !data.choices[0].message || !data.choices[0].message.content) {
    throw new Error('LLM generated a blank message.');
  }

  let text = data.choices[0].message.content.trim();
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
    throw new Error('LLM generated a blank response after removing reasoning thoughts.');
  }

  return text;
}

// providers/gemini.js
import { fetchWithBackoff } from './fetchWithBackoff.js';

export async function generateWithGemini(messages, apiKey, model) {
  if (!apiKey || !apiKey.trim()) throw new Error("Gemini API key is missing. Please configure it in Dashboard > Settings.");

  const cleanKey = apiKey.trim().replace(/^["']|["']$/g, '');
  const cleanModel = (model || 'gemini-1.5-flash').replace(/^models\//, '');
  const systemMsg = (messages || []).find(m => m.role === 'system');
  const nonSystem = (messages || []).filter(m => m.role !== 'system');

  let safeMaxTokens = 2048;
  try {
    const storageData = await chrome.storage.local.get(['maxOutputTokens']);
    const rawTokens = parseInt(storageData.maxOutputTokens, 10);
    if (!isNaN(rawTokens) && rawTokens >= 128 && rawTokens <= 4096) {
      safeMaxTokens = rawTokens;
    }
  } catch (_) {}

  // Format and merge consecutive same-role turns for Gemini API
  const contents = [];
  nonSystem.forEach(m => {
    const role = (m.role === 'assistant' || m.role === 'model') ? 'model' : 'user';
    const text = m.content || '';
    if (!text.trim()) return;

    if (contents.length > 0 && contents[contents.length - 1].role === role) {
      contents[contents.length - 1].parts[0].text += '\n\n' + text;
    } else {
      contents.push({
        role,
        parts: [{ text }]
      });
    }
  });

  // Ensure first turn is user
  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: 'Please greet the customer and ask how we can assist them.' }] });
  } else if (contents[0].role !== 'user') {
    contents.unshift({ role: 'user', parts: [{ text: 'Customer joined conversation.' }] });
  }

  const payload = {
    contents,
    generationConfig: {
      temperature: 0.7,
      maxOutputTokens: safeMaxTokens
    }
  };

  if (systemMsg && systemMsg.content) {
    payload.systemInstruction = {
      parts: [{ text: systemMsg.content }]
    };
  }

  const response = await fetchWithBackoff(`https://generativelanguage.googleapis.com/v1beta/models/${cleanModel}:generateContent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': cleanKey
    },
    body: JSON.stringify(payload)
  });

  const data = await response.json();
  if (data.error) {
    throw new Error(data.error.message || 'Gemini API Error');
  }

  if (data.promptFeedback && data.promptFeedback.blockReason) {
    throw new Error(`Google AI blocked request: ${data.promptFeedback.blockReason}`);
  }

  if (data.candidates && data.candidates.length > 0) {
    const candidate = data.candidates[0];

    if (candidate.finishReason === 'SAFETY' || candidate.finishReason === 'BLOCK' || candidate.finishReason === 'PROHIBITED_CONTENT') {
      throw new Error(`Google AI blocked response due to safety filter: ${candidate.finishReason}`);
    }

    if (candidate.content && candidate.content.parts) {
      const text = candidate.content.parts
        .filter(p => !p.thought && p.text)
        .map(p => p.text)
        .join('\n')
        .trim();
      if (!text) throw new Error('Gemini generated a blank message.');
      return text;
    }
  }

  throw new Error('Invalid or empty response from Gemini API.');
}

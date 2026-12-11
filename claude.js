// providers/claude.js
import { fetchWithBackoff } from './fetchWithBackoff.js';

export async function generateWithClaude(messages, apiKey, model) {
  if (!apiKey || !apiKey.trim()) throw new Error("Claude API key is missing. Please configure it in Dashboard > Settings.");

  const cleanKey = apiKey.trim().replace(/^["']|["']$/g, '');

  let safeMaxTokens = 2048;
  try {
    const storageData = await chrome.storage.local.get(['maxOutputTokens']);
    const rawTokens = parseInt(storageData.maxOutputTokens, 10);
    if (!isNaN(rawTokens) && rawTokens >= 128 && rawTokens <= 4096) {
      safeMaxTokens = rawTokens;
    }
  } catch (_) {}

  // Claude expects system prompt separated
  const systemMsg = (messages || []).find(m => m.role === 'system');
  const nonSystem = (messages || []).filter(m => m.role !== 'system');

  // Claude strict alternating roles requirement
  const claudeMessages = [];
  nonSystem.forEach(m => {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const content = m.content || '';
    if (!content.trim()) return;

    if (claudeMessages.length > 0 && claudeMessages[claudeMessages.length - 1].role === role) {
      // Merge consecutive same-role messages
      claudeMessages[claudeMessages.length - 1].content += '\n\n' + content;
    } else {
      claudeMessages.push({ role, content });
    }
  });

  // Claude strictly requires the first message to be role: 'user'
  if (claudeMessages.length === 0) {
    claudeMessages.push({ role: 'user', content: 'Please greet the customer and ask how we can assist.' });
  } else if (claudeMessages[0].role !== 'user') {
    claudeMessages.unshift({ role: 'user', content: 'Customer has connected.' });
  }

  const response = await fetchWithBackoff('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': cleanKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify({
      model: model || 'claude-3-5-sonnet-20241022',
      max_tokens: safeMaxTokens,
      system: systemMsg ? systemMsg.content : undefined,
      messages: claudeMessages,
      temperature: 0.7
    })
  });
  
  const data = await response.json();
  if (data.error) {
    throw new Error(data.error.message || 'Claude API Error');
  }
  if (!data.content || !Array.isArray(data.content)) {
    throw new Error('Claude returned invalid content format.');
  }
  const textBlock = data.content.find(block => block.type === 'text' && block.text);
  if (!textBlock || !textBlock.text.trim()) {
    throw new Error('Claude generated a blank message.');
  }
  return textBlock.text.trim();
}

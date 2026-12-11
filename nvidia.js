// providers/nvidia.js
import { fetchWithBackoff } from './fetchWithBackoff.js';

/**
 * Generates chat completion using NVIDIA NIM API (build.nvidia.com).
 * Uses OpenAI-compatible endpoint format: https://integrate.api.nvidia.com/v1/chat/completions
 * Supports premier models like meta/llama-3.3-70b-instruct, nvidia/llama-3.1-nemotron-70b-instruct,
 * deepseek-ai/deepseek-r1, meta/llama-3.1-405b-instruct, etc.
 */
export async function generateWithNvidia(messages, apiKey, model, rawBaseUrl = null) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("NVIDIA API key is missing. Please configure it in Dashboard > Settings (API keys start with 'nvapi-').");
  }

  const cleanKey = apiKey.trim().replace(/^["']|["']$/g, '');
  const cleanModel = (model || 'meta/llama-3.3-70b-instruct').trim();

  let baseUrl = (rawBaseUrl || 'https://integrate.api.nvidia.com/v1').trim().replace(/\/+$/, '');
  if (baseUrl.endsWith('/chat/completions')) {
    baseUrl = baseUrl.replace(/\/chat\/completions$/, '');
  }
  const endpoint = `${baseUrl}/chat/completions`;

  // Retrieve user-configured max output tokens
  let safeMaxTokens = 1024;
  try {
    const storageData = await chrome.storage.local.get(['maxOutputTokens']);
    const rawTokens = parseInt(storageData.maxOutputTokens, 10);
    if (!isNaN(rawTokens) && rawTokens >= 128 && rawTokens <= 4096) {
      safeMaxTokens = rawTokens;
    }
  } catch (_) {}

  // For reasoning models (e.g. deepseek-r1), ensure token headroom for thought tokens
  const isReasoning = cleanModel.includes('r1') || cleanModel.includes('reason');
  if (isReasoning && safeMaxTokens < 1024) {
    safeMaxTokens = 1024;
  }

  const payload = {
    model: cleanModel,
    messages: messages || [],
    temperature: 0.3,
    max_tokens: safeMaxTokens,
    stream: false
  };

  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'Authorization': `Bearer ${cleanKey}`
  };

  let response;
  try {
    response = await fetchWithBackoff(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload)
    });
  } catch (netErr) {
    const rawMsg = netErr && netErr.message ? netErr.message : String(netErr);
    const lowMsg = rawMsg.toLowerCase();
    if (lowMsg.includes('401') || lowMsg.includes('unauthorized') || lowMsg.includes('invalid api key')) {
      throw new Error(`[NVIDIA Auth] Invalid or unauthorized API key. Verify your key at build.nvidia.com (starts with nvapi-).`);
    }
    if (lowMsg.includes('404') || (lowMsg.includes('model') && lowMsg.includes('not found'))) {
      throw new Error(`[NVIDIA Model] Model '${cleanModel}' was not found on NVIDIA NIM. Click 'Fetch Models' in Dashboard to select an active model.`);
    }
    if (lowMsg.includes('429') || lowMsg.includes('quota') || lowMsg.includes('rate limit')) {
      throw new Error(`[NVIDIA Rate Limit] Rate limit or credit quota exceeded on NVIDIA NIM: ${rawMsg}`);
    }
    if (lowMsg.includes('http')) {
      throw new Error(`[NVIDIA API Error] ${rawMsg}`);
    }
    throw new Error(`[NVIDIA Connection] Unable to reach NVIDIA API at ${endpoint}: ${rawMsg}`);
  }

  let data;
  try {
    data = await response.json();
  } catch (jsonErr) {
    throw new Error(`[NVIDIA Error] Server returned unparseable response (HTTP ${response.status}).`);
  }

  if (data.error) {
    const errObj = data.error;
    const errMsg = typeof errObj === 'string' ? errObj : (errObj.message || errObj.detail || JSON.stringify(errObj));

    if (response.status === 401 || errMsg.toLowerCase().includes('unauthorized') || errMsg.toLowerCase().includes('invalid api key')) {
      throw new Error(`[NVIDIA Auth] Invalid or unauthorized API key. Verify your key at build.nvidia.com (starts with nvapi-).`);
    }
    if (response.status === 404 || errMsg.toLowerCase().includes('not found') || errMsg.toLowerCase().includes('model')) {
      throw new Error(`[NVIDIA Model] Model '${cleanModel}' was not found on NVIDIA NIM. Click 'Fetch Models' in Dashboard to select an active model.`);
    }
    if (response.status === 429 || errMsg.toLowerCase().includes('quota') || errMsg.toLowerCase().includes('rate limit')) {
      throw new Error(`[NVIDIA Rate Limit] Rate limit or credit quota exceeded on NVIDIA NIM: ${errMsg}`);
    }
    throw new Error(`[NVIDIA API Error] (HTTP ${response.status}): ${errMsg}`);
  }

  if (!data.choices || !Array.isArray(data.choices) || data.choices.length === 0 || !data.choices[0].message) {
    throw new Error("[NVIDIA Output] Model returned an empty response or unexpected structure.");
  }

  const choice = data.choices[0];
  let reply = choice.message.content || '';

  // Handle reasoning/thinking models that output <think>...</think> or separate reasoning_content
  reply = reply.replace(/<(think|reasoning|thought)>[\s\S]*?<\/\1>/gi, '').trim();
  if (reply.includes('<think>')) {
    const endIdx = reply.indexOf('</think>');
    reply = (endIdx !== -1 ? reply.substring(endIdx + 8) : reply.substring(0, reply.indexOf('<think>'))).trim();
  }
  if (reply.includes('<reasoning>')) {
    const endIdx = reply.indexOf('</reasoning>');
    reply = (endIdx !== -1 ? reply.substring(endIdx + 12) : reply.substring(0, reply.indexOf('<reasoning>'))).trim();
  }
  if (reply.includes('<thought>')) {
    const endIdx = reply.indexOf('</thought>');
    reply = (endIdx !== -1 ? reply.substring(endIdx + 10) : reply.substring(0, reply.indexOf('<thought>'))).trim();
  }

  // If content is empty but reasoning exhausted token limit
  if (!reply && choice.finish_reason === 'length') {
    throw new Error("[NVIDIA Output] Token limit reached before the model finished thinking. Increase Max Output Tokens in Dashboard Settings.");
  }

  if (!reply || !reply.trim()) {
    throw new Error("[NVIDIA Output] Model generated a blank response.");
  }

  return reply.trim();
}

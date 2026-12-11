// providers/index.js
import { generateWithLMStudio } from './lmstudio.js';
import { generateWithOllama } from './ollama.js';
import { generateWithOpenAI } from './openai.js';
import { generateWithClaude } from './claude.js';
import { generateWithGemini } from './gemini.js';
import { generateWithDeepSeek } from './deepseek.js';
import { generateWithOpenRouter } from './openrouter.js';
import { generateWithNvidia } from './nvidia.js';
import { generateWithLocalCompatible } from './local-compatible.js';
import { getSystemPrompt } from './prompts.js';

export async function callLLM(chatContext, providerInfo, industryMode, isFollowUp = false, customPrompt = null, knowledgeBase = '', dynamicRules = '') {
  // Cap Knowledge Base to 6000 characters to allow rich business context
  let safeKB = knowledgeBase || '';
  if (safeKB.length > 6000) {
    safeKB = safeKB.substring(0, 6000) + '...';
    console.warn('[UTP] Knowledge Base was truncated to 6000 chars.');
  }
  
  let systemPrompt = getSystemPrompt(industryMode, isFollowUp, customPrompt, safeKB);
  if (dynamicRules && dynamicRules.trim() !== '') {
    systemPrompt += '\n\n' + dynamicRules;
  }
  
  // Format messages into a standard OpenAI-like format for the providers to translate
  const messages = [
    { role: 'system', content: systemPrompt }
  ];
  
  if (chatContext && chatContext.messages && chatContext.messages.length > 0) {
    chatContext.messages.forEach(msg => {
      // Clean prefix
      const rawText = (msg.text || msg.content || '').trim();
      const cleanText = rawText.replace(/^(Agent|Customer|Assistant|User|Bot):\s*/i, '').trim();
      
      if (cleanText) {
        const textIndicatesAgent = /^(agent|assistant|bot):\s*/i.test(rawText);
        const isAgent = msg.isFromMe === true || msg.sender === 'Agent' || msg.role === 'assistant' || textIndicatesAgent;
        messages.push({
          role: isAgent ? 'assistant' : 'user',
          content: cleanText
        });
      }
    });
  }

  // Follow-up directive or seed greeting
  if (isFollowUp) {
    messages.push({
      role: 'user',
      content: 'Follow-up check-in: The customer has not responded yet. Please write a polite, warm, consultative check-in message addressing their previous enquiry.'
    });
  } else {
    const hasUserMessage = messages.some(m => m.role === 'user');
    if (!hasUserMessage) {
      messages.push({
        role: 'user',
        content: 'The customer has just joined the chat. Please provide a warm, professional greeting and ask how we can assist them.'
      });
    }
  }

  // Coalesce consecutive turns of identical roles (required for Claude, OpenAI, and strict schemas)
  const normalizedMessages = [];
  for (const m of messages) {
    const prev = normalizedMessages[normalizedMessages.length - 1];
    if (prev && prev.role !== 'system' && prev.role === m.role) {
      prev.content += '\n\n' + m.content;
    } else {
      normalizedMessages.push({ ...m });
    }
  }

  if (!providerInfo) throw new Error("Provider configuration missing. Please configure your LLM settings.");
  const { provider, apiKey, baseUrl, model } = providerInfo;
  
  if (!model) throw new Error("Model is not specified. Please configure your model in Dashboard > Settings.");
  
  switch (provider) {
    case 'lmstudio':
      return await generateWithLMStudio(normalizedMessages, baseUrl, model);
    case 'ollama':
      return await generateWithOllama(normalizedMessages, baseUrl, model);
    case 'openai':
      return await generateWithOpenAI(normalizedMessages, apiKey, model);
    case 'claude':
      return await generateWithClaude(normalizedMessages, apiKey, model);
    case 'gemini':
      return await generateWithGemini(normalizedMessages, apiKey, model);
    case 'deepseek':
      return await generateWithDeepSeek(normalizedMessages, apiKey, model);
    case 'openrouter':
      return await generateWithOpenRouter(normalizedMessages, apiKey, model);
    case 'nvidia':
      return await generateWithNvidia(normalizedMessages, apiKey, model, baseUrl);
    case 'vllm':
      return await generateWithLocalCompatible(normalizedMessages, baseUrl || 'http://127.0.0.1:8000', apiKey, model);
    case 'local-compatible':
      return await generateWithLocalCompatible(normalizedMessages, baseUrl, apiKey, model);
    default:
      throw new Error(`Unknown provider: ${provider}`);
  }
}

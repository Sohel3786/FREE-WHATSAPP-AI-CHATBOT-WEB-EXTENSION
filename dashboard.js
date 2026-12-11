import { getStorage, setStorage } from './storage.js';
import { exportLeadsToCSV } from './csv.js';
import { INDUSTRY_MODES } from './prompts.js';
import { DEFAULT_KNOWLEDGE_BASE, DEFAULT_PRODUCT_CATALOG, DEFAULT_KEYWORD_ROUTES } from './defaultPresets.js';
import { getAll as getAllProducts, getById as getProductById, create as createProduct, update as updateProduct, deleteById as deleteProductById, seedIfEmpty as seedProductsIfEmpty, bulkImport as bulkImportProducts } from './repositories/productsRepository.js';
import { formatProductForChat } from './formatters/chatFormatter.js';
import { getAll as getAllTemplates, getById as getTemplateById, create as createTemplate, update as updateTemplate, deleteById as deleteTemplateById, seedIfEmpty as seedTemplatesIfEmpty, interpolate as interpolateTemplate, bulkImport as bulkImportTemplates } from './repositories/templatesRepository.js';
import { getAll as getInteractionLogs, clear as clearInteractionLogs } from './repositories/interactionLogger.js';
import { exportToCSV as exportLeadsToCSV_RFC, exportToJSON as exportLeadsToJSON, generateExecutiveHTMLReport } from './formatters/leadsExporter.js';
import { exportFullBackup, importFullBackup } from './repositories/backupRepository.js';
import { updateLeadStage, updateLeadValue, updateLeadNotes, updateLeadTags, calculatePipelineMetrics, KANBAN_STAGES } from './repositories/leadsRepository.js';
import { findDuplicateLeadIndex, mergeLeadRecord, deduplicateLeadsList, getLeadPhone, normalizePhoneDigits } from './phoneUtils.js';

function init() {
  const $ = (id) => document.getElementById(id);
  let currentLeadFilter = 'all';

  function escapeHTML(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function downloadBlobFile(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function armTwoClickConfirm(btn, onConfirmed, confirmText = 'Confirm?') {
    if (!btn) return;
    if (btn.dataset.confirmPending === '1') {
      delete btn.dataset.confirmPending;
      onConfirmed();
      return;
    }
    const origText = btn.innerText;
    const origBg = btn.style.background;
    const origColor = btn.style.color;
    btn.dataset.confirmPending = '1';
    btn.innerText = confirmText;
    btn.style.background = '#fee2e2';
    btn.style.color = '#b91c1c';
    setTimeout(() => {
      if (btn.dataset.confirmPending === '1') {
        delete btn.dataset.confirmPending;
        btn.innerText = origText;
        btn.style.background = origBg;
        btn.style.color = origColor;
      }
    }, 3000);
  }

  // ── Real Toast Notification System ──────────────────────
  function toast(msg, type = 'success', duration = 3500) {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }
    const icons = { success: '✓', error: '✕', info: 'ℹ', warning: '⚠' };
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = `<span class="toast-icon">${icons[type] || '●'}</span><span style="flex:1">${escapeHTML(msg)}</span><button class="toast-close">&times;</button>`;
    const closeBtn = el.querySelector('.toast-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => el.remove());
    }
    container.appendChild(el);
    setTimeout(() => {
      el.style.animation = 'toastOut 0.3s ease forwards';
      setTimeout(() => el.remove(), 300);
    }, duration);
  }

  async function sendToBackground(payload) {
    return chrome.runtime.sendMessage(payload);
  }

  async function sendToContent(payload) {
    // 1. Prioritize finding open WhatsApp Web tabs
    let targetTab = null;
    try {
      const waTabs = await chrome.tabs.query({ url: '*://web.whatsapp.com/*' });
      if (waTabs && waTabs.length > 0) {
        targetTab = waTabs.find(t => t.active) || waTabs[0];
      }
    } catch (_) {}

    // 2. Fallback to active tab in current window if not found
    if (!targetTab) {
      const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
      if (activeTabs && activeTabs.length > 0) {
        targetTab = activeTabs[0];
      }
    }

    if (!targetTab) {
      throw new Error('WhatsApp Web is not open. Please open web.whatsapp.com');
    }

    try {
      return await chrome.tabs.sendMessage(targetTab.id, payload);
    } catch (err) {
      if (err.message && err.message.includes('Receiving end does not exist')) {
        throw new Error('WhatsApp Web tab is not ready. Please refresh web.whatsapp.com and try again.');
      }
      throw err;
    }
  }

  // ═══════════════════════════════════════════════════════
  //  1. TAB NAVIGATION & POPOUT
  // ═══════════════════════════════════════════════════════
  const _dirtyTabs = new Set(['tab-leads', 'tab-products', 'tab-templates', 'tab-media', 'tab-logs', 'tab-memory']);
  function isTabVisible(tabId) {
    const el = $(tabId);
    return !!(el && !el.classList.contains('hidden'));
  }

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach(c => c.classList.add('hidden'));
      btn.classList.add('active');
      const targetId = btn.dataset.target;
      const target = $(targetId);
      if (target) target.classList.remove('hidden');

      if (targetId === 'tab-dashboard' && _dirtyTabs.has('tab-dashboard')) {
        _dirtyTabs.delete('tab-dashboard');
        refreshDashboard();
      }
      if (targetId === 'tab-products') loadProducts();
      if (targetId === 'tab-templates') loadTemplates();
      if (targetId === 'tab-media') loadMediaVault();
      if (targetId === 'tab-memory') loadMemoryTabUI();
      if (targetId === 'tab-logs') {
        loadInteractionLogs();
        loadLogs();
      }
      if (targetId === 'tab-leads') {
        _dirtyTabs.delete('tab-leads');
        const kb = $('leads-kanban-board');
        if (kb && !kb.classList.contains('hidden')) {
          getStorage('leads').then(({ leads = [] }) => renderKanbanBoard(leads));
        } else {
          loadLeads();
        }
      }
    });
  });

  const popoutBtn = $('btn-popout-tab');
  if (popoutBtn) {
    popoutBtn.addEventListener('click', () => {
      chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
    });
  }

  // ═══════════════════════════════════════════════════════
  //  2. DASHBOARD STATS
  // ═══════════════════════════════════════════════════════
  async function refreshDashboard() {
    const { stats = {}, dailyStats = { date: '', count: 0 }, leads = [] } = await getStorage(['stats', 'dailyStats', 'leads']);
    
    const badge = document.getElementById('lead-count-badge');
    if (badge) badge.innerText = leads.length;

    const todayIso = new Date().toISOString().slice(0, 10);
    const todayIndian = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const count = (dailyStats.date === todayIso) ? dailyStats.count : (stats.repliesSent || 0);
    const newLeadsToday = leads.filter(l => (l.isoDate === todayIso) || (l.date && (l.date.startsWith(todayIso) || l.date.includes(todayIndian)))).length;

    if ($('dash-replies')) $('dash-replies').innerText = count;
    if ($('dash-leads')) $('dash-leads').innerText = newLeadsToday;

    let conversionRate = count > 0 ? Math.round((newLeadsToday / count) * 100) + "%" : "0%";
    if ($('dash-conversion')) $('dash-conversion').innerText = conversionRate;

    // Pipeline Value Metric
    if ($('dash-pipeline-value')) {
      const pipeline = calculatePipelineMetrics(leads);
      $('dash-pipeline-value').innerText = '₹' + Number(pipeline.totalPipelineValue || 0).toLocaleString('en-IN');
    }

    if (isTabVisible('tab-dashboard')) {
      renderAnalyticsChart();
    }
  }

  // ═══════════════════════════════════════════════════════
  //  3. ENGINE & API SETTINGS
  // ═══════════════════════════════════════════════════════
  // Curated State-of-the-Art models as of Oct 2026 across providers
  const CURATED_MODELS = {
    vllm: [
      { id: 'qwen3:8b', label: 'Qwen 3 8B (Top Local Lightweight Benchmark - Apache 2.0)' },
      { id: 'qwen3.5-35b-a3b', label: 'Qwen 3.5 35B-A3B (MoE Architecture - High Efficiency)' },
      { id: 'qwen3.5-397b-a17b', label: 'Qwen 3.5 397B-A17B (Enterprise MoE Flagship)' },
      { id: 'deepseek-v3.2', label: 'DeepSeek-V3.2 (Advanced Structured Reasoning & Coding)' },
      { id: 'deepseek-coder-v3', label: 'DeepSeek-Coder-V3 (Precision Logic & Low Hallucination)' },
      { id: 'llama-4-scout', label: 'Meta Llama 4 Scout (Native Long-Context, Single-Node)' },
      { id: 'llama-4-maverick', label: 'Meta Llama 4 Maverick (Frontier Open Weights)' },
      { id: 'mistral-large-3', label: 'Mistral Large 3 (Multilingual Reasoning & Clean License)' },
      { id: 'devstral-2', label: 'Mistral Devstral-2 (Agentic Task Execution)' },
      { id: 'gpt-oss-20b', label: 'OpenAI gpt-oss-20b (Apache 2.0 Reasoning - Fits 16GB VRAM)' },
      { id: 'gpt-oss-120b', label: 'OpenAI gpt-oss-120b (Apache 2.0 Frontier Open-Weights)' }
    ],
    lmstudio: [
      { id: 'qwen3:8b', label: 'Qwen 3 8B Instruct (Lightweight Local - 100+ Languages)' },
      { id: 'qwen3.5-35b-a3b', label: 'Qwen 3.5 35B-A3B MoE (High Efficiency Local)' },
      { id: 'deepseek-v3.2', label: 'DeepSeek-V3.2 (Local Structured Reasoning)' },
      { id: 'llama-4-scout', label: 'Meta Llama 4 Scout (Long-Context Local)' },
      { id: 'gpt-oss-20b', label: 'OpenAI gpt-oss-20b (Local Reasoning - Fits 16GB Memory)' },
      { id: 'mistral-large-3', label: 'Mistral Large 3 (Local Multilingual)' },
      { id: 'google/gemma-4-e4b', label: 'Google Gemma 4 E4B (Local Reasoning)' },
      { id: 'meta-llama-3.1-8b-instruct', label: 'Meta Llama 3.1 8B Instruct (Local)' },
      { id: 'qwen2.5-7b-instruct', label: 'Qwen 2.5 7B Instruct (Local Multilingual)' }
    ],
    ollama: [
      { id: 'qwen3:8b', label: 'Qwen 3 8B (Ollama - Multilingual & Coding Benchmark)' },
      { id: 'qwen3.5:35b', label: 'Qwen 3.5 35B MoE (Ollama High Efficiency)' },
      { id: 'deepseek-v3.2', label: 'DeepSeek-V3.2 (Ollama Structured Reasoning)' },
      { id: 'deepseek-r1', label: 'DeepSeek R1 (Ollama Reasoner)' },
      { id: 'llama4:scout', label: 'Meta Llama 4 Scout (Ollama Long-Context)' },
      { id: 'llama4:maverick', label: 'Meta Llama 4 Maverick (Ollama)' },
      { id: 'gpt-oss:20b', label: 'OpenAI gpt-oss 20B (Ollama Local Reasoning)' },
      { id: 'mistral-large-3', label: 'Mistral Large 3 (Ollama)' },
      { id: 'devstral-2', label: 'Mistral Devstral-2 (Ollama Agentic)' },
      { id: 'llama3.3', label: 'Llama 3.3 70B (Ollama Recommended)' }
    ],
    'local-compatible': [
      { id: 'qwen3:8b', label: 'Qwen 3 8B (OpenAI-Compatible Local)' },
      { id: 'qwen3.5-35b-a3b', label: 'Qwen 3.5 35B-A3B MoE' },
      { id: 'deepseek-v3.2', label: 'DeepSeek-V3.2' },
      { id: 'llama-4-scout', label: 'Meta Llama 4 Scout' },
      { id: 'gpt-oss-20b', label: 'OpenAI gpt-oss-20b (Apache 2.0 Reasoning)' },
      { id: 'mistral-large-3', label: 'Mistral Large 3' },
      { id: 'default', label: 'Default / Custom Model' }
    ],
    nvidia: [
      { id: 'meta/llama-3.3-70b-instruct', label: 'Meta Llama 3.3 70B Instruct (Recommended - Fast & Highly Accurate)' },
      { id: 'deepseek-ai/deepseek-v3.2', label: 'DeepSeek V3.2 NIM (Structured Reasoning)' },
      { id: 'deepseek-ai/deepseek-r1', label: 'DeepSeek R1 NIM (Advanced Reasoning NIM)' },
      { id: 'deepseek-ai/deepseek-v3', label: 'DeepSeek V3 NIM (State of the Art Open NIM)' },
      { id: 'nvidia/llama-3.1-nemotron-70b-instruct', label: 'NVIDIA Nemotron 70B Instruct (High Reasoning)' },
      { id: 'meta/llama-4-scout', label: 'Meta Llama 4 Scout NIM (Ultra-Long Context)' },
      { id: 'mistralai/mistral-large-3', label: 'Mistral Large 3 NIM (Multilingual Flagship)' },
      { id: 'qwen/qwen2.5-72b-instruct', label: 'Qwen 2.5 72B Instruct NIM' },
      { id: 'meta/llama-3.1-405b-instruct', label: 'Meta Llama 3.1 405B Instruct (Ultra-Large Model)' },
      { id: 'meta/llama-3.1-8b-instruct', label: 'Meta Llama 3.1 8B Instruct (Ultra-Fast)' },
      { id: 'nvidia/neva-22b', label: 'NVIDIA NeVA 22B (Multimodal Vision)' }
    ],
    openai: [
      { id: 'gpt-4o-mini', label: 'GPT-4o Mini (Recommended - Fast & Cost-Effective)' },
      { id: 'gpt-4o', label: 'GPT-4o (Flagship Multimodal & Omnimodal)' },
      { id: 'o1', label: 'OpenAI o1 (Full Deep Reasoning)' },
      { id: 'o1-mini', label: 'OpenAI o1 Mini (Fast STEM & Logic Reasoning)' },
      { id: 'chatgpt-4o-latest', label: 'ChatGPT-4o Latest (Dynamic Research Model)' }
    ],
    claude: [
      { id: 'claude-3-5-sonnet-20241022', label: 'Claude 3.5 Sonnet v2 (Recommended - High Nuance & Coding)' },
      { id: 'claude-3-5-haiku-20241022', label: 'Claude 3.5 Haiku (Ultra-Fast Sales Copilot)' },
      { id: 'claude-3-7-sonnet', label: 'Claude 3.7 Sonnet (Hybrid Reasoning)' },
      { id: 'claude-3-opus-20240229', label: 'Claude 3 Opus (Comprehensive Analysis)' }
    ],
    gemini: [
      { id: 'gemini-1.5-flash', label: 'Gemini 1.5 Flash (Recommended - Sub-second Latency)' },
      { id: 'gemini-1.5-pro', label: 'Gemini 1.5 Pro (Deep Context & Complex Inquiries)' },
      { id: 'gemini-2.0-flash-exp', label: 'Gemini 2.0 Flash Exp (Next-Gen Multimodal)' },
      { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash (Production High Speed)' }
    ],
    deepseek: [
      { id: 'deepseek-chat', label: 'DeepSeek-V3 / Chat (Recommended - General Sales & Inquiries)' },
      { id: 'deepseek-reasoner', label: 'DeepSeek-R1 / Reasoner (Chain-of-Thought Sales Reasoning)' }
    ],
    openrouter: [
      { id: 'meta-llama/llama-3.3-70b-instruct', label: 'Meta Llama 3.3 70B Instruct (Top Open Source)' },
      { id: 'qwen/qwen-2.5-72b-instruct', label: 'Qwen 2.5 72B Instruct (OpenRouter)' },
      { id: 'deepseek/deepseek-r1', label: 'DeepSeek R1 (OpenRouter Reasoning)' },
      { id: 'deepseek/deepseek-chat', label: 'DeepSeek V3 Chat (OpenRouter)' },
      { id: 'google/gemini-2.0-flash-exp:free', label: 'Google Gemini 2.0 Flash Exp (Free Tier)' },
      { id: 'meta-llama/llama-3.1-8b-instruct:free', label: 'Meta Llama 3.1 8B Instruct (Free Tier)' }
    ]
  };

  function populateModelDropdown(provider, currentModel) {
    const sel = $('model-select');
    if (!sel) return;
    sel.innerHTML = '<option value="">-- Choose a recommended model or type above --</option>';
    const list = CURATED_MODELS[provider] || [];
    list.forEach(item => {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = `${item.id} — ${item.label}`;
      if (currentModel && (currentModel === item.id || currentModel.toLowerCase() === item.id.toLowerCase())) {
        opt.selected = true;
      }
      sel.appendChild(opt);
    });
  }

  function getProviderInfo() {
    const rawModel = $('model-name') ? $('model-name').value.trim() : '';
    const selectedModel = $('model-select') ? $('model-select').value : '';
    return {
      provider: $('provider-select') ? $('provider-select').value : '',
      apiKey: $('api-key') ? $('api-key').value.trim() : '',
      baseUrl: $('base-url') ? $('base-url').value.trim() : '',
      model: rawModel || selectedModel || '',
      llmTimeout: $('llm-timeout') ? $('llm-timeout').value : '180'
    };
  }

  function updateProviderFields(isInitialLoad = false) {
    const p = $('provider-select') ? $('provider-select').value : '';
    const needsUrl = (p === 'lmstudio' || p === 'ollama' || p === 'vllm' || p === 'local-compatible');
    const needsKey = (p !== 'lmstudio' && p !== 'ollama' && p !== 'vllm');
    
    if ($('group-base-url')) $('group-base-url').style.display = needsUrl ? 'block' : 'none';
    if ($('group-api-key')) $('group-api-key').style.display = needsKey ? 'block' : 'none';

    // Contextual API key placeholders & guidance
    if ($('api-key')) {
      if (p === 'nvidia') $('api-key').placeholder = 'NVIDIA API Key (starts with nvapi-...)';
      else if (p === 'openai') $('api-key').placeholder = 'OpenAI API Key (starts with sk-...)';
      else if (p === 'claude') $('api-key').placeholder = 'Anthropic API Key (starts with sk-ant-...)';
      else if (p === 'gemini') $('api-key').placeholder = 'Google AI Studio API Key (starts with AIzaSy...)';
      else if (p === 'deepseek') $('api-key').placeholder = 'DeepSeek API Key (starts with sk-...)';
      else if (p === 'openrouter') $('api-key').placeholder = 'OpenRouter API Key (starts with sk-or-...)';
      else if (p === 'vllm' || p === 'local-compatible') $('api-key').placeholder = 'API Key (Optional / Bearer Token)';
      else $('api-key').placeholder = 'API Key (Not required for local)';
    }

    // Auto-suggest default URL and placeholder if switching
    if ($('base-url') && (!isInitialLoad || !$('base-url').value)) {
      if (p === 'lmstudio' && !$('base-url').value) $('base-url').value = 'http://127.0.0.1:1234';
      else if (p === 'ollama' && !$('base-url').value) $('base-url').value = 'http://127.0.0.1:11434';
      else if ((p === 'vllm' || p === 'local-compatible') && !$('base-url').value) $('base-url').value = 'http://127.0.0.1:8000';
    }

    // Default model if switching or empty
    const defaultModels = {
      vllm: 'qwen3:8b',
      lmstudio: 'qwen3:8b',
      ollama: 'qwen3:8b',
      'local-compatible': 'qwen3:8b',
      nvidia: 'meta/llama-3.3-70b-instruct',
      openai: 'gpt-4o-mini',
      claude: 'claude-3-5-sonnet-20241022',
      gemini: 'gemini-1.5-flash',
      deepseek: 'deepseek-chat',
      openrouter: 'meta-llama/llama-3.3-70b-instruct'
    };

    const currentModel = $('model-name') ? $('model-name').value.trim() : '';
    if (!currentModel && defaultModels[p]) {
      if ($('model-name')) $('model-name').value = defaultModels[p];
    }

    // Populate curated model dropdown for quick selection
    populateModelDropdown(p, $('model-name') ? $('model-name').value.trim() : '');
  }

  function updateBadge(status) {
    const badge = $('provider-badge');
    const dot = $('sidebar-status-dot');
    if (badge) {
      badge.innerText = status;
      badge.style.color = (status === 'Connected') ? 'var(--success)' : (status.includes('Test') ? 'var(--text-muted)' : 'var(--danger)');
    }
    if (dot) {
      if (status === 'Connected') {
        dot.className = 'pulse-dot online';
        dot.title = 'API Status: Connected';
      } else {
        dot.className = 'pulse-dot offline';
        dot.title = 'API Status: Disconnected (' + status + ')';
      }
    }
  }

  async function loadSettings() {
    const { providerInfo = {} } = await getStorage('providerInfo');
    if (providerInfo.provider && $('provider-select'))$('provider-select').value = providerInfo.provider;
    if ($('api-key'))$('api-key').value = providerInfo.apiKey || '';
    if ($('base-url'))$('base-url').value = providerInfo.baseUrl || '';
    if ($('model-name'))$('model-name').value = providerInfo.model || '';
    
    updateProviderFields(true);
    updateBadge(providerInfo.status || 'Not set');

    // Load KB, Routes, Catalog, saved industry mode, vision toggle, webhook URLs, and custom timeout
    const data = await getStorage(['knowledgeBase', 'keywordRoutes', 'productCatalog', 'savedIndustryMode', 'visionEnabled', 'toggle-vision-engine', 'llmTimeout', 'crmWebhookUrl', 'gsheetWebhookUrl']);
    if ($('llm-timeout')) $('llm-timeout').value = data.llmTimeout || providerInfo.llmTimeout || '180';
    if ($('crm-webhook-url') && data.crmWebhookUrl) $('crm-webhook-url').value = data.crmWebhookUrl;
    if ($('gsheet-webhook-url') && data.gsheetWebhookUrl) $('gsheet-webhook-url').value = data.gsheetWebhookUrl;
    if (data.knowledgeBase && $('knowledge-base'))$('knowledge-base').value = data.knowledgeBase;
    if (data.keywordRoutes && $('keyword-routes'))$('keyword-routes').value = data.keywordRoutes;
    if (data.productCatalog && $('product-catalog'))$('product-catalog').value = data.productCatalog;
    // Restore saved industry mode BEFORE loading the custom prompt for that mode
    if (data.savedIndustryMode && $('industry-mode')) $('industry-mode').value = data.savedIndustryMode;
    const { customPrompts = {} } = await getStorage('customPrompts');
    const mode = $('industry-mode') ? $('industry-mode').value : 'travel';
    if ($('custom-prompt')) {
      if (customPrompts[mode]) {
        $('custom-prompt').value = customPrompts[mode];
      } else if (INDUSTRY_MODES[mode]) {
        $('custom-prompt').value = INDUSTRY_MODES[mode];
      }
    }
    // Restore vision engine toggle
    if ($('toggle-vision-engine')) $('toggle-vision-engine').checked = (data.visionEnabled !== undefined ? data.visionEnabled : data['toggle-vision-engine']) || false;
  }

  if ($('provider-select')) {
    $('provider-select').addEventListener('change', () => updateProviderFields(false));
  }

  if ($('model-select')) {
    $('model-select').addEventListener('change', (e) => {
      const selected = e.target.value;
      if (selected && $('model-name')) {
        $('model-name').value = selected;
        $('model-name').dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
  }

  if ($('model-name')) {
    $('model-name').addEventListener('input', (e) => {
      const val = (e.target.value || '').trim();
      const sel = $('model-select');
      if (sel) {
        let found = false;
        for (let i = 0; i < sel.options.length; i++) {
          if (sel.options[i].value === val) {
            sel.selectedIndex = i;
            found = true;
            break;
          }
        }
        if (!found) sel.value = '';
      }
    });
  }

  const industryModeEl = $('industry-mode');
  if (industryModeEl) {
    industryModeEl.addEventListener('change', async (e) => {
      await setStorage({ savedIndustryMode: e.target.value });
      const { customPrompts = {} } = await getStorage('customPrompts');
      if ($('custom-prompt')) {
        $('custom-prompt').value = customPrompts[e.target.value] || INDUSTRY_MODES[e.target.value] || '';
      }
    });
  }

  if ($('btn-load-sample-preset')) {
    $('btn-load-sample-preset').addEventListener('click', async () => {
      if ($('knowledge-base')) $('knowledge-base').value = DEFAULT_KNOWLEDGE_BASE;
      if ($('product-catalog')) $('product-catalog').value = DEFAULT_PRODUCT_CATALOG;
      if ($('keyword-routes')) $('keyword-routes').value = DEFAULT_KEYWORD_ROUTES;
      if ($('industry-mode')) $('industry-mode').value = 'custom';
      if ($('custom-prompt')) $('custom-prompt').value = INDUSTRY_MODES.custom;

      const rules = DEFAULT_KEYWORD_ROUTES.split('\n').filter(l => l.includes('->')).map(l => {
        const parts = l.split('->');
        return { keyword: parts[0].trim(), mode: parts[1].trim() };
      });

      await setStorage({
        knowledgeBase: DEFAULT_KNOWLEDGE_BASE,
        productCatalog: DEFAULT_PRODUCT_CATALOG,
        keywordRoutes: DEFAULT_KEYWORD_ROUTES,
        keywordRoutesParsed: rules,
        savedIndustryMode: 'custom'
      });
      toast('Sample presets loaded! Customize the placeholders with your company details.', 'success');
    });
  }

  if ($('btn-save-settings')) {$('btn-save-settings').addEventListener('click', async () => {
      const info = getProviderInfo();
      const llmTimeoutVal = $('llm-timeout') ? $('llm-timeout').value : '180';
      await setStorage({ providerInfo: info, llmTimeout: llmTimeoutVal });
      toast('Settings saved!', 'success');
      refreshDashboard();
    });
  }

  if ($('btn-test-conn')) {$('btn-test-conn').addEventListener('click', async () => {
      const btn = $('btn-test-conn');
      btn.innerText = '⚡ Testing...'; btn.disabled = true;
      updateBadge('Testing...');
      try {
        const info = getProviderInfo();
        const res = await sendToBackground({ action: 'testConnection', providerInfo: info });
        const status = res.status === 'success' ? 'Connected' : (res.error || 'Error');
        info.status = status;
        await setStorage({ providerInfo: info });
        updateBadge(status);
        if (res.status === 'success') {
          // --- MODEL CAPABILITIES SCANNER ---
          const capText = $('cap-text');
          const capRag = $('cap-rag');
          const capVision = $('cap-vision');
          const capStatus = $('model-badge-status');
          const modelName = info.model || '';

          if (capText && capRag && capVision && capStatus) {
            capStatus.innerText = 'Sync Complete ✓';
            capStatus.style.background = 'var(--accent)';
            capStatus.style.color = 'white';

            // Text + RAG always active on any connected model
            [capText, capRag].forEach(cap => {
              cap.style.borderColor = 'var(--accent)';
              cap.style.color = 'var(--accent)';
              cap.style.background = 'var(--accent-light)';
            });

            // Vision: detect by known model name patterns
            const modelNameLow = modelName.toLowerCase();
            const isVision = modelNameLow.includes('vision') ||
                             modelNameLow.includes('llava') ||
                             modelNameLow.includes('paligemma') ||
                             modelNameLow.includes('pixtral') ||
                             modelNameLow.includes('moondream') ||
                             modelNameLow.includes('neva') ||
                             modelNameLow.includes('qwen2-vl') ||
                             modelNameLow.includes('gpt-4') ||
                             modelNameLow.includes('claude-3') ||
                             modelNameLow.includes('gemini');

            if (isVision) {
              capVision.style.borderColor = '#8b5cf6';
              capVision.style.color = '#7c3aed';
              capVision.style.background = '#ede9fe';
            } else {
              capVision.style.borderColor = '#cbd5e1';
              capVision.style.color = '#94a3b8';
              capVision.style.background = 'transparent';
            }

            // Auto-enable vision toggle if model supports it
            if (isVision && $('toggle-vision-engine') && !$('toggle-vision-engine').checked) {
              $('toggle-vision-engine').checked = true;
              await setStorage({ visionEnabled: true });
            }
          }
        } else {
          toast('Test Failed: ' + (res.error || 'Unknown error'), 'error');
        }
      } catch (e) {
        updateBadge('Unreachable');
        toast('Test Failed: ' + e.message, 'error');
      } finally { 
        btn.innerText = 'Test Connection'; btn.disabled = false; refreshDashboard(); 
      }
    });
  }

  if ($('btn-refresh-models')) {$('btn-refresh-models').addEventListener('click', async () => {
      const btn = $('btn-refresh-models');
      btn.innerText = '⟳ Loading...'; btn.disabled = true;
      try {
        const res = await sendToBackground({ action: 'refreshModels', providerInfo: getProviderInfo() });
        const sel = $('model-select');
        if (res.status === 'success' && res.data.length && sel) {
          sel.innerHTML = '<option value="">-- Select a model --</option>';
          res.data.forEach(m => {
            const opt = document.createElement('option');
            opt.value = m; opt.innerText = m;
            sel.appendChild(opt);
          });
        } else {
          toast(res.error || 'No models returned.', 'warning');
        }
      } catch (e) { toast('Error: ' + e.message, 'error'); }
      finally { btn.innerText = '⟳ Fetch Models'; btn.disabled = false; }
    });
  }

  if ($('btn-save-kb')) {$('btn-save-kb').addEventListener('click', async () => {
      await setStorage({ knowledgeBase: $('knowledge-base') ?$('knowledge-base').value : '' });
      const btn = $('btn-save-kb');
      const orig = btn.innerText; btn.innerText = '✓ Saved';
      setTimeout(() => btn.innerText = orig, 2000);
    });
  }

  if ($('btn-save-catalog')) {
    $('btn-save-catalog').addEventListener('click', async () => {
      await setStorage({ productCatalog: $('product-catalog') ? $('product-catalog').value : '' });
      const btn = $('btn-save-catalog');
      const orig = btn.innerText; btn.innerText = '✓ Saved';
      setTimeout(() => btn.innerText = orig, 2000);
    });
  }

  if ($('btn-save-routes')) {
    $('btn-save-routes').addEventListener('click', async () => {
      const text = $('keyword-routes') ? $('keyword-routes').value : '';
      const rules = text.split('\n')
        .map(l => l.trim())
        .filter(l => l && l.includes('->'))
        .map(l => {
          const parts = l.split('->');
          const kw = parts[0] ? parts[0].trim() : '';
          const mode = parts[1] ? parts[1].trim() : '';
          return (kw && mode) ? { keyword: kw, mode } : null;
        })
        .filter(Boolean);
      await setStorage({ keywordRoutes: text, keywordRoutesParsed: rules });
      const btn = $('btn-save-routes');
      const orig = btn.innerText; btn.innerText = '✓ Saved';
      setTimeout(() => btn.innerText = orig, 2000);
    });
  }

  if ($('btn-save-custom-prompt')) {
    $('btn-save-custom-prompt').addEventListener('click', async () => {
      const val = $('custom-prompt') ? $('custom-prompt').value : '';
      const mode = $('industry-mode') ? $('industry-mode').value : 'custom';
      const { customPrompts = {} } = await getStorage('customPrompts');
      customPrompts[mode] = val;
      await setStorage({ customPrompts, savedIndustryMode: mode });
      toast('Custom prompt saved!', 'success');
    });
  }

  // ─── Context Window & Token Budget Controls ──────────────
  async function loadContextWindowSettings() {
    const { maxHistoryMessages = 30, maxCharacterBudget = 15000, maxOutputTokens = 512 } = await getStorage(['maxHistoryMessages', 'maxCharacterBudget', 'maxOutputTokens']);
    if ($('context-max-history')) $('context-max-history').value = maxHistoryMessages;
    if ($('context-max-chars')) $('context-max-chars').value = maxCharacterBudget;
    if ($('context-max-output-tokens')) $('context-max-output-tokens').value = maxOutputTokens;
    updateBudgetEstimateBadge();
  }

  function updateBudgetEstimateBadge() {
    const chars = $('context-max-chars') ? parseInt($('context-max-chars').value, 10) || 15000 : 15000;
    const estTokens = Math.round(chars / 4);
    const pct = Math.min(Math.round((estTokens / 8192) * 100), 100);
    if ($('budget-estimate-badge')) {
      $('budget-estimate-badge').innerText = `~${estTokens.toLocaleString()} tokens (~${pct}% of 8K context)`;
    }
  }

  if ($('btn-save-context-settings')) {
    $('btn-save-context-settings').addEventListener('click', async () => {
      const maxHistoryMessages = parseInt($('context-max-history').value, 10) || 30;
      const maxCharacterBudget = parseInt($('context-max-chars').value, 10) || 15000;
      const maxOutputTokens = parseInt($('context-max-output-tokens').value, 10) || 512;
      await setStorage({ maxHistoryMessages, maxCharacterBudget, maxOutputTokens });
      toast('Context window limits saved!', 'success');
      updateBudgetEstimateBadge();
    });
  }

  ['context-max-history', 'context-max-chars', 'context-max-output-tokens'].forEach(id => {
    if ($(id)) $(id).addEventListener('input', updateBudgetEstimateBadge);
  });

  // ═══════════════════════════════════════════════════════
  //  4. CHAT & AUTO REPLY
  // ═══════════════════════════════════════════════════════
  let currentChatContext = null;

  async function loadAutoReplySettings() {
    const { autoReplyEnabled = false, replyDelay = 5, autoTargetStrategy = 'unread', scrollDepth = 3 } = await getStorage(['autoReplyEnabled', 'replyDelay', 'autoTargetStrategy', 'scrollDepth']);
    
    if ($('auto-reply-toggle'))$('auto-reply-toggle').checked = autoReplyEnabled;
    if ($('reply-delay'))$('reply-delay').value = replyDelay;
    
    if ($('auto-target-strategy')) {
      $('auto-target-strategy').value = autoTargetStrategy;
      if ($('import-only-strategy-banner')) {
        $('import-only-strategy-banner').classList.toggle('hidden', autoTargetStrategy !== 'import_only');
      }
    }
    if ($('scroll-depth'))$('scroll-depth').value = scrollDepth;
  }

  const delayInput = $('reply-delay');
  if (delayInput) {
    delayInput.addEventListener('change', async (e) => {
      const val = parseInt(e.target.value, 10) || 5;
      await setStorage({ replyDelay: val });
    });
  }

  if ($('auto-reply-toggle')) {$('auto-reply-toggle').addEventListener('change', async (e) => {
      const delayVal = delayInput ? parseInt(delayInput.value, 10) : 5;
      const active = e.target.checked;
      await setStorage({ autoReplyEnabled: active, botEnabled: active, replyDelay: delayVal });
    });
  }

  const targetSelect = $('auto-target-strategy');
  if (targetSelect) {
    targetSelect.addEventListener('change', async (e) => {
      const strategy = e.target.value;
      await setStorage({ autoTargetStrategy: strategy });
      if ($('import-only-strategy-banner')) {
        $('import-only-strategy-banner').classList.toggle('hidden', strategy !== 'import_only');
      }
    });
  }

  const depthInput = $('scroll-depth');
  if (depthInput) {
      depthInput.addEventListener('change', async (e) => {
          await setStorage({ scrollDepth: parseInt(e.target.value, 10) });
      });
  }

  ['human-typing-toggle', 'business-hours-toggle', 'burst-protection-toggle', 'daily-limit-toggle', 'toggle-vision-engine'].forEach(id => {
    const el = $(id);
    if (el) {
      el.addEventListener('change', async (e) => {
        let update = {}; 
        update[id] = e.target.checked;
        if (id === 'toggle-vision-engine') {
          update['visionEnabled'] = e.target.checked;
        }
        await setStorage(update);
      });
    }
  });

  const btnExtr = $('btn-save-extraction');
  if (btnExtr) {
    btnExtr.addEventListener('click', async () => {
      await setStorage({ leadExtractionRules: $('lead-extraction-rules') ?$('lead-extraction-rules').value : '' });
      btnExtr.innerText = '✓ Saved'; setTimeout(() => btnExtr.innerText = 'Save Rules', 2000);
    });
  }

  // Add to initialization logic to restore saved values
  getStorage(['human-typing-toggle', 'business-hours-toggle', 'leadExtractionRules', 'burst-protection-toggle', 'daily-limit-toggle']).then(d => {
    if ($('human-typing-toggle') && d['human-typing-toggle'])$('human-typing-toggle').checked = true;
    if ($('business-hours-toggle') && d['business-hours-toggle'])$('business-hours-toggle').checked = true;
    if ($('lead-extraction-rules') && d.leadExtractionRules)$('lead-extraction-rules').value = d.leadExtractionRules;
    if ($('burst-protection-toggle'))$('burst-protection-toggle').checked = d['burst-protection-toggle'] !== false; // Default true
    if ($('daily-limit-toggle'))$('daily-limit-toggle').checked = d['daily-limit-toggle'] !== false; // Default true
  });

  if ($('btn-load-chat')) {$('btn-load-chat').addEventListener('click', async () => {
      try {
        const res = await sendToContent({ action: 'getChatContext' });
        if (res && res.status === 'success') {
          currentChatContext = res.data;
          if ($('chat-status'))$('chat-status').innerText = `Chat: ${currentChatContext.chatName}`;
          if ($('chat-badge'))$('chat-badge').innerText = `${currentChatContext.messages.length} msgs`;
          detectLead(currentChatContext);
        } else {
          if ($('chat-status'))$('chat-status').innerText = 'Could not load chat. Open a conversation in WhatsApp.';
        }
      } catch (err) {
        if ($('chat-status'))$('chat-status').innerText = 'Error: ' + err.message;
      }
    });
  }

  if ($('btn-generate')) {$('btn-generate').addEventListener('click', async () => {
      if (!currentChatContext) { toast('Load a chat first.', 'warning'); return; }
      const { providerInfo } = await getStorage('providerInfo');
      if (!providerInfo || !providerInfo.model) { toast('Configure API in Settings first.', 'warning'); return; }

      const btn = $('btn-generate');
      btn.innerText = '⏳ Generating...'; btn.disabled = true;
      try {
        const mode = $('industry-mode') ?$('industry-mode').value : 'custom';
        const res = await sendToBackground({
          action: 'generateReply', chatContext: currentChatContext, providerInfo, industryMode: mode
        });
        if (res.status === 'success' && $('reply-draft')) {$('reply-draft').value = res.data;
        } else { toast('Error: ' + res.error, 'error'); }
      } catch (e) { toast('Error: ' + e.message, 'error'); }
      finally { btn.innerText = 'Generate Draft'; btn.disabled = false; }
    });
  }

  if ($('btn-copy-reply')) {$('btn-copy-reply').addEventListener('click', async () => {
          const text = $('reply-draft') ?$('reply-draft').value.trim() : '';
          
          if (!text) { 
              toast('No draft available to copy!', 'warning'); 
              return; 
          }
          
          try {
              // Write to the system clipboard
              await navigator.clipboard.writeText(text);
              
              // Visual Polish: Success State
              const btn = $('btn-copy-reply');
              const origText = btn.innerText;
              
              btn.innerText = '✓ Copied!';
              btn.style.background = 'var(--success)';
              btn.style.color = 'white';
              btn.style.borderColor = 'var(--success)';
              
              // Revert back to normal after 2 seconds
              setTimeout(() => {
                  btn.innerText = origText;
                  btn.style.background = '';
                  btn.style.color = '';
                  btn.style.borderColor = '';
              }, 2000);
          } catch (e) {
              toast('Failed to copy text: ' + e.message, 'error');
          }
      });
  }

  if ($('btn-insert-reply')) {$('btn-insert-reply').addEventListener('click', async () => {
      const text = $('reply-draft') ?$('reply-draft').value.trim() : '';
      if (!text) return;
      try {
        await sendToContent({ action: 'insertReplyDraft', text });
      } catch (e) { toast('Insert Error: ' + e.message, 'error'); }
    });
  }

  if ($('btn-schedule-followup')) {$('btn-schedule-followup').addEventListener('click', async () => {
      if (!currentChatContext) { toast('Load a chat first.', 'warning'); return; }
      const delayHours = $('followup-delay') ? parseInt($('followup-delay').value, 10) : 24;
      const maxFollowups = $('max-followups') ? parseInt($('max-followups').value, 10) : 3;
      const { providerInfo } = await getStorage('providerInfo');
      const mode = $('industry-mode') ?$('industry-mode').value : 'custom';
      
      try {
        await sendToBackground({ action: 'scheduleFollowUp', chatName: currentChatContext.chatName, chatContext: currentChatContext, providerInfo, delayHours, maxFollowups, industryMode: mode });
        toast(`Follow-up scheduled in ${delayHours} hours.`, 'success');
        loadFollowUpJobs();
      } catch (e) { toast('Error: ' + e.message, 'error'); }
    });
  }

  async function loadFollowUpJobs() {
    const container = $('followup-jobs-list');
    if (!container) return;
    const { followUpJobs = {} } = await getStorage('followUpJobs');
    const entries = Object.entries(followUpJobs).sort((a, b) => (b[1].scheduledFor || 0) - (a[1].scheduledFor || 0));
    if (entries.length === 0) {
      container.innerHTML = '<div style="font-size:11px; color:var(--text-muted);">No follow-up drafts scheduled yet. Load an active chat above and click Schedule.</div>';
      return;
    }
    container.innerHTML = '';
    entries.slice(0, 10).forEach(([alarmKey, job]) => {
      const card = document.createElement('div');
      card.style.cssText = 'padding:10px 12px; border-radius:8px; border:1px solid var(--border); background:var(--bg-body); font-size:12px;';
      const badgeColor = job.status === 'ready' ? '#15803d' : (job.status === 'error' ? '#b91c1c' : '#2563eb');
      const badgeBg = job.status === 'ready' ? '#dcfce7' : (job.status === 'error' ? '#fee2e2' : '#dbeafe');
      const whenStr = job.scheduledFor ? new Date(job.scheduledFor).toLocaleString('en-IN') : '';
      card.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <strong>${escapeHTML(job.chatName || 'Contact')}</strong>
          <span style="font-size:10px; padding:2px 8px; border-radius:12px; background:${badgeBg}; color:${badgeColor}; font-weight:700; text-transform:uppercase;">${escapeHTML(job.status || 'pending')}</span>
        </div>
        <div style="font-size:10px; color:var(--text-muted); margin-top:2px;">Due: ${escapeHTML(whenStr)}</div>
        ${job.draft ? `<div style="margin-top:6px; padding:6px 8px; background:var(--bg-card); border-radius:6px; white-space:pre-wrap; font-size:11px;">${escapeHTML(job.draft)}</div>` : ''}
        ${job.error ? `<div style="margin-top:4px; color:var(--danger); font-size:11px;">${escapeHTML(job.error)}</div>` : ''}
        <div style="display:flex; gap:6px; margin-top:8px;">
          ${job.draft ? '<button class="btn-fu-insert btn-primary" style="width:auto; padding:4px 10px; font-size:10px;">Insert to Chat</button><button class="btn-fu-copy btn-secondary" style="width:auto; padding:4px 10px; font-size:10px;">Copy</button>' : ''}
          <button class="btn-fu-del btn-danger" style="width:auto; padding:4px 10px; font-size:10px; margin-left:auto;">Remove</button>
        </div>
      `;
      if (job.draft) {
        card.querySelector('.btn-fu-insert').addEventListener('click', async () => {
          try {
            await sendToContent({ action: 'insertReplyDraft', text: job.draft });
            toast('Follow-up draft inserted into WhatsApp!', 'success');
          } catch (e) { toast(e.message, 'warning'); }
        });
        card.querySelector('.btn-fu-copy').addEventListener('click', () => {
          navigator.clipboard.writeText(job.draft);
          toast('Follow-up draft copied!', 'success');
        });
      }
      card.querySelector('.btn-fu-del').addEventListener('click', async () => {
        const { followUpJobs: latest = {} } = await getStorage('followUpJobs');
        delete latest[alarmKey];
        await setStorage({ followUpJobs: latest });
        loadFollowUpJobs();
      });
      container.appendChild(card);
    });
  }

  // ═══════════════════════════════════════════════════════
  //  5. CRM & LEADS
  // ═══════════════════════════════════════════════════════
  let currentLeadSearchQuery = '';
  let currentLeadRenderLimit = 100;

  const LEAD_STATUS_STYLES = {
    'Closed Won':      { bg: '#dcfce7', color: '#15803d', border: '#86efac' },
    'Qualified':       { bg: '#fffbeb', color: '#d97706', border: '#fde68a' },
    'Booking Pending': { bg: '#eff6ff', color: '#2563eb', border: '#bfdbfe' },
    'Warm':            { bg: '#fff7ed', color: '#ea580c', border: '#fed7aa' },
    'Cold':            { bg: '#f0f9ff', color: '#0284c7', border: '#bae6fd' },
    'New':             { bg: '#e8f5f0', color: 'var(--accent)', border: 'transparent' },
    'Captured':        { bg: '#e8f5f0', color: 'var(--accent)', border: 'transparent' },
  };

  async function loadLeads() {
    const { leads = [] } = await getStorage('leads');
    const tbody = document.querySelector('#leads-table tbody');
    if(!tbody) return;
    tbody.innerHTML = '';

    // Update lead count badge
    const badge = document.getElementById('lead-count-badge');
    if (badge) badge.innerText = leads.length;

    // Apply filter — BUG 6 FIX: Map all 4 AI-generated CRM stages to correct buckets
    let filtered = leads.filter(lead => {
      if (currentLeadFilter === 'qualified') return lead.status === 'Qualified' || lead.status === 'Booking Pending' || (lead.score && parseInt(lead.score) >= 75);
      if (currentLeadFilter === 'new') return lead.status === 'New' || lead.status === 'Captured' || lead.status === 'Cold' || lead.status === 'Warm';
      return true;
    });

    // Apply search query
    if (currentLeadSearchQuery) {
      const q = currentLeadSearchQuery.toLowerCase();
      filtered = filtered.filter(l =>
        (l.customerName || l.chatName || '').toLowerCase().includes(q) ||
        (l.contactInfo || '').toLowerCase().includes(q) ||
        (l.extractedInfo || l.requirement || '').toLowerCase().includes(q)
      );
    }

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding: 40px; color:var(--text-muted); font-size:13px;">🔍 No leads match your search or filter. Try a different term.</td></tr>`;
      return;
    }

    const displayLeads = filtered.slice(0, currentLeadRenderLimit);
    const frag = document.createDocumentFragment();

    displayLeads.forEach((lead) => {
      let contactDisplay = 'Hidden by WhatsApp';
      if (typeof lead.contactInfo === 'object' && lead.contactInfo && lead.contactInfo.status) {
          contactDisplay = lead.contactInfo.status;
      } else if (typeof lead.contactInfo === 'string' && lead.contactInfo.trim()) {
          contactDisplay = lead.contactInfo;
      }

      const style = LEAD_STATUS_STYLES[lead.status] || { bg: '#f1f5f9', color: 'var(--text-muted)', border: 'transparent' };
      const customerNameEsc = escapeHTML(lead.customerName || lead.chatName || 'Unknown');
      const contactDisplayEsc = escapeHTML(contactDisplay);
      const extractedEsc = escapeHTML(lead.extractedInfo || lead.requirement || 'N/A');
      const repliesCountEsc = escapeHTML(lead.repliesCount || '—');
      const statusEsc = escapeHTML(lead.status || 'Captured');
      const safeChatName = escapeHTML(lead.chatName || '');

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td style="font-weight:600; color:var(--text-main); font-size:13px;">${customerNameEsc}</td>
        <td style="color:var(--text-muted); font-size:12px;">${contactDisplayEsc}</td>
        <td style="font-size:12px; color:var(--text-main); max-width:200px;">
          <div style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${extractedEsc}">${extractedEsc}</div>
        </td>
        <td style="text-align:center; font-size:12px; color:var(--text-muted);">${repliesCountEsc}</td>
        <td>
          <span style="background:${style.bg}; color:${style.color}; padding:4px 10px; border-radius:20px; font-size:11px; font-weight:700; border:1px solid ${style.border};">${statusEsc}</span>
        </td>
        <td>
          <button data-chat-name="${safeChatName}" class="btn-delete-lead" title="Click twice to delete" style="background:none; border:1px solid var(--border); color:var(--text-muted); border-radius:6px; padding:4px 8px; cursor:pointer; font-size:12px; transition:0.2s;">🗑</button>
        </td>
      `;
      frag.appendChild(tr);
    });

    if (filtered.length > displayLeads.length) {
      const moreTr = document.createElement('tr');
      moreTr.innerHTML = `
        <td colspan="6" style="text-align:center; padding:12px; background:var(--bg-body); font-size:12px; color:var(--text-muted);">
          Showing <strong>${displayLeads.length}</strong> of <strong>${filtered.length}</strong> leads
          <button class="btn-secondary btn-leads-more" style="margin-left:10px; padding:4px 10px; font-size:11px; width:auto;">Show +100 More</button>
          <button class="btn-secondary btn-leads-all" style="margin-left:6px; padding:4px 10px; font-size:11px; width:auto;">Show All (${filtered.length})</button>
        </td>
      `;
      frag.appendChild(moreTr);
    }

    tbody.appendChild(frag);

    // Single delegated listener on tbody (prevents thousands of inline row closures)
    if (!tbody.dataset.delegated) {
      tbody.dataset.delegated = '1';
      tbody.addEventListener('click', async (e) => {
        const moreBtn = e.target.closest('.btn-leads-more');
        if (moreBtn) {
          currentLeadRenderLimit += 100;
          loadLeads();
          return;
        }
        const allBtn = e.target.closest('.btn-leads-all');
        if (allBtn) {
          currentLeadRenderLimit = Number.MAX_SAFE_INTEGER;
          loadLeads();
          return;
        }
        const target = e.target.closest('.btn-delete-lead');
        if (!target) return;

        if (target.dataset.confirm === 'pending') {
          const chatName = target.getAttribute('data-chat-name');
          const { leads: current = [] } = await getStorage('leads');
          const newLeads = current.filter(l => l.chatName !== chatName);
          await setStorage({ leads: newLeads });
          toast('Lead deleted.', 'info');
          loadLeads();
          refreshDashboard();
        } else {
          target.dataset.confirm = 'pending';
          target.innerText = 'Delete?';
          target.style.background = '#fee2e2';
          target.style.borderColor = 'var(--danger)';
          target.style.color = 'var(--danger)';
          setTimeout(() => {
            if (target.dataset.confirm === 'pending') {
              target.innerText = '🗑';
              target.style.background = 'none';
              target.style.borderColor = 'var(--border)';
              target.style.color = 'var(--text-muted)';
              delete target.dataset.confirm;
            }
          }, 2500);
        }
      });
    }
  }

  // Wire debounced lead search
  const leadSearch = document.getElementById('lead-search');
  let _leadSearchTimer = null;
  if (leadSearch) {
    leadSearch.addEventListener('input', (e) => {
      currentLeadSearchQuery = e.target.value.trim();
      currentLeadRenderLimit = 100;
      if (_leadSearchTimer) clearTimeout(_leadSearchTimer);
      _leadSearchTimer = setTimeout(loadLeads, 150);
    });
  }

  // Bind the Filter Buttons
  document.querySelectorAll('.btn-filter').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const targetBtn = e.currentTarget;
      // Reset all buttons to inactive styling
      document.querySelectorAll('.btn-filter').forEach(b => {
        b.style.background = 'var(--bg-card)';
        b.style.color = 'var(--text-muted)';
        b.style.borderColor = 'var(--border)';
        b.style.fontWeight = '600';
      });
      
      // Highlight the clicked button
      targetBtn.style.background = 'var(--accent-light)';
      targetBtn.style.color = 'var(--accent)';
      targetBtn.style.borderColor = 'var(--accent)';
      targetBtn.style.fontWeight = '700';

      // Update state and re-render
      currentLeadFilter = targetBtn.getAttribute('data-filter');
      currentLeadRenderLimit = 100;
      loadLeads();
    });
  });

  function detectLead(chatContext) {
    const allText = chatContext.messages.map(m => m.text.toLowerCase()).join(' ');
    const repliesCount = chatContext.messages.filter(m => m.isFromMe).length;
    
    const keywords = ['price', 'cost', 'buy', 'book', 'appointment', 'service', 'help', 'quote', 'interested', 'available', 'schedule', 'consultation'];
    const matchedKeywords = keywords.filter(kw => allText.includes(kw));
    
    if (matchedKeywords.length > 0) {
      const score = Math.min(matchedKeywords.length * 25, 100); 
      const mode = $('industry-mode') ?$('industry-mode').value : 'custom';
      saveLead({
        chatName: chatContext.chatName,
        customerName: chatContext.chatName,
        contactInfo: chatContext.contactInfo || '',
        requirement: `Intent: ${matchedKeywords.join(', ')}`,
        repliesCount: repliesCount,
        score: score + '%',
        status: score >= 75 ? 'Qualified' : 'New', 
        industry: mode,
        date: new Date().toISOString()
      });
    }
  }

  async function saveLead(data) {
    const { leads = [], crmWebhookUrl = '', gsheetWebhookUrl = '', antiDuplicateNumbers } = await getStorage(['leads', 'crmWebhookUrl', 'gsheetWebhookUrl', 'antiDuplicateNumbers']);
    const useAntiDup = antiDuplicateNumbers !== false;
    const { index: existingIndex, matchedBy } = findDuplicateLeadIndex(leads, data);

    const normPhone = getLeadPhone(data);
    const enrichedData = normPhone ? { ...data, normalizedPhone: normPhone } : data;

    if (existingIndex !== -1) {
        leads[existingIndex] = mergeLeadRecord(leads[existingIndex], enrichedData);
    } else {
        leads.push(enrichedData);
    }
    
    await setStorage({ leads });
    loadLeads();
    refreshDashboard();

    // If number already existed and anti-duplication is ON, skip duplicate webhook push
    if (useAntiDup && existingIndex !== -1 && matchedBy === 'phone') {
      return;
    }

    const pushPayload = { ...enrichedData, antiDuplicate: useAntiDup ? 'skip' : 'upsert' };

    // CONTINUOUS SYNC: Push to CRMs
    if (crmWebhookUrl && crmWebhookUrl.startsWith('http')) {
        try {
            fetch(crmWebhookUrl, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pushPayload)
            }).catch(e => console.warn('Webhook failed silently'));
        } catch(e) {}
    }

    if (gsheetWebhookUrl && gsheetWebhookUrl.startsWith('http')) {
        try {
            fetch(gsheetWebhookUrl, {
                method: 'POST', body: JSON.stringify(pushPayload)
            }).catch(e => console.warn('GSheet Sync failed', e));
        } catch(e) {}
    }
  }

  if ($('btn-save-webhook')) {$('btn-save-webhook').addEventListener('click', async () => {
      await setStorage({ crmWebhookUrl: $('crm-webhook-url') ?$('crm-webhook-url').value.trim() : '' });
      const btn = $('btn-save-webhook');
      const orig = btn.innerText; btn.innerText = '✓ Saved';
      setTimeout(() => btn.innerText = orig, 2000);
    });
  }

  // Google Sheets UI Listeners
  const btnSaveGsheet = $('btn-save-gsheet');
  const gsheetUrlInput = $('gsheet-webhook-url');
  
  if (btnSaveGsheet) {
      btnSaveGsheet.addEventListener('click', async () => {
          const url = gsheetUrlInput ? gsheetUrlInput.value.trim() : '';
          await setStorage({ gsheetWebhookUrl: url });
          const orig = btnSaveGsheet.innerText;
          btnSaveGsheet.innerText = '✓ Saved Link';
          setTimeout(() => btnSaveGsheet.innerText = orig, 2000);
      });
  }

  const btnTestGsheet = $('btn-test-gsheet');
  if (btnTestGsheet) {
      btnTestGsheet.addEventListener('click', async () => {
          const url = $('gsheet-webhook-url') ?$('gsheet-webhook-url').value.trim() : '';
          if (!url) { toast('Please paste a Web App URL first.', 'warning'); return; }
          
          btnTestGsheet.innerText = 'Sending...';
          btnTestGsheet.disabled = true;
          
          const randomId = Math.floor(1000 + Math.random() * 9000);
          const testLead = {
              chatName: 'TEST_USER_' + randomId,
              customerName: 'John Doe (Test ' + randomId + ')',
              contactInfo: '+91 98765 ' + randomId + '0',
              phoneNumber: '+91 98765 ' + randomId + '0',
              extractedInfo: 'Destination: Kashmir, Budget: ₹15,000, Special: 100% Pure Veg',
              lastMessage: 'Testing the continuous sync pipeline properties.',
              repliesCount: 3,
              status: 'Qualified',
              industry: $('industry-mode') ?$('industry-mode').value : 'custom',
              lastChatTime: 'Today',
              sentiment: 'Positive',
              intent: 'Booking',
              messageCount: 4,
              date: new Date().toISOString()
          };

          try {
              const response = await fetch(url, {
                  method: 'POST',
                  headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                  body: JSON.stringify(testLead)
              });
              const bodyText = await response.text().catch(() => '');
              const isLoginRedirect = response.url.includes('accounts.google.com') || /^\s*<!doctype\s+html|^\s*<html/i.test(bodyText);
              if (response.ok && !isLoginRedirect) {
                  btnTestGsheet.innerText = '✓ Success!';
                  btnTestGsheet.style.background = 'var(--success)';
                  btnTestGsheet.style.color = 'white';
                  toast('Google Sheet sync test succeeded!', 'success');
              } else if (isLoginRedirect) {
                  btnTestGsheet.innerText = '❌ Auth Error';
                  toast('Apps Script returned login page. Redeploy with "Who has access: Anyone".', 'error');
              } else {
                  btnTestGsheet.innerText = '❌ Failed';
                  toast('Sheet returned HTTP ' + response.status, 'error');
              }
          } catch (e) {
              btnTestGsheet.innerText = '❌ Error';
              toast('Network Error: Ensure your URL is correct.', 'error');
          }
          
          setTimeout(() => {
              btnTestGsheet.innerText = 'Test Sync';
              btnTestGsheet.disabled = false;
              btnTestGsheet.style.background = '';
              btnTestGsheet.style.color = '';
          }, 3000);
      });
  }

  // Push all local CRM leads to Google Sheet on demand
  const btnSyncAllGsheet = $('btn-sync-all-gsheet');
  if (btnSyncAllGsheet) {
    btnSyncAllGsheet.addEventListener('click', async () => {
      const url = $('gsheet-webhook-url') ? $('gsheet-webhook-url').value.trim() : '';
      if (!url) { toast('Paste and save your Google Sheet Web App URL first.', 'warning'); return; }
      await setStorage({ gsheetWebhookUrl: url });
      btnSyncAllGsheet.disabled = true;
      btnSyncAllGsheet.innerText = '⏳ Pushing Leads...';
      try {
        const res = await sendToBackground({ action: 'syncAllLeadsToGoogleSheet', url });
        if (res && res.status === 'success') {
          if (res.total === 0) {
            toast('No local leads to push yet. Start Import-Only Crawl first!', 'info');
          } else {
            const dedupNote = res.dedupedLocal ? ` (${res.dedupedLocal} duplicate removed)` : '';
            toast(`Pushed ${res.synced}/${res.total} unique leads to Google Sheet!${dedupNote}${res.failed ? ` (${res.failed} failed: ${res.lastError})` : ''}`, res.failed ? 'warning' : 'success');
          }
        } else {
          toast('Push failed: ' + (res?.error || 'Unknown error'), 'error');
        }
      } catch (e) {
        toast('Push error: ' + e.message, 'error');
      } finally {
        btnSyncAllGsheet.disabled = false;
        btnSyncAllGsheet.innerText = '📤 Push All Existing Leads';
      }
    });
  }

  // ── Import-Only WhatsApp Crawler Controller ──
  let _cachedCrawlState = { importCrawlEnabled: false, importCrawlerStats: {}, importCrawledKeysCount: 0 };

  async function loadImportCrawlerSettingsAndStats() {
    const data = await getStorage([
      'importCrawlEnabled', 'importCrawlFilter', 'importDeepPhoneLookup',
      'importUseAiExtract', 'importCrawlDelay', 'importIncludeGroups',
      'importCrawlMaxChats', 'importCrawledKeys', 'importCrawlerStats', 'antiDuplicateNumbers'
    ]);
    if ($('import-crawl-filter')) $('import-crawl-filter').value = data.importCrawlFilter || 'all';
    if ($('import-crawl-delay')) $('import-crawl-delay').value = data.importCrawlDelay !== undefined ? data.importCrawlDelay : 2;
    if ($('import-crawl-max')) $('import-crawl-max').value = data.importCrawlMaxChats !== undefined ? data.importCrawlMaxChats : 0;
    if ($('import-anti-duplicate-toggle')) $('import-anti-duplicate-toggle').checked = data.antiDuplicateNumbers !== false;
    if ($('import-deep-phone-toggle')) $('import-deep-phone-toggle').checked = data.importDeepPhoneLookup !== false;
    if ($('import-ai-extract-toggle')) $('import-ai-extract-toggle').checked = !!data.importUseAiExtract;
    if ($('import-include-groups-toggle')) $('import-include-groups-toggle').checked = !!data.importIncludeGroups;

    _cachedCrawlState = {
      importCrawlEnabled: !!data.importCrawlEnabled,
      importCrawlerStats: data.importCrawlerStats || {},
      importCrawledKeysCount: Array.isArray(data.importCrawledKeys) ? data.importCrawledKeys.length : 0
    };
    renderImportCrawlerStatsUI(_cachedCrawlState);
  }

  function renderImportCrawlerStatsUI(data) {
    const isRunning = !!data.importCrawlEnabled;
    const stats = data.importCrawlerStats || {};
    const cachedCount = typeof data.importCrawledKeysCount === 'number'
      ? data.importCrawledKeysCount
      : (Array.isArray(data.importCrawledKeys) ? data.importCrawledKeys.length : 0);

    if ($('import-stat-scanned')) $('import-stat-scanned').innerText = stats.scannedCount || 0;
    if ($('import-stat-synced')) $('import-stat-synced').innerText = stats.syncedCount || 0;
    if ($('import-stat-dupes')) $('import-stat-dupes').innerText = stats.duplicateCount || 0;
    if ($('import-stat-cached')) $('import-stat-cached').innerText = cachedCount;
    if ($('import-stat-current')) {
      $('import-stat-current').innerText = isRunning
        ? (stats.currentContact ? `Scanning: ${stats.currentContact} (${stats.lastPhone || ''})` : 'Crawling WhatsApp Web...')
        : (stats.status === 'completed' ? 'Completed ✓' : (stats.lastSheetError ? `Last Warn: ${stats.lastSheetError}` : 'Ready'));
    }

    const badge = $('import-crawl-status-badge');
    if (badge) {
      if (isRunning) {
        badge.innerText = 'Scanning...';
        badge.style.background = '#dbeafe';
        badge.style.color = '#1d4ed8';
      } else if (stats.status === 'completed') {
        badge.innerText = 'Completed ✓';
        badge.style.background = '#dcfce7';
        badge.style.color = '#15803d';
      } else {
        badge.innerText = 'Idle';
        badge.style.background = '#f1f5f9';
        badge.style.color = 'var(--text-muted)';
      }
    }

    if ($('btn-start-import-crawl')) $('btn-start-import-crawl').disabled = isRunning;
    if ($('btn-stop-import-crawl')) $('btn-stop-import-crawl').disabled = !isRunning;
  }

  loadImportCrawlerSettingsAndStats();

  [
    ['import-crawl-filter', 'importCrawlFilter', el => el.value],
    ['import-crawl-delay', 'importCrawlDelay', el => Math.max(1, parseInt(el.value, 10) || 2)],
    ['import-crawl-max', 'importCrawlMaxChats', el => Math.max(0, parseInt(el.value, 10) || 0)],
    ['import-anti-duplicate-toggle', 'antiDuplicateNumbers', el => !!el.checked],
    ['import-deep-phone-toggle', 'importDeepPhoneLookup', el => !!el.checked],
    ['import-ai-extract-toggle', 'importUseAiExtract', el => !!el.checked],
    ['import-include-groups-toggle', 'importIncludeGroups', el => !!el.checked]
  ].forEach(([id, key, getter]) => {
    const el = $(id);
    if (el) {
      el.addEventListener('change', async () => {
        await setStorage({ [key]: getter(el) });
      });
    }
  });

  if ($('btn-start-import-crawl')) {
    $('btn-start-import-crawl').addEventListener('click', async () => {
      const { gsheetWebhookUrl = '' } = await getStorage('gsheetWebhookUrl');
      const currentInputUrl = ($('gsheet-webhook-url')?.value || '').trim();
      const effectiveUrl = currentInputUrl || gsheetWebhookUrl;
      if (currentInputUrl && currentInputUrl !== gsheetWebhookUrl) {
        await setStorage({ gsheetWebhookUrl: currentInputUrl });
      }
      if (!effectiveUrl) {
        toast('Tip: No Google Sheet URL saved yet — saving contacts to Local CRM only.', 'warning');
      }

      const payload = {
        importCrawlEnabled: true,
        importCrawlFilter: $('import-crawl-filter')?.value || 'all',
        importCrawlDelay: Math.max(1, parseInt($('import-crawl-delay')?.value, 10) || 2),
        importCrawlMaxChats: Math.max(0, parseInt($('import-crawl-max')?.value, 10) || 0),
        antiDuplicateNumbers: $('import-anti-duplicate-toggle') ? $('import-anti-duplicate-toggle').checked : true,
        importDeepPhoneLookup: $('import-deep-phone-toggle') ? $('import-deep-phone-toggle').checked : true,
        importUseAiExtract: $('import-ai-extract-toggle') ? $('import-ai-extract-toggle').checked : false,
        importIncludeGroups: $('import-include-groups-toggle') ? $('import-include-groups-toggle').checked : false,
        importCrawlerStats: {
          scannedCount: 0,
          syncedCount: 0,
          failedCount: 0,
          duplicateCount: 0,
          status: 'running',
          running: true,
          currentContact: '',
          startedAt: new Date().toISOString()
        }
      };
      await setStorage(payload);
      loadImportCrawlerSettingsAndStats();
      toast('Import-Only Crawler started! Open WhatsApp Web tab to watch live scan.', 'success');
    });
  }

  if ($('btn-stop-import-crawl')) {
    $('btn-stop-import-crawl').addEventListener('click', async () => {
      const { importCrawlerStats = {} } = await getStorage('importCrawlerStats');
      await setStorage({
        importCrawlEnabled: false,
        importCrawlerStats: { ...importCrawlerStats, running: false, status: 'stopped' }
      });
      loadImportCrawlerSettingsAndStats();
      toast('Import-Only Crawler stopped.', 'info');
    });
  }

  if ($('btn-reset-import-cache')) {
    $('btn-reset-import-cache').addEventListener('click', async () => {
      await setStorage({
        importCrawledKeys: [],
        importCrawlerStats: { scannedCount: 0, syncedCount: 0, failedCount: 0, status: 'idle', running: false, currentContact: '' }
      });
      try { await sendToContent({ action: 'resetImportCrawlCache' }); } catch (_) {}
      loadImportCrawlerSettingsAndStats();
      toast('Scanned history cache cleared. Ready to re-crawl from top!', 'success');
    });
  }

  let _crawlUiTimer = null;
  let _leadsUiTimer = null;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.importCrawlEnabled || changes.importCrawlerStats || changes.importCrawledKeys) {
      if (changes.importCrawlEnabled) {
        _cachedCrawlState.importCrawlEnabled = !!changes.importCrawlEnabled.newValue;
      }
      if (changes.importCrawlerStats) {
        _cachedCrawlState.importCrawlerStats = changes.importCrawlerStats.newValue || {};
      }
      if (changes.importCrawledKeys) {
        _cachedCrawlState.importCrawledKeysCount = Array.isArray(changes.importCrawledKeys.newValue) ? changes.importCrawledKeys.newValue.length : 0;
      }
      if (_crawlUiTimer) clearTimeout(_crawlUiTimer);
      _crawlUiTimer = setTimeout(() => {
        _crawlUiTimer = null;
        renderImportCrawlerStatsUI(_cachedCrawlState);
      }, 180);
    }
    if (changes.leads) {
      if (Array.isArray(changes.leads.newValue) && $('lead-count-badge')) {
        $('lead-count-badge').innerText = changes.leads.newValue.length;
      }
      if (_leadsUiTimer) clearTimeout(_leadsUiTimer);
      _leadsUiTimer = setTimeout(() => {
        _leadsUiTimer = null;
        if (isTabVisible('tab-dashboard')) {
          refreshDashboard();
        } else {
          _dirtyTabs.add('tab-dashboard');
        }
        if (isTabVisible('tab-leads')) {
          const kb = $('leads-kanban-board');
          if (kb && !kb.classList.contains('hidden')) {
            getStorage('leads').then(({ leads: latest = [] }) => renderKanbanBoard(latest));
          } else {
            loadLeads();
          }
        } else {
          _dirtyTabs.add('tab-leads');
        }
      }, 400);
    }
    if (changes.followUpJobs) {
      loadFollowUpJobs();
    }
  });


  const btnCopyGsheet = $('btn-copy-gsheet-code');
  if (btnCopyGsheet) {
      btnCopyGsheet.addEventListener('click', () => {
          const codeBlock = $('gsheet-code-block');
          if (codeBlock) {
              navigator.clipboard.writeText(codeBlock.value);
              const orig = btnCopyGsheet.innerText;
              btnCopyGsheet.innerText = '✓ Copied!';
              setTimeout(() => btnCopyGsheet.innerText = orig, 2000);
          }
      });
  }

  // Load the saved Google Sheets URL on initialization
  getStorage('gsheetWebhookUrl').then(data => {
      if (data.gsheetWebhookUrl && gsheetUrlInput) {
          gsheetUrlInput.value = data.gsheetWebhookUrl;
      }
  });

  if ($('btn-dedupe-leads')) {
    $('btn-dedupe-leads').addEventListener('click', async () => {
      const { leads = [] } = await getStorage('leads');
      if (!leads.length) { toast('No leads in CRM to deduplicate.', 'info'); return; }
      const { leads: cleaned, removedCount } = deduplicateLeadsList(leads);
      if (removedCount === 0) {
        toast('✓ All numbers are already unique (0 duplicates found).', 'success');
        return;
      }
      await setStorage({ leads: cleaned });
      loadLeads();
      refreshDashboard();
      toast(`🧹 Removed ${removedCount} duplicate lead record(s) cleanly!`, 'success');
    });
  }

  if ($('btn-clear-leads')) {$('btn-clear-leads').addEventListener('click', async () => {
      const btn = $('btn-clear-leads');
      if (btn.dataset.confirm === 'pending') {
        await setStorage({ leads: [] });
        loadLeads();
        refreshDashboard();
        toast('All leads cleared.', 'info');
        btn.innerText = 'Clear Leads';
        delete btn.dataset.confirm;
      } else {
        btn.dataset.confirm = 'pending';
        btn.innerText = 'Click again to confirm';
        btn.style.background = 'var(--danger)';
        btn.style.color = 'white';
        setTimeout(() => { btn.innerText = 'Clear Leads'; btn.style.background = ''; btn.style.color = ''; delete btn.dataset.confirm; }, 3000);
      }
    });
  }

  // ── Kanban Pipeline Board View Switcher ──
  const btnViewTable = $('btn-view-table');
  const btnViewKanban = $('btn-view-kanban');
  const tableContainer = $('leads-table-container') || $('leads-table')?.parentElement;
  const kanbanContainer = $('leads-kanban-board');

  if (btnViewTable && btnViewKanban && tableContainer && kanbanContainer) {
    btnViewTable.addEventListener('click', () => {
      tableContainer.classList.remove('hidden');
      kanbanContainer.classList.add('hidden');
      btnViewTable.style.background = 'var(--accent)';
      btnViewTable.style.color = 'white';
      btnViewKanban.style.background = 'transparent';
      btnViewKanban.style.color = 'var(--text-muted)';
    });

    btnViewKanban.addEventListener('click', async () => {
      tableContainer.classList.add('hidden');
      kanbanContainer.classList.remove('hidden');
      btnViewKanban.style.background = 'var(--accent)';
      btnViewKanban.style.color = 'white';
      btnViewTable.style.background = 'transparent';
      btnViewTable.style.color = 'var(--text-muted)';
      const { leads = [] } = await getStorage('leads');
      renderKanbanBoard(leads);
    });
  }

  function resolveKanbanStage(lead) {
    const raw = String(lead.kanbanStage || lead.stage || lead.status || 'New Lead').trim();
    if (KANBAN_STAGES.includes(raw)) return raw;
    const lower = raw.toLowerCase();
    if (lower.includes('won') || lower === 'booked') return 'Closed Won';
    if (lower.includes('lost') || lower.includes('opt')) return 'Lost';
    if (lower.includes('proposal') || lower.includes('booking pending')) return 'Proposal Sent';
    if (lower.includes('qualified')) return 'Qualified';
    if (lower.includes('contact') || lower === 'replied' || lower === 'warm') return 'Contacted';
    return 'New Lead';
  }

  function renderKanbanBoard(leads = []) {
    if (!kanbanContainer) return;
    kanbanContainer.innerHTML = '';

    const stages = [
      { id: 'New Lead', label: '🆕 New Lead', color: '#10b981' },
      { id: 'Contacted', label: '📞 Contacted', color: '#3b82f6' },
      { id: 'Qualified', label: '🔥 Qualified', color: '#f59e0b' },
      { id: 'Proposal Sent', label: '📄 Proposal Sent', color: '#8b5cf6' },
      { id: 'Closed Won', label: '🎉 Closed Won', color: '#16a34a' },
      { id: 'Lost', label: '❌ Lost', color: '#ef4444' }
    ];

    stages.forEach(stage => {
      const stageLeads = leads.filter(l => resolveKanbanStage(l) === stage.id);
      const col = document.createElement('div');
      col.className = 'kanban-column';
      col.innerHTML = `
        <div class="kanban-column-header">
          <span>${stage.label}</span>
          <span style="background:${stage.color}20; color:${stage.color}; padding:2px 8px; border-radius:12px; font-size:11px;">${stageLeads.length}</span>
        </div>
        <div class="kanban-cards-wrapper" style="flex:1; overflow-y:auto; display:flex; flex-direction:column; gap:8px;">
          ${stageLeads.length === 0 ? '<div style="text-align:center; padding:20px; color:var(--text-muted); font-size:11px;">Empty stage</div>' : ''}
        </div>
      `;

      const cardWrapper = col.querySelector('.kanban-cards-wrapper');
      const MAX_KANBAN_PER_COL = 40;
      const displayStageLeads = stageLeads.slice(0, MAX_KANBAN_PER_COL);
      const cardFrag = document.createDocumentFragment();
      displayStageLeads.forEach(lead => {
        const card = document.createElement('div');
        card.className = 'kanban-card';
        const contact = typeof lead.contactInfo === 'string' ? lead.contactInfo : (lead.customerName || 'Unknown');
        const dealVal = lead.dealValue ? `₹${Number(lead.dealValue).toLocaleString('en-IN')}` : '₹0';
        const sentiment = lead.sentiment || 'Neutral';
        const sentColors = { Positive: '#10b981', Frustrated: '#ef4444', Urgent: '#f59e0b', Neutral: '#64748b' };

        card.innerHTML = `
          <div class="kanban-card-title">${escapeHTML(lead.customerName || lead.chatName || 'Lead')}</div>
          <div class="kanban-card-meta">${escapeHTML(contact)}</div>
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <span class="kanban-deal-val" style="font-weight:700; color:var(--accent); font-size:12px;">${dealVal}</span>
            <span style="font-size:10px; padding:2px 6px; border-radius:10px; background:${sentColors[sentiment] || '#64748b'}20; color:${sentColors[sentiment] || '#64748b'}; font-weight:600;">${escapeHTML(sentiment)}</span>
          </div>
          <div class="kanban-val-editor hidden" style="display:none; gap:4px; margin-bottom:8px; align-items:center;">
            <input type="number" class="kanban-val-input" value="${Number(lead.dealValue || 0)}" min="0" style="padding:4px 6px; font-size:11px; margin:0; flex:1;">
            <button class="btn-save-val btn-primary" style="width:auto; padding:4px 8px; font-size:10px;">OK</button>
          </div>
          <div class="kanban-card-actions">
            <button class="btn-advance-stage btn-secondary" style="flex:1;">➔ Next Stage</button>
            <button class="btn-edit-val btn-secondary" style="width:auto;" title="Edit Deal Value">₹</button>
          </div>
        `;

        card.querySelector('.btn-advance-stage').addEventListener('click', async () => {
          const currentIndex = stages.findIndex(s => s.id === resolveKanbanStage(lead));
          const nextStage = stages[(currentIndex + 1) % stages.length].id;
          await updateLeadStage(lead.chatName, nextStage);
          toast(`Moved ${lead.customerName || 'lead'} to ${nextStage}`, 'success');
          const { leads: updated = [] } = await getStorage('leads');
          renderKanbanBoard(updated);
          loadLeads();
          refreshDashboard();
        });

        card.querySelector('.btn-edit-val').addEventListener('click', () => {
          const editor = card.querySelector('.kanban-val-editor');
          const showing = editor.style.display === 'flex';
          editor.style.display = showing ? 'none' : 'flex';
          if (!showing) editor.querySelector('.kanban-val-input').focus();
        });

        card.querySelector('.btn-save-val').addEventListener('click', async () => {
          const raw = card.querySelector('.kanban-val-input').value;
          const val = parseFloat(raw) || 0;
          await updateLeadValue(lead.chatName, val);
          toast(`Updated deal value to ₹${val.toLocaleString('en-IN')}`, 'success');
          const { leads: updated = [] } = await getStorage('leads');
          renderKanbanBoard(updated);
          refreshDashboard();
        });

        cardFrag.appendChild(card);
      });
      if (stageLeads.length > MAX_KANBAN_PER_COL) {
        const overflowEl = document.createElement('div');
        overflowEl.style.cssText = 'text-align:center; padding:8px; font-size:11px; color:var(--text-muted);';
        overflowEl.innerText = `+${stageLeads.length - MAX_KANBAN_PER_COL} more (switch to Table View)`;
        cardFrag.appendChild(overflowEl);
      }
      cardWrapper.appendChild(cardFrag);

      kanbanContainer.appendChild(col);
    });
  }

  // ── Multi-Format Lead Exports ──
  if ($('btn-export-csv')) {
    $('btn-export-csv').addEventListener('click', async () => {
      const { leads = [] } = await getStorage('leads');
      if (!leads.length) { toast('No leads to export.', 'warning'); return; }
      const csv = exportLeadsToCSV_RFC(leads);
      downloadBlobFile(csv, `UTP_Leads_${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv;charset=utf-8;');
      toast('RFC 4180 CSV with Excel BOM downloaded.', 'success');
    });
  }

  if ($('btn-export-json')) {
    $('btn-export-json').addEventListener('click', async () => {
      const { leads = [] } = await getStorage('leads');
      if (!leads.length) { toast('No leads to export.', 'warning'); return; }
      const jsonStr = exportLeadsToJSON(leads);
      downloadBlobFile(jsonStr, `UTP_Leads_${new Date().toISOString().slice(0, 10)}.json`, 'application/json;charset=utf-8;');
      toast('CRM leads exported to JSON.', 'success');
    });
  }

  if ($('btn-export-html-report')) {
    $('btn-export-html-report').addEventListener('click', async () => {
      const { leads = [], stats = {} } = await getStorage(['leads', 'stats']);
      if (!leads.length) { toast('No leads available to generate report.', 'warning'); return; }
      const htmlMarkup = generateExecutiveHTMLReport(leads, stats);
      const blobUrl = URL.createObjectURL(new Blob([htmlMarkup], { type: 'text/html;charset=utf-8;' }));
      try {
        chrome.tabs.create({ url: blobUrl });
      } catch (_) {
        window.open(blobUrl, '_blank');
      }
      toast('Executive summary report opened in new tab.', 'success');
    });
  }

  // ── System State Backup & Disaster Recovery ──
  if ($('btn-export-backup')) {
    $('btn-export-backup').addEventListener('click', async () => {
      try {
        await exportFullBackup();
        toast('Complete system state backup downloaded.', 'success');
      } catch (e) {
        toast('Backup failed: ' + e.message, 'error');
      }
    });
  }

  if ($('input-restore-backup')) {
    $('input-restore-backup').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const json = JSON.parse(text);
        await importFullBackup(json);
        toast('System state restored successfully! Refreshing...', 'success');
        setTimeout(() => window.location.reload(), 1200);
      } catch (err) {
        toast('Failed to restore backup: ' + err.message, 'error');
      }
    });
  }

  // ── Enterprise Webhook Dispatcher ──
  async function loadWebhookSettings() {
    const { crmWebhookUrl = '', webhookActive = false } = await getStorage(['crmWebhookUrl', 'webhookActive']);
    if ($('engine-webhook-url')) $('engine-webhook-url').value = crmWebhookUrl;
    if ($('webhook-active-toggle')) $('webhook-active-toggle').checked = !!webhookActive;
  }
  loadWebhookSettings();

  if ($('btn-save-engine-webhook')) {
    $('btn-save-engine-webhook').addEventListener('click', async () => {
      const url = ($('engine-webhook-url')?.value || '').trim();
      const active = !!$('webhook-active-toggle')?.checked;
      await setStorage({ crmWebhookUrl: url, webhookActive: active });
      toast('Webhook settings saved.', 'success');
    });
  }

  if ($('btn-test-engine-webhook')) {
    $('btn-test-engine-webhook').addEventListener('click', async () => {
      const url = ($('engine-webhook-url')?.value || '').trim();
      if (!url) { toast('Please enter a Webhook URL first.', 'warning'); return; }
      const resEl = $('webhook-test-result');
      if (resEl) { resEl.style.display = 'block'; resEl.innerText = 'Pinging webhook...'; }
      try {
        const testPayload = {
          event: 'lead_captured',
          customerName: 'Test Contact',
          contactInfo: '+91 99999 00000',
          requirement: 'Testing webhook connection from Unreal Talker Pro',
          dealValue: 25000,
          timestamp: new Date().toISOString()
        };
        const response = await sendToBackground({ action: 'dispatchWebhook', url, payload: testPayload });
        if (response && (response.status === 'success' || response.status === 'ok')) {
          toast('Webhook test passed!', 'success');
          if (resEl) resEl.innerHTML = '<span style="color:var(--success);">✓ Webhook accepted HTTP ping successfully.</span>';
        } else {
          toast('Webhook returned: ' + (response?.error || 'failed'), 'error');
          if (resEl) resEl.innerHTML = `<span style="color:var(--danger);">✕ Error: ${escapeHTML(response?.error || 'Unknown error')}</span>`;
        }
      } catch (e) {
        toast('Ping failed: ' + e.message, 'error');
        if (resEl) resEl.innerHTML = `<span style="color:var(--danger);">✕ Ping failed: ${escapeHTML(e.message)}</span>`;
      }
    });
  }

  // ── Products Catalog Controller ──
  let productSearchQuery = '';
  let productCategoryFilter = 'all';
  let productStockFilter = 'all';

  async function loadProducts() {
    await seedProductsIfEmpty();
    const products = await getAllProducts();
    const grid = $('products-grid');
    if (!grid) return;
    grid.innerHTML = '';

    const catSelect = $('product-category-filter');
    if (catSelect) {
      const cats = Array.from(new Set(products.map(p => p.category).filter(Boolean)));
      const currentVal = catSelect.value || 'all';
      catSelect.innerHTML = '<option value="all">All Categories</option>' + cats.map(c => `<option value="${escapeHTML(c)}">${escapeHTML(c)}</option>`).join('');
      catSelect.value = currentVal;
    }

    let filtered = products.filter(p => {
      if (productCategoryFilter !== 'all' && p.category !== productCategoryFilter) return false;
      if (productStockFilter !== 'all' && (p.stockStatus || (p.inStock === false ? 'out_of_stock' : 'in_stock')) !== productStockFilter) return false;
      if (productSearchQuery) {
        const q = productSearchQuery.toLowerCase();
        const text = [p.title || p.name, p.sku, p.category, p.description, ...(p.tags || [])].join(' ').toLowerCase();
        return text.includes(q);
      }
      return true;
    });

    if (filtered.length === 0) {
      grid.innerHTML = '<div style="text-align:center; padding:40px; color:var(--text-muted); font-size:13px; grid-column:1/-1;">📦 No products found matching your filter.</div>';
      return;
    }

    filtered.forEach(p => {
      const card = document.createElement('div');
      card.className = 'product-card';
      const titleStr = p.title || p.name || 'Product';
      const stock = p.stockStatus || (p.inStock === false ? 'out_of_stock' : 'in_stock');
      const priceFmt = `₹${Number(p.price || 0).toLocaleString('en-IN')}`;
      const tagsHtml = (p.tags || []).map(t => `<span class="tag-pill">${escapeHTML(t)}</span>`).join('');

      card.innerHTML = `
        <div class="product-card-header">
          <div>
            <div class="product-card-title">${escapeHTML(titleStr)}</div>
            <span style="font-size:11px; color:var(--text-muted);">${escapeHTML(p.category || 'General')} ${p.sku ? '• SKU: ' + escapeHTML(p.sku) : ''}</span>
          </div>
          <span class="stock-badge ${stock}">${stock.replace('_', ' ')}</span>
        </div>
        <div class="product-price">${priceFmt}</div>
        <p style="font-size:12px; color:var(--text-muted); margin:8px 0; line-height:1.4;">${escapeHTML(p.description || '')}</p>
        <div style="margin-bottom:12px;">${tagsHtml}</div>
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:auto;">
          <button class="btn-copy-card btn-primary" style="flex:1; font-size:11px; padding:6px 10px;">📋 Copy Card</button>
          <button class="btn-send-card btn-secondary" style="font-size:11px; padding:6px 10px;">💬 To Chat</button>
          <button class="btn-edit-prod btn-secondary" style="font-size:11px; padding:6px 10px;">✏</button>
          <button class="btn-del-prod btn-danger" style="font-size:11px; padding:6px 8px;">🗑</button>
        </div>
      `;

      card.querySelector('.btn-copy-card').addEventListener('click', () => {
        const text = formatProductForChat(p);
        navigator.clipboard.writeText(text);
        toast('Product card copied to clipboard!', 'success');
      });

      card.querySelector('.btn-send-card').addEventListener('click', async () => {
        const text = formatProductForChat(p);
        try {
          await sendToContent({ action: 'insertReplyDraft', text });
          toast('Product card inserted into WhatsApp compose box!', 'success');
        } catch (e) {
          toast(e.message, 'warning');
        }
      });

      card.querySelector('.btn-edit-prod').addEventListener('click', () => {
        openProductModal(p);
      });

      const delBtn = card.querySelector('.btn-del-prod');
      delBtn.addEventListener('click', () => {
        armTwoClickConfirm(delBtn, async () => {
          await deleteProductById(p.id);
          toast('Product deleted.', 'info');
          loadProducts();
        }, 'Del?');
      });

      grid.appendChild(card);
    });
  }

  function openProductModal(prod = null) {
    const modal = $('modal-product');
    if (!modal) return;
    $('prod-form-id').value = prod ? prod.id : '';
    $('prod-form-title').value = prod ? (prod.title || prod.name || '') : '';
    $('prod-form-sku').value = prod ? (prod.sku || '') : '';
    $('prod-form-category').value = prod ? (prod.category || '') : '';
    $('prod-form-price').value = prod ? prod.price : '';
    $('prod-form-stock').value = prod ? (prod.stockStatus || (prod.inStock === false ? 'out_of_stock' : 'in_stock')) : 'in_stock';
    $('prod-form-desc').value = prod ? (prod.description || '') : '';
    $('prod-form-tags').value = prod && prod.tags ? prod.tags.join(', ') : '';
    $('modal-product-title').innerText = prod ? 'Edit Product' : 'Add New Product';
    modal.classList.remove('hidden');
  }

  if ($('modal-product-close')) $('modal-product-close').addEventListener('click', () => $('modal-product').classList.add('hidden'));
  if ($('modal-product-cancel')) $('modal-product-cancel').addEventListener('click', () => $('modal-product').classList.add('hidden'));
  if ($('btn-open-add-product')) $('btn-open-add-product').addEventListener('click', () => openProductModal(null));

  if ($('modal-product-save')) {
    $('modal-product-save').addEventListener('click', async () => {
      const id = $('prod-form-id').value;
      const title = $('prod-form-title').value.trim();
      if (!title) { toast('Product title is required.', 'warning'); return; }
      const sku = $('prod-form-sku').value.trim();
      const category = $('prod-form-category').value.trim() || 'General';
      const price = parseFloat($('prod-form-price').value) || 0;
      const stockStatus = $('prod-form-stock').value;
      const description = $('prod-form-desc').value.trim();
      const tags = $('prod-form-tags').value.split(',').map(s => s.trim()).filter(Boolean);

      const payload = { title, sku, category, price, stockStatus, description, tags, currency: 'INR' };
      if (id) {
        await updateProduct(id, payload);
        toast('Product updated.', 'success');
      } else {
        await createProduct(payload);
        toast('Product created.', 'success');
      }
      $('modal-product').classList.add('hidden');
      loadProducts();
    });
  }

  if ($('product-search')) {
    $('product-search').addEventListener('input', (e) => {
      productSearchQuery = e.target.value.trim();
      loadProducts();
    });
  }
  if ($('product-category-filter')) {
    $('product-category-filter').addEventListener('change', (e) => {
      productCategoryFilter = e.target.value;
      loadProducts();
    });
  }
  if ($('product-stock-filter')) {
    $('product-stock-filter').addEventListener('change', (e) => {
      productStockFilter = e.target.value;
      loadProducts();
    });
  }
  if ($('btn-seed-products')) {
    $('btn-seed-products').addEventListener('click', async () => {
      await seedProductsIfEmpty(true);
      toast('Default product catalog loaded.', 'success');
      loadProducts();
    });
  }
  if ($('btn-export-products')) {
    $('btn-export-products').addEventListener('click', async () => {
      const products = await getAllProducts();
      const blob = new Blob([JSON.stringify(products, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `products_catalog_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast('Products JSON exported.', 'success');
    });
  }
  if ($('input-import-products')) {
    $('input-import-products').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const json = JSON.parse(text);
        if (Array.isArray(json)) {
          await bulkImportProducts(json);
          toast(`Imported ${json.length} products.`, 'success');
          loadProducts();
        } else {
          toast('Invalid JSON format: expected an array.', 'error');
        }
      } catch (err) {
        toast('Import failed: ' + err.message, 'error');
      }
    });
  }

  // ── Templates Controller ──
  let templateSearchQuery = '';
  let templateCategoryFilter = 'all';

  async function loadTemplates() {
    await seedTemplatesIfEmpty();
    const templates = await getAllTemplates();
    const grid = $('templates-grid');
    if (!grid) return;
    grid.innerHTML = '';

    const catSelect = $('template-category-filter');
    if (catSelect) {
      const cats = Array.from(new Set(templates.map(t => t.category).filter(Boolean)));
      const currentVal = catSelect.value || 'all';
      catSelect.innerHTML = '<option value="all">All Categories</option>' + cats.map(c => `<option value="${escapeHTML(c)}">${escapeHTML(c)}</option>`).join('');
      catSelect.value = currentVal;
    }

    let filtered = templates.filter(t => {
      if (templateCategoryFilter !== 'all' && t.category !== templateCategoryFilter) return false;
      if (templateSearchQuery) {
        const q = templateSearchQuery.toLowerCase();
        const text = [t.title || t.shortcut, t.shortcut, t.category, t.content || t.text].join(' ').toLowerCase();
        return text.includes(q);
      }
      return true;
    });

    if (filtered.length === 0) {
      grid.innerHTML = '<div style="text-align:center; padding:40px; color:var(--text-muted); font-size:13px; grid-column:1/-1;">📝 No templates found.</div>';
      return;
    }

    filtered.forEach(t => {
      const card = document.createElement('div');
      card.className = 'template-card';
      const bodyStr = t.content || t.text || '';
      const titleStr = t.title || t.shortcut || 'Template';
      const vars = (bodyStr.match(/\{\{([a-zA-Z0-9_-]+)\}\}/g) || []).map(v => v.replace(/[{}]/g, ''));
      const varsBadge = vars.length > 0 ? `<span style="font-size:10px; background:#eff6ff; color:#2563eb; padding:2px 6px; border-radius:10px;">${vars.length} dynamic vars</span>` : '';

      card.innerHTML = `
        <div class="template-card-header">
          <div>
            <div class="template-card-title">${escapeHTML(titleStr)}</div>
            <span style="font-size:11px; color:var(--text-muted);">${escapeHTML(t.category || 'General')}</span>
          </div>
          ${t.shortcut ? `<span class="template-shortcut">${escapeHTML(t.shortcut)}</span>` : ''}
        </div>
        <p style="font-size:12px; color:var(--text-main); margin:8px 0; line-height:1.4; white-space:pre-wrap; max-height:80px; overflow:hidden; text-overflow:ellipsis;">${escapeHTML(bodyStr)}</p>
        <div style="margin-bottom:10px;">${varsBadge}</div>
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:auto;">
          <button class="btn-use-tmpl btn-primary" style="flex:1; font-size:11px; padding:6px 10px;">Use Template</button>
          <button class="btn-edit-tmpl btn-secondary" style="font-size:11px; padding:6px 10px;">✏</button>
          <button class="btn-del-tmpl btn-danger" style="font-size:11px; padding:6px 8px;">🗑</button>
        </div>
      `;

      card.querySelector('.btn-use-tmpl').addEventListener('click', () => {
        handleUseTemplate({ ...t, content: bodyStr, title: titleStr });
      });

      card.querySelector('.btn-edit-tmpl').addEventListener('click', () => {
        openTemplateModal({ ...t, content: bodyStr, title: titleStr });
      });

      const delTmplBtn = card.querySelector('.btn-del-tmpl');
      delTmplBtn.addEventListener('click', () => {
        armTwoClickConfirm(delTmplBtn, async () => {
          await deleteTemplateById(t.id);
          toast('Template deleted.', 'info');
          loadTemplates();
        }, 'Del?');
      });

      grid.appendChild(card);
    });
  }

  function handleUseTemplate(t) {
    const tmplBody = t.content || t.text || '';
    const vars = Array.from(new Set((tmplBody.match(/\{\{([a-zA-Z0-9_-]+)\}\}/g) || []).map(v => v.replace(/[{}]/g, ''))));
    if (vars.length === 0) {
      navigator.clipboard.writeText(tmplBody);
      toast('Template copied to clipboard!', 'success');
      return;
    }
    const modal = $('modal-interpolate');
    const fieldsContainer = $('modal-interpolate-fields');
    const previewEl = $('modal-interpolate-preview');
    if (!modal || !fieldsContainer || !previewEl) return;

    fieldsContainer.innerHTML = '';
    const currentValues = {};

    vars.forEach(v => {
      const row = document.createElement('div');
      row.innerHTML = `
        <label style="font-size:11px; font-weight:600; color:var(--text-muted); text-transform:capitalize;">${escapeHTML(v)}</label>
        <input type="text" data-var="${escapeHTML(v)}" placeholder="Enter ${escapeHTML(v)}..." style="margin-bottom:0; width:100%;">
      `;
      const inp = row.querySelector('input');
      inp.addEventListener('input', () => {
        currentValues[v] = inp.value;
        previewEl.innerText = interpolateTemplate(t.content, currentValues);
      });
      fieldsContainer.appendChild(row);
    });

    previewEl.innerText = interpolateTemplate(t.content, currentValues);
    modal.classList.remove('hidden');

    $('modal-interpolate-copy').onclick = () => {
      const finalMsg = interpolateTemplate(t.content, currentValues);
      navigator.clipboard.writeText(finalMsg);
      toast('Personalized message copied to clipboard!', 'success');
      modal.classList.add('hidden');
    };

    $('modal-interpolate-send').onclick = async () => {
      const finalMsg = interpolateTemplate(t.content, currentValues);
      try {
        await sendToContent({ action: 'insertReplyDraft', text: finalMsg });
        toast('Message inserted into WhatsApp compose box!', 'success');
        modal.classList.add('hidden');
      } catch (e) {
        toast(e.message, 'warning');
      }
    };
  }

  if ($('modal-interpolate-close')) $('modal-interpolate-close').addEventListener('click', () => $('modal-interpolate').classList.add('hidden'));

  function openTemplateModal(tmpl = null) {
    const modal = $('modal-template');
    if (!modal) return;
    $('tmpl-form-id').value = tmpl ? tmpl.id : '';
    $('tmpl-form-title').value = tmpl ? tmpl.title : '';
    $('tmpl-form-shortcut').value = tmpl ? tmpl.shortcut : '';
    $('tmpl-form-category').value = tmpl ? tmpl.category : '';
    $('tmpl-form-content').value = tmpl ? tmpl.content : '';
    $('modal-template-title').innerText = tmpl ? 'Edit Template' : 'Add Response Template';
    modal.classList.remove('hidden');
  }

  if ($('modal-template-close')) $('modal-template-close').addEventListener('click', () => $('modal-template').classList.add('hidden'));
  if ($('modal-template-cancel')) $('modal-template-cancel').addEventListener('click', () => $('modal-template').classList.add('hidden'));
  if ($('btn-open-add-template')) $('btn-open-add-template').addEventListener('click', () => openTemplateModal(null));

  if ($('modal-template-save')) {
    $('modal-template-save').addEventListener('click', async () => {
      const id = $('tmpl-form-id').value;
      const title = $('tmpl-form-title').value.trim();
      if (!title) { toast('Template title is required.', 'warning'); return; }
      const shortcut = $('tmpl-form-shortcut').value.trim();
      const category = $('tmpl-form-category').value.trim() || 'General';
      const content = $('tmpl-form-content').value.trim();
      if (!content) { toast('Template content cannot be empty.', 'warning'); return; }

      const payload = { title, shortcut, category, content };
      if (id) {
        await updateTemplate(id, payload);
        toast('Template updated.', 'success');
      } else {
        await createTemplate(payload);
        toast('Template created.', 'success');
      }
      $('modal-template').classList.add('hidden');
      loadTemplates();
    });
  }

  if ($('template-search')) {
    $('template-search').addEventListener('input', (e) => {
      templateSearchQuery = e.target.value.trim();
      loadTemplates();
    });
  }
  if ($('template-category-filter')) {
    $('template-category-filter').addEventListener('change', (e) => {
      templateCategoryFilter = e.target.value;
      loadTemplates();
    });
  }
  if ($('btn-seed-templates')) {
    $('btn-seed-templates').addEventListener('click', async () => {
      await seedTemplatesIfEmpty(true);
      toast('Default templates loaded.', 'success');
      loadTemplates();
    });
  }
  if ($('btn-export-templates')) {
    $('btn-export-templates').addEventListener('click', async () => {
      const templates = await getAllTemplates();
      const blob = new Blob([JSON.stringify(templates, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `templates_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast('Templates JSON exported.', 'success');
    });
  }
  if ($('input-import-templates')) {
    $('input-import-templates').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const json = JSON.parse(text);
        if (Array.isArray(json)) {
          await bulkImportTemplates(json);
          toast(`Imported ${json.length} templates.`, 'success');
          loadTemplates();
        } else {
          toast('Invalid JSON: expected an array.', 'error');
        }
      } catch (err) {
        toast('Import failed: ' + err.message, 'error');
      }
    });
  }

  // ── Interaction Activity Audit Logger ──
  async function loadInteractionLogs() {
    const logs = await getInteractionLogs();
    const tbody = $('interaction-logs-body');
    if (!tbody) return;
    tbody.innerHTML = '';

    const typeFilter = $('log-type-filter')?.value || 'all';
    const statusFilter = $('log-status-filter')?.value || 'all';

    let filtered = logs.filter(l => {
      if (typeFilter !== 'all') {
        const normAction = (l.action || l.type || '').replace(/-/g, '_');
        if (normAction !== typeFilter.replace(/-/g, '_')) return false;
      }
      if (statusFilter !== 'all') {
        const s = (l.status || '').toLowerCase();
        const isOk = ['success', 'sent', 'drafted', 'ok'].includes(s);
        if (statusFilter === 'success' && !isOk) return false;
        if (statusFilter === 'error' && isOk) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:20px; color:var(--text-muted);">No interaction logs match filters.</td></tr>';
      return;
    }

    const frag = document.createDocumentFragment();
    filtered.slice(0, 120).forEach(item => {
      const tr = document.createElement('tr');
      const timeStr = item.timestamp ? new Date(item.timestamp).toLocaleTimeString('en-IN') : '—';
      const isOk = ['success', 'sent', 'drafted', 'ok'].includes((item.status || '').toLowerCase());
      const statusPill = isOk
        ? '<span style="background:#dcfce7; color:#15803d; padding:2px 8px; border-radius:10px; font-size:10px; font-weight:700;">OK</span>'
        : '<span style="background:#fee2e2; color:#b91c1c; padding:2px 8px; border-radius:10px; font-size:10px; font-weight:700;">FAIL</span>';
      
      const latencyStr = item.latencyMs ? `${item.latencyMs}ms` : '—';
      const detailStr = item.replyText || (item.details ? (typeof item.details === 'object' ? JSON.stringify(item.details) : String(item.details)) : (item.summary || ''));

      tr.innerHTML = `
        <td style="font-family:'Space Mono', monospace; font-size:11px; color:var(--text-muted);">${escapeHTML(timeStr)}</td>
        <td><span style="font-size:10px; font-weight:700; background:var(--bg-body); padding:2px 6px; border-radius:6px; color:var(--accent);">${escapeHTML(item.action || item.type || 'event')}</span></td>
        <td style="font-size:12px; font-weight:600;">${escapeHTML(item.contact || item.contactName || 'System')}</td>
        <td style="font-size:11px; color:var(--text-muted); max-width:260px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHTML(detailStr)}">${escapeHTML(detailStr)}</td>
        <td style="font-family:'Space Mono', monospace; font-size:11px; color:var(--text-muted);">${escapeHTML(latencyStr)}</td>
        <td>${statusPill}</td>
      `;
      frag.appendChild(tr);
    });
    tbody.appendChild(frag);
  }

  if ($('log-type-filter')) $('log-type-filter').addEventListener('change', loadInteractionLogs);
  if ($('log-status-filter')) $('log-status-filter').addEventListener('change', loadInteractionLogs);
  if ($('btn-refresh-interaction-logs')) $('btn-refresh-interaction-logs').addEventListener('click', loadInteractionLogs);
  if ($('btn-clear-interaction-logs')) {
    $('btn-clear-interaction-logs').addEventListener('click', (e) => {
      armTwoClickConfirm(e.currentTarget, async () => {
        await clearInteractionLogs();
        toast('Audit logs cleared.', 'info');
        loadInteractionLogs();
      }, 'Confirm Clear?');
    });
  }

  // ═══════════════════════════════════════════════════════
  //  6. MEDIA VAULT
  // ═══════════════════════════════════════════════════════
  async function loadMediaVault() {
    const { mediaVault = [] } = await getStorage('mediaVault');
    const vaultList = $('media-vault-list');
    if (!vaultList) return;
    vaultList.innerHTML = '';
    
    if (mediaVault.length === 0) {
        vaultList.innerHTML = '<div style="padding:16px; color:var(--text-muted); font-size:12px;">No media saved yet.</div>';
        return;
    }

    vaultList.className = 'vault-grid';
    mediaVault.forEach((item, index) => {
        const div = document.createElement('div');
        div.className = 'vault-item';
        
        const isLink = item.type === 'link';
        const icon = isLink ? '🔗' : (item.mimeType === 'application/pdf' ? '📄' : '🖼️');
        const displayName = isLink ? item.link : item.fileName;
        
        div.innerHTML = `
            <div style="overflow:hidden; flex:1;">
              <strong style="color:var(--text-main); font-size:14px; display:block; margin-bottom:4px;">${icon} ${escapeHTML(item.keyword)}</strong>
              <span style="color:var(--text-muted); font-size:11px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; display:block;">${escapeHTML(displayName)}</span>
            </div>
            <button class="btn-delete-media btn-danger" data-index="${index}" style="flex-shrink:0; margin-left:12px; padding:6px 12px; font-size:11px;">Delete</button>
        `;
        vaultList.appendChild(div);
    });

    document.querySelectorAll('.btn-delete-media').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            const idx = e.currentTarget.getAttribute('data-index');
            const { mediaVault: currentVault = [] } = await getStorage('mediaVault');
            currentVault.splice(idx, 1);
            await setStorage({ mediaVault: currentVault });
            loadMediaVault();
        });
    });
  }

  // --- BULK MEDIA PROCESSOR ---
  const mediaFileInput = $('media-file');
  const mediaKeywordInput = $('media-keyword');

  if (mediaFileInput && mediaKeywordInput) {
      mediaFileInput.addEventListener('change', (e) => {
          if (e.target.files && e.target.files.length === 1) {
              // Single File: Auto-fill keyword box from filename
              if (!mediaKeywordInput.value.trim()) {
                  let fileName = e.target.files[0].name.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ');
                  mediaKeywordInput.value = fileName.toLowerCase().trim();
              }
              mediaKeywordInput.disabled = false;
          } else if (e.target.files && e.target.files.length > 1) {
              // Bulk Files: Lock keyword box and show count
              mediaKeywordInput.value = `[Bulk Uploading ${e.target.files.length} Files — Keywords from filenames]`;
              mediaKeywordInput.disabled = true;
          } else {
              mediaKeywordInput.value = '';
              mediaKeywordInput.disabled = false;
          }
      });
  }

  if ($('btn-save-media')) {
    $('btn-save-media').addEventListener('click', async () => {
        const fileInput = $('media-file');
        const files = fileInput && fileInput.files ? Array.from(fileInput.files) : [];
        const link = $('media-link') ? $('media-link').value.trim() : '';

        if (files.length === 0 && !link) { toast('Please select a file or enter a link.', 'warning'); return; }

        const btn = $('btn-save-media');
        // Store original label before overwriting it
        if (!btn.dataset.origText) btn.dataset.origText = btn.innerText || 'Save to Vault';
        btn.innerText = `Saving${files.length > 1 ? ' ' + files.length + ' files' : ''}...`;
        btn.disabled = true;
        const { mediaVault = [] } = await getStorage('mediaVault');

        // Scenario A: Link Only
        if (files.length === 0 && link) {
            const keyword = $('media-keyword') ? $('media-keyword').value.trim().toLowerCase() : '';
            if (!keyword) { toast('Please enter a keyword for the link.', 'warning'); btn.innerText = 'INJECT_TO_VAULT'; btn.disabled = false; return; }
            mediaVault.push({ type: 'link', keyword, link, data: null });
        }
        // Scenario B: Single or Bulk Files
        else {
            for (let i = 0; i < files.length; i++) {
                const file = files[i];

                // Bulk: extract keyword from filename. Single: use keyword input.
                let keyword = files.length > 1
                    ? file.name.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ').toLowerCase().trim()
                    : ($('media-keyword') ? $('media-keyword').value.trim().toLowerCase() : '');

                if (!keyword) keyword = 'media_' + (i + 1);

                // Convert file to Base64 DataURL
                const dataUrl = await new Promise((resolve) => {
                    const reader = new FileReader();
                    reader.onload = (ev) => resolve(ev.target.result);
                    reader.readAsDataURL(file);
                });

                mediaVault.push({
                    type: link ? 'mixed' : 'file',
                    keyword,
                    fileName: file.name,
                    mimeType: file.type,
                    data: dataUrl,
                    link: link || null
                });
            }
        }

        // Finalize
        await setStorage({ mediaVault });
        const savedCount = files.length > 1 ? files.length + ' files saved!' : 'Media saved to vault!';
        toast(savedCount, 'success');
        const origBtnText = btn.dataset.origText || 'Save to Vault';
        btn.innerText = origBtnText;
        btn.disabled = false;
        if (fileInput) fileInput.value = '';
        if ($('media-link')) $('media-link').value = '';
        if ($('media-keyword')) { $('media-keyword').value = ''; $('media-keyword').disabled = false; }
        loadMediaVault();
    });
  }

  // ─── Visual Analytics & Chart ───────────────────────────
  async function renderAnalyticsChart() {
    const chart = $('weekly-chart');
    if (!chart) return;
    const { leads = [], dailyStats = {} } = await getStorage(['leads', 'dailyStats']);

    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const now = new Date();
    const counts = [0, 0, 0, 0, 0, 0, 0];
    const labels = [];

    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      labels.push(days[d.getDay()]);
      const dIso = d.toISOString().slice(0, 10);
      const dIndian = d.toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' });
      const leadCount = leads.filter(l => (l.isoDate === dIso) || (l.date && (l.date.includes(dIso) || l.date.includes(dIndian)))).length;
      counts[6 - i] = leadCount + (i === 0 ? (dailyStats.count || 0) : 0);
    }

    const maxVal = Math.max(...counts, 4);
    chart.innerHTML = counts.map((cnt, idx) => {
      const pct = Math.max(Math.round((cnt / maxVal) * 100), 8);
      return `
        <div class="chart-bar-col">
          <div class="chart-bar" style="height:${pct}%;" title="${cnt} interactions"></div>
          <span class="chart-label">${labels[idx]}</span>
        </div>
      `;
    }).join('');

    if (leads.length > 0) {
      const intents = leads.map(l => (l.extractedInfo || l.requirement || '')).join(' ').toLowerCase();
      const topIntentEl = $('top-intent-label');
      if (topIntentEl) {
        if (intents.includes('kashmir')) topIntentEl.innerText = 'Kashmir Tour Package';
        else if (intents.includes('price') || intents.includes('budget')) topIntentEl.innerText = 'Pricing & Quotes';
        else if (intents.includes('flight') || intents.includes('hotel')) topIntentEl.innerText = 'Travel Booking';
        else topIntentEl.innerText = 'General Inquiry';
      }
    }
  }

  // ─── Contact Blocklist Manager ─────────────────────────
  async function loadBlocklistUI() {
    const container = $('blocklist-container');
    if (!container) return;
    const { blocklist = '' } = await getStorage('blocklist');
    const items = blocklist.split('\n').map(s => s.trim()).filter(Boolean);

    if (items.length === 0) {
      container.innerHTML = '<div style="font-size:12px; color:var(--text-muted); padding:8px 0;">No blocked contacts yet.</div>';
      return;
    }

    container.innerHTML = items.map((item, idx) => `
      <div class="blocklist-item">
        <span>🚫 ${escapeHTML(item)}</span>
        <button class="btn-delete-block" data-index="${idx}" style="background:none; border:1px solid var(--border); color:var(--danger); border-radius:6px; padding:4px 8px; cursor:pointer; font-size:11px;">Remove</button>
      </div>
    `).join('');

    container.querySelectorAll('.btn-delete-block').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const idx = parseInt(e.currentTarget.getAttribute('data-index'), 10);
        items.splice(idx, 1);
        await setStorage({ blocklist: items.join('\n') });
        toast('Blocked contact removed.', 'info');
        loadBlocklistUI();
      });
    });
  }

  if ($('btn-add-blocklist')) {
    $('btn-add-blocklist').addEventListener('click', async () => {
      const input = $('blocklist-input');
      if (!input || !input.value.trim()) { toast('Please enter a phone number or name to block.', 'warning'); return; }
      const val = input.value.trim();
      const { blocklist = '' } = await getStorage('blocklist');
      const list = blocklist.split('\n').map(s => s.trim()).filter(Boolean);
      if (!list.includes(val)) list.push(val);
      await setStorage({ blocklist: list.join('\n') });
      input.value = '';
      toast(`Blocked: ${val}`, 'success');
      loadBlocklistUI();
    });
  }

  // ─── Quick Reply Snippets Manager ──────────────────────
  async function loadSnippetsUI() {
    const container = $('snippets-container');
    if (!container) return;
    const { snippets = [] } = await getStorage('snippets');

    if (snippets.length === 0) {
      container.innerHTML = '<div style="grid-column: 1/-1; font-size:12px; color:var(--text-muted); padding:8px 0;">No quick reply snippets created yet.</div>';
      return;
    }

    container.innerHTML = snippets.map((s, idx) => `
      <div class="snippet-card">
        <div>
          <strong style="font-size:13px; color:var(--text-main); display:block; margin-bottom:4px;">⚡ ${escapeHTML(s.title)}</strong>
          <span style="font-size:11px; color:var(--text-muted); display:block; max-height:40px; overflow:hidden; text-overflow:ellipsis;">${escapeHTML(s.text)}</span>
        </div>
        <div style="display:flex; gap:6px; margin-top:8px;">
          <button class="btn-copy-snippet btn-secondary" data-text="${encodeURIComponent(s.text)}" style="flex:1; padding:4px 8px; font-size:10px;">Copy</button>
          <button class="btn-delete-snippet btn-danger" data-index="${idx}" style="padding:4px 8px; font-size:10px;">Delete</button>
        </div>
      </div>
    `).join('');

    container.querySelectorAll('.btn-copy-snippet').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const text = decodeURIComponent(e.currentTarget.getAttribute('data-text'));
        navigator.clipboard.writeText(text);
        toast('Snippet copied to clipboard!', 'success');
      });
    });

    container.querySelectorAll('.btn-delete-snippet').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const idx = parseInt(e.currentTarget.getAttribute('data-index'), 10);
        const { snippets: curr = [] } = await getStorage('snippets');
        curr.splice(idx, 1);
        await setStorage({ snippets: curr });
        toast('Snippet deleted.', 'info');
        loadSnippetsUI();
      });
    });
  }

  if ($('btn-save-snippet')) {
    $('btn-save-snippet').addEventListener('click', async () => {
      const titleInput = $('snippet-title');
      const textInput = $('snippet-text');
      if (!titleInput || !textInput || !titleInput.value.trim() || !textInput.value.trim()) {
        toast('Please enter both title and snippet text.', 'warning');
        return;
      }
      const { snippets = [] } = await getStorage('snippets');
      snippets.push({ title: titleInput.value.trim(), text: textInput.value.trim() });
      await setStorage({ snippets });
      titleInput.value = '';
      textInput.value = '';
      toast('Quick Snippet saved!', 'success');
      loadSnippetsUI();
    });
  }

  // ─── AI Chat Playground Sandbox ─────────────────────────
  if ($('btn-simulate-chat')) {
    $('btn-simulate-chat').addEventListener('click', async () => {
      const input = $('playground-input');
      const container = $('playground-messages');
      if (!input || !input.value.trim() || !container) return;

      const userText = input.value.trim();
      input.value = '';

      const userBubble = document.createElement('div');
      userBubble.className = 'playground-msg user';
      userBubble.innerText = userText;
      container.appendChild(userBubble);
      container.scrollTop = container.scrollHeight;

      const aiBubble = document.createElement('div');
      aiBubble.className = 'playground-msg ai';
      aiBubble.innerText = '⚡ Thinking...';
      container.appendChild(aiBubble);
      container.scrollTop = container.scrollHeight;

      try {
        const { providerInfo } = await getStorage('providerInfo');
        if (!providerInfo || !providerInfo.model) {
          aiBubble.innerText = '❌ Error: Configure API in Settings tab first.';
          return;
        }

        const mode = $('industry-mode') ? $('industry-mode').value : 'custom';
        const simulatedContext = {
          chatName: 'TEST_PLAYGROUND_USER',
          messages: [{ sender: 'Customer', time: '12:00 PM', text: 'Customer: ' + userText, isFromMe: false }]
        };

        const res = await sendToBackground({
          action: 'generateReply',
          chatContext: simulatedContext,
          providerInfo: providerInfo,
          industryMode: mode
        });

        if (res && res.status === 'success') {
          aiBubble.innerText = res.data;
          if (res.extractedInfo && res.extractedInfo !== 'N/A') {
            const note = document.createElement('div');
            note.style.cssText = 'font-size:11px; margin-top:6px; font-weight:600; color:var(--accent); border-top:1px dashed var(--border); padding-top:4px;';
            note.innerText = '🎯 Extracted CRM Details: ' + res.extractedInfo;
            aiBubble.appendChild(note);
          }
        } else {
          aiBubble.innerText = '❌ Error: ' + (res.error || 'LLM generation failed.');
        }
      } catch (err) {
        aiBubble.innerText = '❌ Error: ' + err.message;
      }
      container.scrollTop = container.scrollHeight;
    });
  }

  // ─── Dark/Light Theme Switcher ───────────────────────────
  const themeToggle = $('theme-toggle');
  if (themeToggle) {
    getStorage('themeMode').then(d => {
      const isDark = d.themeMode === 'dark';
      themeToggle.checked = isDark;
      document.body.classList.toggle('dark-mode', isDark);
    });

    themeToggle.addEventListener('change', async (e) => {
      const isDark = e.target.checked;
      document.body.classList.toggle('dark-mode', isDark);
      await setStorage({ themeMode: isDark ? 'dark' : 'light' });
      toast(`Theme switched to ${isDark ? 'Dark' : 'Light'} Mode`, 'info');
    });
  }

  // ═══════════════════════════════════════════════════════
  //  10. MEMORY & LEDGER EXPLORER
  // ═══════════════════════════════════════════════════════
  let activeSelectedMemoryContact = null;
  let allMemoryLedgersCache = {};

  async function loadMemoryTabUI() {
    const listContainer = $('memory-contacts-list');
    if (!listContainer) return;

    const allData = await new Promise(resolve => chrome.storage.local.get(null, resolve));
    const leads = allData.leads || [];
    
    allMemoryLedgersCache = {};
    const keys = Object.keys(allData).filter(k => k.startsWith('chat_ledger_'));

    if (keys.length === 0) {
      listContainer.innerHTML = '<div style="text-align:center; padding:30px; color:var(--text-muted); font-size:12px;">No recorded chat memory available yet.</div>';
      return;
    }

    const leadBySanitized = new Map();
    for (let i = 0; i < leads.length; i++) {
      const l = leads[i];
      if (l && l.chatName) {
        leadBySanitized.set(l.chatName.replace(/[^a-zA-Z0-9]/g, '_'), l);
      }
    }

    keys.forEach(k => {
      const chatNameRaw = k.replace('chat_ledger_', '');
      const lead = leadBySanitized.get(chatNameRaw) || {};
      const chatName = lead.chatName || chatNameRaw.replace(/_/g, ' ');
      allMemoryLedgersCache[chatName] = {
        key: k,
        chatName: chatName,
        messages: allData[k] || [],
        lead: lead
      };
    });

    renderMemoryContactsList();
  }

  function renderMemoryContactsList() {
    const listContainer = $('memory-contacts-list');
    if (!listContainer) return;

    const query = $('memory-contact-search') ? $('memory-contact-search').value.trim().toLowerCase() : '';
    const contacts = Object.values(allMemoryLedgersCache).filter(c => 
      c.chatName.toLowerCase().includes(query) || (c.lead.contactInfo || '').toLowerCase().includes(query)
    );

    if (contacts.length === 0) {
      listContainer.innerHTML = '<div style="text-align:center; padding:20px; color:var(--text-muted); font-size:12px;">No matching contacts found.</div>';
      return;
    }

    // Cap rendering to prevent Chrome from freezing on 1000+ contacts
    const MAX_RENDERED = 100;
    const displayContacts = contacts.slice(0, MAX_RENDERED);

    listContainer.innerHTML = displayContacts.map(c => {
      const msgCount = c.messages.length;
      const lastMsg = msgCount > 0 ? c.messages[msgCount - 1].text : 'No messages';
      const isActive = activeSelectedMemoryContact === c.chatName ? 'active' : '';

      return `
        <div class="memory-contact-card ${isActive}" data-chatname="${encodeURIComponent(c.chatName)}">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <strong style="font-size:13px; color:var(--text-main);">${escapeHTML(c.chatName)}</strong>
            <span style="font-size:10px; background:var(--accent-light); color:var(--accent); padding:2px 6px; border-radius:10px; font-weight:700;">${msgCount} msgs</span>
          </div>
          <div style="font-size:11px; color:var(--text-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHTML(lastMsg)}</div>
        </div>
      `;
    }).join('') + (contacts.length > MAX_RENDERED ? `<div style="text-align:center; padding:10px; color:var(--text-muted); font-size:11px;">Showing ${MAX_RENDERED} of ${contacts.length} contacts. Use search to find specific chats.</div>` : '');

    listContainer.querySelectorAll('.memory-contact-card').forEach(card => {
      card.addEventListener('click', (e) => {
        const chatName = decodeURIComponent(e.currentTarget.getAttribute('data-chatname'));
        selectMemoryContact(chatName);
      });
    });
  }

  function selectMemoryContact(chatName) {
    activeSelectedMemoryContact = chatName;
    renderMemoryContactsList();

    const data = allMemoryLedgersCache[chatName];
    if (!data) return;

    const nameEl = $('memory-selected-contact-name');
    const metaEl = $('memory-selected-contact-meta');
    const actionBtns = $('memory-action-btns');
    const notesCard = $('memory-notes-card');
    const extractedBadge = $('memory-extracted-badge');
    const notesInput = $('memory-manual-notes-input');
    const feed = $('memory-transcript-feed');

    if (nameEl) nameEl.innerText = chatName;
    if (metaEl) metaEl.innerText = `Recorded ${data.messages.length} messages | Contact: ${data.lead.contactInfo || 'N/A'}`;
    if (actionBtns) actionBtns.style.display = 'flex';
    if (notesCard) notesCard.style.display = 'block';

    if (extractedBadge) extractedBadge.innerText = 'AI Extracted: ' + (data.lead.extractedInfo || 'N/A');
    if (notesInput) notesInput.value = data.lead.manualNotes || '';

    if (feed) {
      if (data.messages.length === 0) {
        feed.innerHTML = '<div style="text-align:center; padding:40px; color:var(--text-muted); font-size:12px;">No message history recorded for this chat yet.</div>';
      } else {
        feed.innerHTML = data.messages.map(m => `
          <div class="transcript-bubble ${m.isFromMe ? 'agent' : 'user'}">
            <div>${escapeHTML(m.text)}</div>
            <div class="transcript-meta">
              <span>${escapeHTML(m.sender || (m.isFromMe ? 'Agent/Bot' : 'Customer'))}</span>
              <span>•</span>
              <span>${escapeHTML(m.time || '')}</span>
            </div>
          </div>
        `).join('');
        feed.scrollTop = feed.scrollHeight;
      }
    }
  }

  if ($('memory-contact-search')) {
    $('memory-contact-search').addEventListener('input', renderMemoryContactsList);
  }

  if ($('btn-refresh-memory-tab')) {
    $('btn-refresh-memory-tab').addEventListener('click', () => {
      loadMemoryTabUI();
      toast('Memory ledger refreshed!', 'info');
    });
  }

  if ($('btn-save-memory-note')) {
    $('btn-save-memory-note').addEventListener('click', async () => {
      if (!activeSelectedMemoryContact) return;
      const note = $('memory-manual-notes-input') ? $('memory-manual-notes-input').value.trim() : '';
      const { leads = [] } = await getStorage('leads');
      
      const leadIdx = leads.findIndex(l => l.chatName === activeSelectedMemoryContact);
      if (leadIdx !== -1) {
        leads[leadIdx].manualNotes = note;
      } else {
        leads.push({
          chatName: activeSelectedMemoryContact,
          customerName: activeSelectedMemoryContact,
          manualNotes: note,
          status: 'New'
        });
      }

      await setStorage({ leads });
      if (allMemoryLedgersCache[activeSelectedMemoryContact]) {
        allMemoryLedgersCache[activeSelectedMemoryContact].lead.manualNotes = note;
      }
      toast('Manual memory note saved!', 'success');
    });
  }

  if ($('btn-export-transcript')) {
    $('btn-export-transcript').addEventListener('click', () => {
      if (!activeSelectedMemoryContact || !allMemoryLedgersCache[activeSelectedMemoryContact]) return;
      const data = allMemoryLedgersCache[activeSelectedMemoryContact];
      const lines = [
        `UNREAL TALKER PRO — CHAT MEMORY TRANSCRIPT`,
        `Contact: ${data.chatName}`,
        `Messages Recorded: ${data.messages.length}`,
        `Extracted Info: ${data.lead.extractedInfo || 'N/A'}`,
        `Manual Notes: ${data.lead.manualNotes || 'None'}`,
        `----------------------------------------\n`
      ];

      data.messages.forEach(m => {
        lines.push(`[${m.time || 'HH:MM'}] ${m.isFromMe ? 'Agent/Bot' : 'Customer'}: ${m.text}`);
      });

      const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Memory_${data.chatName.replace(/[^a-zA-Z0-9]/g, '_')}.txt`;
      a.click();
      URL.revokeObjectURL(url);
      toast('Transcript exported to file!', 'success');
    });
  }

  if ($('btn-delete-contact-memory')) {
    $('btn-delete-contact-memory').addEventListener('click', (e) => {
      if (!activeSelectedMemoryContact || !allMemoryLedgersCache[activeSelectedMemoryContact]) return;
      armTwoClickConfirm(e.currentTarget, async () => {
        if (!activeSelectedMemoryContact || !allMemoryLedgersCache[activeSelectedMemoryContact]) return;
        const data = allMemoryLedgersCache[activeSelectedMemoryContact];
        await new Promise(resolve => chrome.storage.local.remove([data.key], resolve));
        toast('Contact memory deleted.', 'info');
        
        delete allMemoryLedgersCache[activeSelectedMemoryContact];
        activeSelectedMemoryContact = null;

        const nameEl = $('memory-selected-contact-name');
        const metaEl = $('memory-selected-contact-meta');
        const actionBtns = $('memory-action-btns');
        const notesCard = $('memory-notes-card');
        const feed = $('memory-transcript-feed');

        if (nameEl) nameEl.innerText = 'Select a contact';
        if (metaEl) metaEl.innerText = 'Select any contact from the left menu to view transcript & memory';
        if (actionBtns) actionBtns.style.display = 'none';
        if (notesCard) notesCard.style.display = 'none';
        if (feed) feed.innerHTML = '<div style="text-align:center; padding:60px; color:var(--text-muted); font-size:13px;">👈 Select a contact to inspect their conversation transcript.</div>';

        renderMemoryContactsList();
      }, 'Confirm Delete?');
    });
  }

  // ═══════════════════════════════════════════════════════
  //  7. LOGS
  // ═══════════════════════════════════════════════════════
  async function loadLogs() {
    const { logs = [] } = await getStorage('logs');
    const logsContainer = $('logs-container');
    if (!logsContainer) return;

    if (logs.length === 0) {
      logsContainer.innerHTML = '<div style="padding:16px; color:#64748b;">No system logs available yet.</div>';
      return;
    }

    logsContainer.innerHTML = '';
    const logFrag = document.createDocumentFragment();
    logs.slice(0, 120).forEach(log => {
      const div = document.createElement('div');
      div.style.marginBottom = '8px'; div.style.borderBottom = '1px solid #334155'; div.style.paddingBottom = '8px';
      const ts = escapeHTML(log.timestamp ? log.timestamp.slice(11, 19) : '');
      const level = escapeHTML((log.level || 'info').toUpperCase());
      const eventText = escapeHTML(log.event || '');
      const detailsText = log.details ? ' — ' + escapeHTML(JSON.stringify(log.details)) : '';
      div.innerHTML = `
        <span style="color:#94a3b8; margin-right:8px;">${ts}</span>
        <span style="color:${log.level === 'error' ? '#ef4444' : '#10b981'}; font-weight:bold; margin-right:8px;">[${level}]</span>
        <span style="color:#cbd5e1;">${eventText}${detailsText}</span>
      `;
      logFrag.appendChild(div);
    });
    logsContainer.appendChild(logFrag);
  }

  // ═══════════════════════════════════════════════════════
  //  8. INITIALIZATION EXECUTION (Lazy-load hidden tabs)
  // ═══════════════════════════════════════════════════════
  loadSettings();
  loadContextWindowSettings();
  loadAutoReplySettings();
  loadBlocklistUI();
  loadSnippetsUI();
  loadFollowUpJobs();
  refreshDashboard();

  // Auto-refresh live stats every 30s only when page and target tab are visible
  setInterval(() => {
    if (document.hidden) return;
    if (isTabVisible('tab-dashboard')) refreshDashboard();
    if (isTabVisible('tab-logs')) loadLogs();
  }, 30000);

  // Keyboard shortcut: Ctrl+Enter to generate draft from draft tab
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      const generateBtn = document.getElementById('btn-generate');
      if (generateBtn && !generateBtn.disabled) generateBtn.click();
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

import { getStorage, setStorage } from './storage.js';

document.addEventListener('DOMContentLoaded', async () => {
  const toggle = document.getElementById('bot-toggle');
  const importToggle = document.getElementById('import-crawl-toggle');
  const importSub = document.getElementById('import-crawl-sub');
  const dot = document.getElementById('status-dot');
  const text = document.getElementById('status-text');
  const openStudio = document.getElementById('open-studio');
  const openWa = document.getElementById('open-wa');
  const btnSidepanel = document.getElementById('btn-sidepanel');
  const providerLabel = document.getElementById('active-provider-label');
  const modeLabel = document.getElementById('active-mode-label');

  // Load state
  const data = await getStorage(['botEnabled', 'autoReplyEnabled', 'importCrawlEnabled', 'importCrawlerStats', 'providerInfo', 'savedIndustryMode']);
  const isEnabled = !!(data.botEnabled || data.autoReplyEnabled);
  const isImporting = !!data.importCrawlEnabled;
  if (toggle) toggle.checked = isEnabled;
  if (importToggle) importToggle.checked = isImporting;
  updateStatus(isEnabled, isImporting, data.importCrawlerStats);

  // Update info badges
  updateInfoBadges(data);

  // Toggle Listener - save both keys so popup & dashboard stay in sync
  if (toggle) {
    toggle.addEventListener('change', async (e) => {
      const active = e.target.checked;
      await setStorage({ botEnabled: active, autoReplyEnabled: active });
      updateStatus(active, importToggle ? importToggle.checked : false);
    });
  }

  if (importToggle) {
    importToggle.addEventListener('change', async (e) => {
      const active = e.target.checked;
      const updates = { importCrawlEnabled: active };
      if (active) {
        updates.importCrawlerStats = { scannedCount: 0, syncedCount: 0, failedCount: 0, status: 'running', running: true, startedAt: new Date().toISOString() };
      }
      await setStorage(updates);
      updateStatus(toggle ? toggle.checked : false, active);
    });
  }

  // Open / Focus WhatsApp Web
  if (openWa) {
    openWa.addEventListener('click', async (e) => {
      e.preventDefault();
      try {
        const tabs = await chrome.tabs.query({ url: '*://web.whatsapp.com/*' });
        if (tabs && tabs.length > 0) {
          await chrome.tabs.update(tabs[0].id, { active: true });
          if (tabs[0].windowId) {
            await chrome.windows.update(tabs[0].windowId, { focused: true });
          }
        } else {
          await chrome.tabs.create({ url: 'https://web.whatsapp.com/' });
        }
      } catch (_) {
        chrome.tabs.create({ url: 'https://web.whatsapp.com/' });
      }
    });
  }

  // Open Full Studio Dashboard
  if (openStudio) {
    openStudio.addEventListener('click', (e) => {
      e.preventDefault();
      chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
    });
  }

  // Open Side Panel
  if (btnSidepanel) {
    btnSidepanel.addEventListener('click', async (e) => {
      e.preventDefault();
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab && chrome.sidePanel && chrome.sidePanel.open) {
          await chrome.sidePanel.open({ tabId: tab.id });
          window.close();
        } else {
          chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
        }
      } catch (err) {
        chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
      }
    });
  }

  function updateStatus(isActive, isImporting = false, crawlStats = null) {
    if (dot && text) {
      if (isImporting) {
        dot.className = 'dot active';
        text.innerText = 'Crawling → Sheet';
        text.style.color = '#2563eb';
      } else if (isActive) {
        dot.className = 'dot active';
        text.innerText = 'Active & Replying';
        text.style.color = 'var(--success)';
      } else {
        dot.className = 'dot';
        text.innerText = 'Standby (Manual)';
        text.style.color = 'var(--text-muted)';
      }
    }
    if (importSub) {
      if (isImporting) {
        const scanned = (crawlStats && crawlStats.scannedCount) || 0;
        const synced = (crawlStats && crawlStats.syncedCount) || 0;
        importSub.innerText = `Scanning live (${scanned} scanned, ${synced} synced)`;
      } else {
        importSub.innerText = 'Scan chats → Google Sheet (No Replies)';
      }
    }
  }

  function updateInfoBadges(storage) {
    if (providerLabel) {
      const pInfo = storage.providerInfo;
      if (pInfo && pInfo.provider) {
        const pName = pInfo.provider.toUpperCase();
        const model = pInfo.model ? ` (${pInfo.model})` : '';
        providerLabel.innerText = `${pName}${model}`;
        providerLabel.title = `${pName}${model}`;
      } else {
        providerLabel.innerText = 'Not Configured';
      }
    }

    if (modeLabel) {
      const mode = storage.savedIndustryMode || 'custom';
      modeLabel.innerText = mode.replace('_', ' ').replace(/\b\w/g, l => l.toUpperCase());
    }
  }

  // Sync real-time updates from dashboard or background
  chrome.storage.onChanged.addListener(async (changes, namespace) => {
    if (namespace === 'local') {
      if (changes.botEnabled || changes.autoReplyEnabled || changes.importCrawlEnabled || changes.importCrawlerStats) {
        const current = await getStorage(['botEnabled', 'autoReplyEnabled', 'importCrawlEnabled', 'importCrawlerStats']);
        const active = !!(current.botEnabled && current.autoReplyEnabled);
        const importing = !!current.importCrawlEnabled;
        if (toggle) toggle.checked = active;
        if (importToggle) importToggle.checked = importing;
        updateStatus(active, importing, current.importCrawlerStats);
      }
      if (changes.providerInfo || changes.savedIndustryMode) {
        const updated = await getStorage(['providerInfo', 'savedIndustryMode']);
        updateInfoBadges(updated);
      }
    }
  });
});

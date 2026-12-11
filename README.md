# Unreal Talker Pro (v2.5.0)

**Unreal Talker Pro** is a high-performance, production-ready WhatsApp AI Copilot and Autonomous Assistant Chrome extension. It integrates directly into [WhatsApp Web](https://web.whatsapp.com/), providing real-time AI reply drafting, automated multi-turn conversation handling, CRM lead extraction, media vault asset dispatch, and persistent conversation memory.

---

## 🌟 Key Features

- **Multi-Provider LLM Engine**:
  - **Local Privacy**: **LM Studio** (`localhost:1234`) and **Ollama** (`localhost:11434`) with automated context-window budgeting and thought-block stripping.
  - **Cloud Pioneers**: **OpenAI** (`gpt-4o`, `gpt-4o-mini`, `o1`, `o3-mini`), **Anthropic Claude** (`claude-3-5-sonnet`), **Google Gemini** (`gemini-1.5-flash`, `gemini-2.0-flash`), **DeepSeek** (`deepseek-chat`, `deepseek-reasoner`), and **OpenRouter**.
- **100% Unlocked & Private**: Runs directly on your device. Zero external licensing servers, zero telemetry blockers, and zero forced cloud dependencies.
- **Seamless WhatsApp Web Integration**:
  - Live **Auto-Draft Button** (`✨ Auto-Draft`) directly on the chat composer.
  - Floating status pill & dashboard launcher in the top-left corner.
  - Resilient DOM message scraper with 5-layer sender detection (agent vs. customer).
  - Multi-input Draft insertion supporting modern WhatsApp Web Lexical & DraftJS editors.
- **Autonomous & Manual Modes**:
  - **Auto-Reply Engine**: Unread message scanning, human typing delay simulation, business hours guardrails, and burst rate-limiting.
  - **Copilot Studio**: Review drafts, edit tone, and insert with one click.
- **Infinite Chat Ledger & CRM Memory**:
  - Automatically records conversation history per contact.
  - Real-time customer intent scoring & automatic lead extraction (Destination, Budget, Requirements, etc.).
  - Direct 1-click **CSV Export** (UTF-8 BOM formatted for Excel & Indian languages).
  - Direct **Google Sheets & Webhook Sync** support.
- **Media Vault & Quick Snippets**:
  - Automatically dispatch brochures, price lists, or PDFs when customers trigger specific keywords.
  - Pre-saved quick reply templates for rapid customer support.
- **Modern Glassmorphic UI**:
  - Full-page Studio Dashboard (`dashboard.html`), Chrome Side Panel, and compact Toolbar Popup (`popup.html`).
  - Dark Mode and Light Mode with live 7-day message analytics.

---

## 🚀 Installation Guide

### Option 1: Load Unpacked (Recommended for Development)
1. Open Google Chrome and navigate to `chrome://extensions/`.
2. Toggle on **Developer mode** in the top-right corner.
3. Click **Load unpacked** in the top-left corner.
4. Select the project folder (where `manifest.json` is located).
5. Unreal Talker Pro will appear in your extensions list! Pin it to your Chrome toolbar.

### Option 2: Install from ZIP
1. Run `npm run package` (or `./build-zip.ps1`) to generate a ZIP package in `dist/`, or download a release ZIP.
2. Unzip it to a convenient folder on your computer.
3. In Chrome (`chrome://extensions/`), ensure Developer mode is enabled.
4. Click **Load unpacked** and select the unzipped directory.

---

## ⚙️ Quick Start Setup

1. **Configure Your LLM Provider**:
   - Click the extension icon in your toolbar and choose **Open Full Studio Dashboard**.
   - Navigate to **Settings & AI** tab.
   - Choose your LLM Provider:
     - **LM Studio**: Set Base URL to `http://127.0.0.1:1234`. Click *Fetch Models* and pick your loaded model.
     - **Ollama**: Set Base URL to `http://127.0.0.1:11434`. Click *Fetch Models*.
     - **OpenAI / Claude / Gemini / DeepSeek**: Paste your API Key, select or type your preferred model name.
   - Click **Test Connection** (you should see a green `Connected` badge) and click **Save Settings**.
2. **Open WhatsApp Web**:
   - Go to [https://web.whatsapp.com/](https://web.whatsapp.com/).
   - Click any conversation.
   - You will see the floating **✨ Auto-Draft** button hovering right above the message box.
   - Click it to draft a context-aware AI reply instantly!

---

## 🛡️ Privacy & Security

- All API keys and chat histories are stored securely in your browser's private local storage (`chrome.storage.local`).
- When using local models (LM Studio / Ollama), your messages never leave your machine.
- No remote telemetry or third-party license servers are pinged.

---

## 📁 File Structure

```text
├── manifest.json         # Chrome MV3 manifest with modern icons & permissions
├── background.js        # Background service worker (ledger, alarms, LLM dispatcher)
├── content.js           # WhatsApp Web content script (DOM scraper & HUD buttons)
├── popup.html / .js     # Quick action toolbar popup
├── dashboard.html / .js # Full-featured studio workspace & CRM explorer
├── dashboard.css        # Responsive dark/light theme stylesheet
├── index.js             # LLM provider router & context assembler
├── lmstudio.js          # LM Studio connector with context trimming & thought-stripping
├── ollama.js            # Ollama local connector
├── openai.js            # OpenAI connector (supports GPT-4o, o1, o3)
├── claude.js            # Anthropic Claude connector with strict turn alternation
├── gemini.js            # Google Gemini connector with multi-turn merging
├── deepseek.js          # DeepSeek connector (Chat & Reasoner)
├── openrouter.js        # OpenRouter unified cloud connector
├── local-compatible.js  # Generic OpenAI-compatible local endpoints (vLLM, etc.)
├── prompts.js           # Industry prompt templates & temporal clock injection
├── storage.js           # Chrome storage wrapper
├── logger.js            # Internal logging utility
├── csv.js               # UTF-8 BOM CSV lead exporter
├── followup.js          # Smart follow-up scheduler
├── icons/               # High-res extension icons (16, 32, 48, 128 px)
└── package.json         # Extension package configuration
```

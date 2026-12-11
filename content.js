/**
 * Unreal Talker Pro – WhatsApp Web Content Script
 * Standalone IIFE – no ES module imports.
 */
(function () {
  'use strict';

  function deduplicateRepetitiveText(text) {
    if (!text || typeof text !== 'string') return text;
    let s = text.trim();
    
    s = s.replace(/\\n/g, '\n').replace(/\n{3,}/g, '\n\n');
    s = s.replace(/\*\*([^*]+)\*\*/g, '*$1*');

    let regexLp;
    try { regexLp = new RegExp('[\\p{L}\\p{N}]', 'u'); } 
    catch(e) { regexLp = /[a-z0-9]/i; }
    
    const isLetterOrNumber = (char) => regexLp.test(char);

    let hasDuplicate = true;
    let loopCount = 0;
    while (hasDuplicate && loopCount < 10) {
      hasDuplicate = false;
      loopCount++;
      
      let normS = '';
      let map = [];
      let origIndex = 0;
      
      for (const char of s) {
        if (isLetterOrNumber(char)) {
          const lowerChar = char.toLowerCase();
          for (let i = 0; i < lowerChar.length; i++) {
            normS += lowerChar[i];
            map.push(origIndex);
          }
        }
        origIndex += char.length;
      }
      
      if (normS.length < 15) break;

      const match = normS.match(/(.{15,})\1/);
      if (match) {
        const repeatedText = match[1];
        const startIndexInNorm = match.index;
        const midIndexInNorm = match.index + repeatedText.length;
        const endIndexInNorm = match.index + repeatedText.length * 2;
        
        const origStartIndex = map[startIndexInNorm];
        const origMidIndex = map[midIndexInNorm];
        const origEndIndex = endIndexInNorm < map.length ? map[endIndexInNorm] : s.length;
        
        if (origStartIndex !== undefined && origMidIndex !== undefined && origEndIndex !== undefined) {
          s = s.substring(0, origMidIndex) + s.substring(origEndIndex);
          hasDuplicate = true;
        }
      }
    }

    s = s.trim();

    const sentences = s.split(/(?<=[.?!।\n])\s+/);
    if (sentences.length >= 2) {
      let deduped = [];
      for (let i = 0; i < sentences.length; i++) {
        const curr = sentences[i].trim();
        const prev = deduped.length > 0 ? deduped[deduped.length - 1].trim() : null;
        if (curr && curr !== prev) deduped.push(curr);
      }
      if (deduped.length > 0 && deduped.length < sentences.length) {
        s = deduped.join(' ');
      }
    }

    return s;
  }

  /* ------------------------------------------------------------------ */
  /*  1. WhatsAppDOM – helpers for reading / writing the WA Web DOM     */
  /* ------------------------------------------------------------------ */
  window.utpRecentOutgoingTexts = window.utpRecentOutgoingTexts || new Set();

  /**
   * Multi-Signal Bulletproof Sender Detection (Agent/Outgoing vs Customer/Incoming)
   * Evaluates all structural indicators: CSS classes, status checkmarks, data-id,
   * copyable metadata, and recent outgoing message memory.
   */
  function detectMessageSender(bubble, cleanContent, currentChatName) {
    if (!bubble) return false;

    // Signal 1: Delivery Status Checkmarks & Receipts
    // CRITICAL: Delivery checkmarks (sent, delivered, read, clock) physically ONLY exist on outgoing messages.
    // They NEVER exist on incoming messages in WhatsApp Web.
    var checkElements = Array.from(bubble.querySelectorAll(
      '[data-icon*="check"], [data-icon*="dblcheck"], [data-icon="msg-time"], ' +
      '[data-icon="wds-ic-read"], [data-testid="msg-check"], [data-testid="msg-dblcheck"], ' +
      '[data-testid="status-check"], [data-testid="status-dblcheck"], [data-testid="status-time"], ' +
      '[data-icon="status-time"], [data-icon="status-check"], [data-icon="status-dblcheck"]'
    )).filter(function(el) { 
      return !el.closest('div[data-testid="quoted-message"], [class*="quoted"]'); 
    });

    var svgTitles = Array.from(bubble.querySelectorAll('svg title')).filter(function(t) {
      return !t.closest('div[data-testid="quoted-message"], [class*="quoted"]');
    });

    var hasCheckmarks = checkElements.length > 0 || svgTitles.some(function(t) {
      var txt = (t.textContent || '').toLowerCase();
      return txt.includes('read') || txt.includes('sent') || txt.includes('delivered') || txt.includes('clock');
    });

    if (hasCheckmarks) {
      return true;
    }

    // Signal 2: Bot's Verified Recent Outgoing Memory
    var normalizedClean = (cleanContent || '').toLowerCase().replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
    if (normalizedClean && window.utpRecentOutgoingTexts && window.utpRecentOutgoingTexts.size > 0) {
      for (var sentItem of window.utpRecentOutgoingTexts) {
        var cleanSent = (sentItem || '').toLowerCase().replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
        if (cleanSent && (cleanSent === normalizedClean || (normalizedClean.length >= 15 && (cleanSent.includes(normalizedClean) || normalizedClean.includes(cleanSent))))) {
          return true;
        }
      }
    }

    // Signal 3: Structural Directional Classes (.message-out vs .message-in)
    var isOutClass = !!(
      bubble.classList.contains('message-out') ||
      bubble.closest('.message-out, [class*="message-out"]') ||
      bubble.querySelector('.message-out, [class*="message-out"]')
    );
    var isInClass = !!(
      bubble.classList.contains('message-in') ||
      bubble.closest('.message-in, [class*="message-in"]') ||
      bubble.querySelector('.message-in, [class*="message-in"]')
    );

    if (isOutClass && !isInClass) {
      return true;
    }
    if (isInClass && !isOutClass) {
      return false;
    }

    // Signal 4: Message data-id Attribute (true_... = outgoing, false_... = incoming)
    var dataIdEl = bubble.getAttribute('data-id') ? bubble : 
                   (bubble.closest('[data-id]') || bubble.querySelector('[data-id]') || bubble.parentElement);
    var dataId = (dataIdEl && dataIdEl.getAttribute('data-id')) || '';
    if (dataId.startsWith('true_') || dataId.includes('_true_') || dataId.includes('true_')) {
      return true;
    }
    if (dataId.startsWith('false_') || dataId.includes('_false_') || dataId.includes('false_')) {
      return false;
    }

    // Signal 5: Copyable metadata [time, date] SenderName:
    var preTextEl = bubble.querySelector('div.copyable-text[data-pre-plain-text]') ||
                    (bubble.hasAttribute && bubble.hasAttribute('data-pre-plain-text') ? bubble : null);
    var preText = preTextEl ? preTextEl.getAttribute('data-pre-plain-text') : '';
    if (preText) {
      var lowerPre = preText.toLowerCase();

      var youKeywords = [
        '] you:', '] you :', 
        '] आप:', '] आप :', 
        '] તમે:', '] તમે :', 
        '] तुम्ही:', '] तुम्ही :', 
        '] aap:', '] tame:', '] tumhi:', '] tu:', 
        '] tú:', '] vous:', '] du:'
      ];
      if (youKeywords.some(function(kw) { return lowerPre.includes(kw); })) {
        return true;
      }

      var botKeywords = ['unreal talker', 'talker', 'ai assistant', 'sales consultant', 'agent'];
      if (botKeywords.some(function(kw) { return lowerPre.includes(kw); })) {
        return true;
      }

      var cleanTargetChat = (currentChatName || '').replace(/[^\w\s]/g, '').trim().toLowerCase();
      if (cleanTargetChat && cleanTargetChat.length >= 3) {
        var cleanPre = lowerPre.replace(/[^\w\s]/g, '');
        if (cleanPre.includes(cleanTargetChat)) {
          return false;
        }
      }
    }

    // Fallback based on weaker structural clues
    if (isOutClass) return true;
    if (isInClass) return false;

    return false;
  }
  window.detectMessageSender = detectMessageSender;

  var WhatsAppDOM = {

    /** Return the name shown in the currently-open chat header. */
    getChatName: function () {
      return this.getChatContext().chatName;
    },

    getChatContext: function () {
      let chatContext = { chatName: 'Unknown', contactInfo: '', messages: [] };
      
      // 1. Target the primary header title attribute to bypass the subtitle elements
      let mainHeader = document.querySelector('#main header');
      if (mainHeader) {
          // Look for the element that physically holds the title text
          let titleEl = mainHeader.querySelector('span[title][dir="auto"], div[title][dir="auto"]');
          if (titleEl) {
              chatContext.chatName = titleEl.getAttribute('title') || titleEl.textContent || '';
          } else {
              // Fallback
              let nameEl = mainHeader.querySelector('span[dir="auto"]');
              if (nameEl) chatContext.chatName = nameEl.textContent || '';
          }
          
          // 2. HARD FILTER: If WhatsApp still forces a status string, scrub it
          const invalidNames = ['online', 'last seen', 'typing...', 'business account', 'click here'];
          if (invalidNames.some(invalid => chatContext.chatName.toLowerCase().includes(invalid))) {
              // Dig deeper to find the actual phone number div
              let alternateName = mainHeader.querySelector('div[role="button"] span[title]');
              if (alternateName) chatContext.chatName = alternateName.getAttribute('title');
          }
      }

      // Extract real phone number when visible in header or @c.us message JIDs
      var extractedPhone = this.extractPhoneNumber();
      chatContext.phoneNumber = extractedPhone || '';
      chatContext.contactInfo = extractedPhone || chatContext.chatName;
      
      // Attach the messages using our unbreakable data-id scraper
      chatContext.messages = this.getMessages();
      
      return chatContext;
    },

    /**
     * Scrape every visible message bubble and return a structured array.
     * @returns {{sender:string, time:string, text:string, isFromMe:boolean}[]}
     */
    getMessages: function () {
      // Select message containers inside the main chat window
      // Limit to last 20 raw elements — WhatsApp virtualises older ones anyway
      var rawBubbles = Array.from(document.querySelectorAll('#main div[role="row"] > div, #main div[data-testid="msg-container"]')).slice(-20);
      
      // 2. O(n) deduplication using a WeakSet — replaces the O(n²) .some() loop
      var seen = new WeakSet();
      var uniqueBubbles = rawBubbles.filter(function(b) {
        if (seen.has(b)) return false;
        seen.add(b);
        var p = b.parentElement;
        while (p) { if (seen.has(p)) return false; p = p.parentElement; }
        return true;
      });
      
      // 3. Filter out WhatsApp system/encryption/business warnings
      // Prefer textContent over innerText to avoid synchronous layout reflows
      var validBubbles = uniqueBubbles.filter(b => {
          var text = (b.textContent || b.innerText || '').toLowerCase();
          if (text.trim() === '') return false;

          // Only block SPECIFIC long phrases that are unmistakably WhatsApp UI junk.
          // Short words like 'block' or 'report' must NOT be here — they match real messages.
          const systemJunk = [
              'end-to-end encrypted',
              'messages and calls are end-to-end',
              'secure service from meta',
              'this business uses a secure service',
              'not a contact. click for options',
              'no common groups with this contact',
              'use safety tools to report',
              'add to contacts',
              'waiting for this message. this may take a while',
              'this is a business account',
              'hi! please let us know how we can help you',
              'tap for more info'
          ];

          // If the bubble contains ANY of these specific UI strings, throw it out
          return !systemJunk.some(junk => text.includes(junk));
      });
      
      var bubbles = validBubbles.slice(-15); // Use last 15 messages for richer context

      // Cache the chat header name ONCE outside the bubble loop (avoids one querySelector per bubble)
      var chatHeaderEl = document.querySelector('#main header span[title], #main header span[dir="auto"]');
      var currentChat = (chatHeaderEl && (chatHeaderEl.getAttribute('title') || chatHeaderEl.textContent || '')).trim();

      var results = [];
      bubbles.forEach(function (bubble) {
        var text = '';

        // 1. AVOID QUOTED TEXT: Prioritize the actual copyable-text container
        var copyableContainer = bubble.querySelector('div.copyable-text[data-pre-plain-text]');
        if (copyableContainer) {
            // Inside the copyable container, grab only span.selectable-text (NOT span[dir="ltr"] which quoted headers also use)
            var selectable = copyableContainer.querySelector('span.selectable-text');
            if (selectable) text = (selectable.textContent || selectable.innerText || '').trim();
        }

        // Fallback: Grab ALL selectable-text spans and use the LAST one (new msg is always after quoted block)
        if (!text) {
            var textNodes = Array.from(bubble.querySelectorAll('span.selectable-text'));
            if (textNodes.length > 0) {
                var lastNode = textNodes[textNodes.length - 1];
                text = (lastNode.textContent || lastNode.innerText || '').trim();
            } else if (bubble.querySelector('[data-icon*="image"], [data-icon*="video"], [data-icon*="audio"]')) {
                text = '[Media/Voice Message]';
            } else {
                text = (bubble.textContent || bubble.innerText || '').replace(/\d{1,2}:\d{2}\s*(AM|PM)?/i, '').trim();
            }
        }

        text = text.trim();
        if (!text || text === '') return;
        if (text.length > 800) text = text.substring(0, 800) + '... [Text truncated]';
        
        // Prevent sending bubbles that only say "Customer:" with no actual text
        var cleanContent = text.replace(/^(Agent|Customer):\s*/i, '').trim();
        if (!cleanContent) return;

        // 2. MULTI-SIGNAL BULLETPROOF SENDER DETECTION (AGENT vs CUSTOMER)
        // currentChat is cached once above the loop — no per-bubble querySelector
        var isFromMe = detectMessageSender(bubble, cleanContent, currentChat);

        var time = '';
        var timeEl = bubble.querySelector('span[data-testid="msg-time"], div[data-pre-plain-text]');
        if (timeEl) time = (timeEl.getAttribute('data-pre-plain-text') || timeEl.textContent).trim();

        var sender = isFromMe ? 'Agent' : 'Customer';
        results.push({ sender: sender, time: time, text: sender + ': ' + cleanContent, isFromMe: isFromMe });
      });

      return results;
    },

    /** Quick count of message bubbles. Scoped to #main to avoid traversing entire document */
    getMessageCount: function () {
      var root = document.querySelector('#main') || document;
      return root.querySelectorAll('div.message-in, div.message-out').length;
    },

    /** Detect group chats by looking for common group indicators. */
    isGroupChat: function () {
      try {
        if (document.querySelector('span[data-testid="group-subject"], span[data-testid="conversation-group-details"]')) return true;
        var header = document.querySelector('#main header');
        if (header) {
          var text = (header.textContent || '').toLowerCase();
          if (text.includes('participants') || text.includes('members') || text.includes('group') || text.includes('community') || text.indexOf(', ') !== -1) return true;
          if (header.querySelector('[data-testid="default-group"], [data-icon="default-group"], [data-icon="community"]')) return true;
        }
      } catch (e) {}
      return false;
    },

    /**
     * Insert draft text into the compose box without sending.
     * Guaranteed single insertion by relying on event handling interception.
     * @param {string} text
     */
    insertDraft: function (text) {
      try {
        if (!text || typeof text !== 'string') return false;
        text = deduplicateRepetitiveText(text);

        // Prioritize finding the editor inside the Media Preview Overlay (which sits over the UI)
        var editor = document.querySelector('div[role="dialog"] div[contenteditable="true"], [data-testid="drawer-middle"] div[contenteditable="true"]') ||
                     document.querySelector('#main footer div[contenteditable="true"]') ||
                     document.querySelector('#main div[contenteditable="true"]') ||
                     (document.activeElement && document.activeElement.matches('#main div[contenteditable="true"], div[role="dialog"] div[contenteditable="true"]') ? document.activeElement : null);

        if (!editor) return false;

        editor.focus();

        // If the editor already contains this exact text, avoid redundant re-insertion
        var currentText = (editor.textContent || '').trim();
        if (currentText === text.trim()) {
          return true;
        }

        // Select all existing content in the editor so we cleanly replace instead of appending
        try {
          var sel = window.getSelection();
          var range = document.createRange();
          range.selectNodeContents(editor);
          sel.removeAllRanges();
          sel.addRange(range);
        } catch (selErr) { /* ignore selection errors */ }

        // Create standard ClipboardEvent paste (native Lexical format)
        var dataTransfer = new DataTransfer();
        dataTransfer.setData('text/plain', text);
        var pasteEvent = new ClipboardEvent('paste', {
          clipboardData: dataTransfer,
          bubbles: true,
          cancelable: true
        });

        // Lexical editor will typically call e.preventDefault() if it handles the paste successfully.
        // dispatchEvent returns FALSE if preventDefault() was called.
        var wasHandledByFramework = !editor.dispatchEvent(pasteEvent);

        // Fallback ONLY if the framework ignored the paste event
        if (!wasHandledByFramework) {
          try {
            document.execCommand('insertText', false, text);
          } catch (cmdErr) {
            console.warn('[UTP] execCommand failed:', cmdErr);
          }
        }

        // Final fallback to textContent if DOM is incredibly broken
        setTimeout(function() {
          var finalContent = (editor.textContent || '').trim();
          var prefix = text.substring(0, Math.min(15, text.length)).trim();
          if (!finalContent || !finalContent.includes(prefix)) {
            editor.textContent = text;
            editor.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }, 100);

        return true;
      } catch (e) {
        console.error('[UTP] Failed to insert draft text:', e);
        return false;
      }
    },

    /** Read current text inside WhatsApp Web compose box. */
    getDraft: function () {
      try {
        var editor = document.querySelector('div[role="dialog"] div[contenteditable="true"], [data-testid="drawer-middle"] div[contenteditable="true"]') ||
                     document.querySelector('#main footer div[contenteditable="true"]') ||
                     document.querySelector('#main div[contenteditable="true"]');
        return editor ? (editor.innerText || editor.textContent || '').trim() : '';
      } catch (e) {
        return '';
      }
    },

    /** Extract best available phone number from header, DOM JIDs (@c.us), or sidebar row. */
    extractPhoneNumber: function (rowEl) {
      try {
        var cleanPhone = function (raw) {
          if (!raw) return '';
          var s = String(raw).trim();
          var digits = s.replace(/\D/g, '');
          if (digits.length < 7 || digits.length > 15) return '';
          // Only accept strings that are phone-like (mostly digits/+/-/spaces)
          if (/^[+\d\s\-().]{7,24}$/.test(s)) {
            return s.startsWith('+') ? '+' + digits : (digits.length >= 10 ? '+' + digits : digits);
          }
          return '';
        };

        // 1. Header title & subtitle
        var mainHeader = document.querySelector('#main header');
        if (mainHeader) {
          var headerTitle = mainHeader.querySelector('span[title][dir="auto"], div[title][dir="auto"], span[dir="auto"]');
          var fromTitle = cleanPhone(headerTitle ? (headerTitle.getAttribute('title') || headerTitle.textContent) : '');
          if (fromTitle) return fromTitle;
        }

        // 2. Scan #main message bubble data-id attributes for @c.us / @s.whatsapp.net JIDs
        var msgNodes = Array.from(document.querySelectorAll('#main [data-id]'));
        for (var i = msgNodes.length - 1; i >= 0; i--) {
          var dataId = msgNodes[i].getAttribute('data-id') || '';
          var jidMatch = dataId.match(/(?:^|_)(?:true|false)_(\d{7,15})@(?:c\.us|s\.whatsapp\.net)/i) ||
                           dataId.match(/(\d{7,15})@(?:c\.us|s\.whatsapp\.net)/i);
          if (jidMatch && jidMatch[1]) {
            return '+' + jidMatch[1];
          }
        }

        // 3. Fallback: check sidebar row text if passed
        if (rowEl) {
          var rowNameEl = rowEl.querySelector('span[title], span[dir="auto"]');
          var fromRow = cleanPhone(rowNameEl ? (rowNameEl.getAttribute('title') || rowNameEl.textContent) : '');
          if (fromRow) return fromRow;
        }
      } catch (e) {}
      return '';
    },

    /** Briefly open Contact Info drawer to extract phone number & bio for saved contacts, then close. */
    extractContactDrawerInfo: async function () {
      var res = { phoneNumber: '', aboutBio: '' };
      try {
        var header = document.querySelector('#main header');
        if (!header) return res;
        var clickable = header.querySelector('div[role="button"], span[title], span[dir="auto"]') || header;
        simulateHumanClick(clickable);
        try { clickable.click(); } catch (e) {}

        var drawer = null;
        var start = Date.now();
        while (Date.now() - start < 1400) {
          await new Promise(function (r) { setTimeout(r, 150); });
          drawer = document.querySelector('div[data-testid="drawer-right"], div[data-testid="chat-info-drawer"], span[data-icon="x"]')?.closest('div[tabindex], section, aside') ||
                   document.querySelector('div[data-testid="drawer-right"]');
          if (!drawer) {
            // WhatsApp 3-column layout: drawer is typically the sibling pane after #main
            var mainEl = document.querySelector('#main');
            var parentRow = mainEl && mainEl.parentElement;
            if (parentRow && parentRow.children && parentRow.children.length > 2) {
              var candidate = parentRow.children[parentRow.children.length - 1];
              if (candidate && candidate !== mainEl && (candidate.textContent || '').length > 10) {
                drawer = candidate;
              }
            }
          }
          if (drawer && (drawer.textContent || '').length > 20) break;
        }

        if (drawer) {
          var drawerText = drawer.innerText || drawer.textContent || '';
          var phoneMatches = drawerText.match(/\+\d{1,4}(?:[\s.-]?\(?\d{2,5}\)?){2,4}/g);
          if (phoneMatches && phoneMatches.length > 0) {
            var best = phoneMatches[0].trim();
            var digits = best.replace(/\D/g, '');
            if (digits.length >= 7 && digits.length <= 15) {
              res.phoneNumber = '+' + digits;
            }
          }
          // Extract About / Business description line if present
          var aboutMatch = drawerText.match(/(?:About|Business account|Description)\s*\n+([^\n]{3,140})/i);
          if (aboutMatch && aboutMatch[1]) {
            res.aboutBio = aboutMatch[1].trim();
          }

          // Close Contact Info drawer cleanly without closing #main chat
          var closeBtn = drawer.querySelector('button[aria-label*="Close" i], span[data-icon="x"], button[data-testid="x"], [aria-label="Close"]');
          if (closeBtn) {
            var btnTarget = closeBtn.closest('button') || closeBtn;
            simulateHumanClick(btnTarget);
            try { btnTarget.click(); } catch (e) {}
            await new Promise(function (r) { setTimeout(r, 250); });
          }
        }
      } catch (e) {}
      return res;
    },

    /** Extract sidebar row metadata safely without mutating DOM. */
    getSidebarRowMeta: function (rowEl) {
      var meta = { chatName: '', lastChatTime: '', lastSidebarMessage: '', unreadCount: 0, isGroup: false, isUnsavedNumber: false };
      if (!rowEl) return meta;
      try {
        var nameEl = rowEl.querySelector('span[title], span[dir="auto"]');
        meta.chatName = nameEl ? (nameEl.getAttribute('title') || nameEl.textContent || '').trim() : '';
        meta.isGroup = !!(rowEl.querySelector('[data-icon="default-group"], [data-testid="default-group"], [data-icon="community"]') || meta.chatName.includes(', '));

        var digits = meta.chatName.replace(/\D/g, '');
        meta.isUnsavedNumber = /^[+\d\s\-().]{7,24}$/.test(meta.chatName) && digits.length >= 7;

        var timeEl = rowEl.querySelector('[data-testid="cell-frame-secondary"], div[class*="_ak8i"]');
        if (timeEl) {
          meta.lastChatTime = (timeEl.textContent || '').trim();
        } else {
          // Use span textContent walk instead of rowEl.innerText to avoid forced synchronous reflow
          var spans = rowEl.querySelectorAll('span');
          for (var si = 0; si < spans.length; si++) {
            var st = (spans[si].textContent || '').trim();
            if (/^(\d{1,2}:\d{2}\s*(?:AM|PM)?|Yesterday|Today|\d{1,2}\/\d{1,2}\/\d{2,4})$/i.test(st)) {
              meta.lastChatTime = st;
              break;
            }
          }
        }

        var previewEl = rowEl.querySelector('[data-testid="last-msg-status"]')?.parentElement || rowEl.querySelector('span[title]:not(:first-child)');
        if (previewEl) {
          meta.lastSidebarMessage = (previewEl.textContent || '').trim().slice(0, 180);
        }

        var unreadBadge = rowEl.querySelector('[data-testid="icon-unread-count"], [aria-label*="unread" i]');
        if (unreadBadge) {
          var numMatch = (unreadBadge.textContent || unreadBadge.getAttribute('aria-label') || '').match(/\d+/);
          meta.unreadCount = numMatch ? parseInt(numMatch[0], 10) : 1;
        }
      } catch (e) {}
      return meta;
    },

    /** Best-effort extraction of contact / chat metadata from the header. */
    getContactInfo: function () {
      var info = { name: '', status: '', avatar: '' };
      try {
        info.name = WhatsAppDOM.getChatName();

        var avatar = document.querySelector('#main header img[draggable="false"]');
        if (avatar) info.avatar = avatar.src;

        var header = document.querySelector('#main header');
        if (header) {
          var subtitle = header.querySelector('span[title]:nth-of-type(2)')
            || header.querySelector('div:nth-child(2) span[dir="auto"]');
          if (subtitle) {
            info.status = subtitle.textContent.trim();
          }
        }
      } catch (e) { /* swallow */ }
      return info;
    }
  };

  /* ------------------------------------------------------------------ */
  /*  2. Floating toggle button                                         */
  /* ------------------------------------------------------------------ */
  function injectToggleButton() {
    if (document.getElementById('utp-toggle-btn')) return;

    var btn = document.createElement('div');
    btn.id = 'utp-toggle-btn';

    btn.innerHTML =
      '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18" fill="none">' +
        '<rect x="1" y="3" width="16" height="11" rx="3" stroke="white" stroke-width="1.5" fill="none"/>' +
        '<circle cx="6" cy="8.5" r="1.2" fill="white"/>' +
        '<circle cx="12" cy="8.5" r="1.2" fill="white"/>' +
        '<path d="M5 15 L9 13 L4 13Z" fill="white"/>' +
      '</svg>' +
      '<span>UTP</span>';

    var s = btn.style;
    s.position        = 'fixed';
    s.top             = '12px';
    s.left            = '12px';
    s.zIndex          = '99999';
    s.display         = 'flex';
    s.alignItems      = 'center';
    s.gap             = '6px';
    s.padding         = '6px 14px';
    s.background      = 'linear-gradient(135deg, #00a884, #00c896)';
    s.color           = '#ffffff';
    s.borderRadius    = '20px';
    s.fontFamily      = "'Inter', sans-serif";
    s.fontSize        = '12px';
    s.fontWeight      = '700';
    s.boxShadow       = '0 2px 12px rgba(0,168,132,0.4)';
    s.cursor          = 'pointer';
    s.transition      = 'all 0.3s';
    s.userSelect      = 'none';
    s.border          = 'none';
    s.letterSpacing   = '0.5px';

    btn.addEventListener('mouseenter', function () {
      btn.style.transform = 'scale(1.05)';
      btn.style.boxShadow = '0 4px 18px rgba(0,168,132,0.6)';
    });
    btn.addEventListener('mouseleave', function () {
      btn.style.transform = 'scale(1)';
      btn.style.boxShadow = '0 2px 12px rgba(0,168,132,0.4)';
    });

    btn.addEventListener('click', function () {
      chrome.runtime.sendMessage({ action: 'toggleSidePanel' }, function (res) {
        if (chrome.runtime.lastError || (res && res.status === 'error')) {
          chrome.runtime.sendMessage({ action: 'openDashboard' });
        }
      });
    });

    document.body.appendChild(btn);
  }

  /* ------------------------------------------------------------------ */
  /*  3. MutationObserver – re-inject buttons if DOM is rebuilt          */
  /*  Debounced & skipped when tab hidden to eliminate idle CPU churn    */
  /* ------------------------------------------------------------------ */
  var _injectDebounceTimer = null;
  var observer = new MutationObserver(function () {
    if (document.hidden || _injectDebounceTimer) return;
    _injectDebounceTimer = setTimeout(function () {
      _injectDebounceTimer = null;
      if (document.hidden) return;
      if (!document.getElementById('utp-toggle-btn')) {
        injectToggleButton();
      }
      if (!document.getElementById('utp-manual-draft-btn') && document.querySelector('#main footer')) {
        injectManualGenerateButton();
      }
    }, 1200);
  });

  observer.observe(document.getElementById('app') || document.body, { childList: true, subtree: true });

  // Initial injection
  injectToggleButton();
  injectManualGenerateButton();

  /* ------------------------------------------------------------------ */
  /*  4. Message listener for side panel / background communication     */
  /* ------------------------------------------------------------------ */
  chrome.runtime.onMessage.addListener(function (message, _sender, sendResponse) {

    /* ---- getChatContext ---- */
    if (message.action === 'getChatContext') {
      try {
        var context = WhatsAppDOM.getChatContext();
        context.messageCount = WhatsAppDOM.getMessageCount();
        context.isGroup = WhatsAppDOM.isGroupChat();
        sendResponse({ status: 'success', data: context });
      } catch (err) {
        console.error('[UTP] getChatContext error:', err);
        sendResponse({ status: 'error', error: err.message });
      }
      return false;
    }

    /* ---- insertReplyDraft ---- */
    if (message.action === 'insertReplyDraft') {
      try {
        WhatsAppDOM.insertDraft(message.text || '');
        sendResponse({ status: 'success' });
      } catch (err) {
        console.error('[UTP] insertReplyDraft error:', err);
        sendResponse({ status: 'error', error: err.message });
      }
      return false;
    }

    /* ---- insertAndSendDraft ---- */
    if (message.action === 'insertAndSendDraft') {
      (async function () {
        try {
          if (WhatsAppDOM.isGroupChat()) {
            sendResponse({ status: 'error', error: 'Refused to send into a group chat.' });
            return;
          }
          var textToSend = (message.text || '').trim();
          if (!textToSend) {
            sendResponse({ status: 'error', error: 'Empty message text.' });
            return;
          }
          var expectedChat = WhatsAppDOM.getChatName();
          var inserted = WhatsAppDOM.insertDraft(textToSend);
          if (!inserted) {
            sendResponse({ status: 'error', error: 'No active WhatsApp compose box found.' });
            return;
          }
          await new Promise(function (r) { setTimeout(r, 250); });
          var sent = await autoSendDraft(null, expectedChat, textToSend);
          sendResponse(sent ? { status: 'success' } : { status: 'error', error: 'Send could not be verified.' });
        } catch (err) {
          sendResponse({ status: 'error', error: err.message });
        }
      })();
      return true;
    }

    /* ---- resetImportCrawlCache ---- */
    if (message.action === 'resetImportCrawlCache') {
      try {
        document.querySelectorAll('[data-utp-imported]').forEach(function (el) {
          el.removeAttribute('data-utp-imported');
        });
        _importCrawledList = [];
        _importCrawledSet.clear();
        _importCrawledLoaded = true;
        _importCrawledDirty = false;
        if (_importKeysFlushTimer) { clearTimeout(_importKeysFlushTimer); _importKeysFlushTimer = null; }
        window.utpRowFailCounts = {};
        window.utpRowFailOrder = [];
        window.utpSessionCrawlCount = 0;
        window.utpConsecutiveEmptyScrolls = 0;
        window.utpNextImportAllowedAt = 0;
        var chatContainer = document.querySelector('[aria-label="Chat list"], #pane-side');
        if (chatContainer && chatContainer.parentElement) {
          chatContainer.scrollTop = 0;
        }
        setAutoStatus('', '');
        sendResponse({ status: 'success' });
      } catch (err) {
        sendResponse({ status: 'error', error: err.message });
      }
      return false;
    }
  });

  /* ------------------------------------------------------------------ */
  /*  5. Auto Mode Loop & Status Indicator                              */
  /* ------------------------------------------------------------------ */
  var lastRepliedMessage = '';
  var statusDiv = null;

  function setAutoStatus(msg, color) {
    if (!statusDiv) {
      statusDiv = document.createElement('div');
      statusDiv.style.position = 'fixed';
      statusDiv.style.top = '12px';
      statusDiv.style.left = '50%';
      statusDiv.style.transform = 'translateX(-50%)';
      statusDiv.style.padding = '4px 12px';
      statusDiv.style.borderRadius = '12px';
      statusDiv.style.fontSize = '11px';
      statusDiv.style.fontWeight = 'bold';
      statusDiv.style.zIndex = '999999';
      statusDiv.style.color = '#fff';
      statusDiv.style.pointerEvents = 'none';
      document.body.appendChild(statusDiv);
    }
    statusDiv.style.backgroundColor = color || '#00a884';
    statusDiv.innerText = msg;
    statusDiv.style.display = msg ? 'block' : 'none';
  }

  function showExtractionHUD(extractedText) {
    if (!extractedText || extractedText === 'N/A') return;
    
    var footer = document.querySelector('#main footer');
    if (!footer) return;

    // Remove existing HUD if one is already showing
    var oldHud = document.getElementById('utp-extraction-hud');
    if (oldHud) oldHud.remove();

    var hud = document.createElement('div');
    hud.id = 'utp-extraction-hud';
    hud.style.position = 'absolute';
    hud.style.bottom = '100%';
    hud.style.left = '16px';
    hud.style.right = '16px';
    hud.style.marginBottom = '8px';
    hud.style.padding = '10px 16px';
    hud.style.background = 'rgba(18, 110, 81, 0.95)'; // Brand Accent
    hud.style.color = 'white';
    hud.style.borderRadius = '8px';
    hud.style.fontSize = '12px';
    hud.style.fontWeight = '600';
    hud.style.backdropFilter = 'blur(4px)';
    hud.style.boxShadow = '0 4px 12px rgba(0,0,0,0.15)';
    hud.style.zIndex = '1000';
    hud.style.display = 'flex';
    hud.style.justifyContent = 'space-between';
    hud.style.alignItems = 'center';
    hud.style.fontFamily = "'Inter', sans-serif";

    // Format the text cleanly with bullet points (escaped to prevent DOM injection)
    var escText = String(extractedText)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
    var formattedText = escText.replace(/,\s*/g, ' &nbsp;&bull;&nbsp; ');

    hud.innerHTML = `
      <div style="display:flex; align-items:center; gap:8px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis;">
        <span style="font-size:16px;">🎯</span>
        <span style="overflow:hidden; text-overflow:ellipsis;"><b>Lead Captured:</b> ${formattedText}</span>
      </div>
      <button id="utp-hud-close" style="background:none; border:none; color:white; cursor:pointer; font-size:16px; padding:0 0 0 12px; margin-left:auto;">&times;</button>
    `;

    footer.style.position = 'relative'; // Ensure absolute positioning anchors correctly
    footer.appendChild(hud);

    document.getElementById('utp-hud-close').addEventListener('click', function() { hud.remove(); });
    
    // Auto-hide the HUD after 6 seconds so it doesn't clutter the screen
    setTimeout(function() { if (hud.parentNode) hud.remove(); }, 6000);
  }

  window.utpPipelineActive = false;
  window.utpChatCooldowns = window.utpChatCooldowns || new Map();
  window.utpRepliedSignatures = window.utpRepliedSignatures || new Set();

  /* ------------------------------------------------------------------ */
  /*  Performance Helpers — Debug Guard, State Cache, Memory Pruning    */
  /* ------------------------------------------------------------------ */

  /** Set false in production. Flip to true only while debugging. */
  const UTP_DEBUG = false;
  function utpDebug(...args) { if (UTP_DEBUG) console.log('[UTP]', ...args); }

  /**
   * Module-level cache of the two "enabled" flags.
   * Updated by a chrome.storage.onChanged listener so the autoLoopInterval
   * can skip the full async storage.get when the bot is disabled.
   */
  let _utpEnabled = false;
  let _utpImportEnabled = false;
  let _importCrawledLoaded = false;
  let _importCrawledList = [];
  let _importCrawledSet = new Set();
  let _importCrawledDirty = false;
  let _importCrawledNewSinceFlush = 0;
  let _importKeysFlushTimer = null;
  let _selfFlushingImportKeys = false;
  let _antiDuplicateNumbers = true;
  let _knownPhonesLoaded = false;
  let _knownFullPhones = new Set();
  let _knownLocal10Phones = new Set();
  let _knownFullSuffix10 = new Set();

  function normalizeContentPhoneDigits(raw) {
    if (!raw || typeof raw !== 'string') return '';
    var s = raw.trim();
    if (!/^[+\d\s\-().]{7,25}$/.test(s)) return '';
    var digits = s.replace(/\D/g, '');
    if (digits.length > 7) digits = digits.replace(/^0+/, '');
    return (digits.length >= 7 && digits.length <= 15) ? digits : '';
  }

  function addKnownPhone(rawPhone) {
    var digits = normalizeContentPhoneDigits(rawPhone);
    if (!digits) return;
    _knownFullPhones.add(digits);
    if (digits.length === 10) {
      _knownLocal10Phones.add(digits);
    } else if (digits.length > 10) {
      _knownFullSuffix10.add(digits.slice(-10));
    }
  }

  function indexLeadPhones(leads) {
    _knownFullPhones.clear();
    _knownLocal10Phones.clear();
    _knownFullSuffix10.clear();
    if (Array.isArray(leads)) {
      for (var i = 0; i < leads.length; i++) {
        var l = leads[i];
        if (!l) continue;
        var digits = l.normalizedPhone || normalizeContentPhoneDigits(l.phoneNumber || '') ||
          normalizeContentPhoneDigits(typeof l.contactInfo === 'string' ? l.contactInfo : '') ||
          normalizeContentPhoneDigits(l.chatName || '');
        if (!digits) continue;
        addKnownPhone(digits);
      }
    }
    _knownPhonesLoaded = true;
  }

  function isKnownPhoneNumber(rawPhone) {
    var digits = normalizeContentPhoneDigits(rawPhone);
    if (!digits) return false;
    if (_knownFullPhones.has(digits)) return true;
    if (digits.length === 10 && _knownFullSuffix10.has(digits)) return true;
    if (digits.length > 10 && _knownLocal10Phones.has(digits.slice(-10))) return true;
    return false;
  }

  chrome.storage.local.get(['botEnabled', 'autoReplyEnabled', 'importCrawlEnabled', 'autoTargetStrategy', 'antiDuplicateNumbers'], function(d) {
    _utpEnabled = !!(d.botEnabled && d.autoReplyEnabled);
    _utpImportEnabled = !!(d.importCrawlEnabled || (_utpEnabled && d.autoTargetStrategy === 'import_only'));
    _antiDuplicateNumbers = d.antiDuplicateNumbers !== false;
  });

  function syncImportKeysFromArray(arr) {
    var safeArr = Array.isArray(arr) ? arr.slice(-5000) : [];
    _importCrawledList = safeArr;
    _importCrawledSet = new Set(safeArr);
    _importCrawledLoaded = true;
    _importCrawledDirty = false;
    _importCrawledNewSinceFlush = 0;
  }

  function flushImportKeysNow() {
    if (_importKeysFlushTimer) {
      clearTimeout(_importKeysFlushTimer);
      _importKeysFlushTimer = null;
    }
    if (!_importCrawledDirty || !chrome.runtime || !chrome.runtime.id) return;
    _importCrawledDirty = false;
    _importCrawledNewSinceFlush = 0;
    if (_importCrawledList.length > 5000) {
      _importCrawledList = _importCrawledList.slice(-5000);
      _importCrawledSet = new Set(_importCrawledList);
    }
    _selfFlushingImportKeys = true;
    chrome.storage.local.set({ importCrawledKeys: _importCrawledList }, function() {
      setTimeout(function() { _selfFlushingImportKeys = false; }, 100);
    });
  }

  function addImportCrawledKey(key) {
    if (!key || _importCrawledSet.has(key)) return;
    _importCrawledSet.add(key);
    _importCrawledList.push(key);
    if (_importCrawledList.length > 5000) {
      var removed = _importCrawledList.shift();
      _importCrawledSet.delete(removed);
    }
    _importCrawledDirty = true;
    _importCrawledNewSinceFlush++;
    if (_importCrawledNewSinceFlush >= 5) {
      flushImportKeysNow();
    } else if (!_importKeysFlushTimer) {
      _importKeysFlushTimer = setTimeout(flushImportKeysNow, 3000);
    }
  }

  window.addEventListener('pagehide', function() {
    flushImportKeysNow();
  });

  chrome.storage.onChanged.addListener(function(changes, area) {
    if (area !== 'local') return;
    if ('botEnabled' in changes || 'autoReplyEnabled' in changes || 'importCrawlEnabled' in changes || 'autoTargetStrategy' in changes) {
      chrome.storage.local.get(['botEnabled', 'autoReplyEnabled', 'importCrawlEnabled', 'autoTargetStrategy'], function(d) {
        _utpEnabled = !!(d.botEnabled && d.autoReplyEnabled);
        var nextImport = !!(d.importCrawlEnabled || (_utpEnabled && d.autoTargetStrategy === 'import_only'));
        if (_utpImportEnabled && !nextImport) {
          flushImportKeysNow();
        }
        _utpImportEnabled = nextImport;
      });
    }
    if ('importCrawledKeys' in changes && !_selfFlushingImportKeys) {
      syncImportKeysFromArray(changes.importCrawledKeys.newValue);
    }
    if ('antiDuplicateNumbers' in changes) {
      _antiDuplicateNumbers = changes.antiDuplicateNumbers.newValue !== false;
    }
    if ('leads' in changes) {
      indexLeadPhones(changes.leads.newValue);
    }
  });

  /**
   * Add a text to utpRecentOutgoingTexts and prune oldest entry when the
   * Set exceeds 60 entries, preventing unbounded memory growth.
   */
  function utpTrackOutgoing(text) {
    if (!text) return;
    window.utpRecentOutgoingTexts = window.utpRecentOutgoingTexts || new Set();
    window.utpRecentOutgoingTexts.add(text);
    if (window.utpRecentOutgoingTexts.size > 60) {
      window.utpRecentOutgoingTexts.delete(
        window.utpRecentOutgoingTexts.values().next().value
      );
    }
  }

  /**
   * Add a message signature to utpRepliedSignatures and prune oldest entry
   * when the Set exceeds 200 entries, preventing unbounded memory growth.
   */
  function utpTrackReplied(msgId) {
    if (!msgId) return;
    window.utpRepliedSignatures = window.utpRepliedSignatures || new Set();
    window.utpRepliedSignatures.add(msgId);
    if (window.utpRepliedSignatures.size > 200) {
      window.utpRepliedSignatures.delete(
        window.utpRepliedSignatures.values().next().value
      );
    }
  }

  /**
   * Track chat names processed during auto-scan with an upper bound of 300 entries.
   */
  function utpTrackUnreplied(chatName) {
    if (!chatName) return;
    processedUnreplied.add(chatName);
    if (processedUnreplied.size > 300) {
      processedUnreplied.delete(processedUnreplied.values().next().value);
    }
  }

  /**
   * Track failed open attempts per row key with a 200-entry eviction bound.
   */
  function utpTrackRowFail(key) {
    if (!key) return 0;
    window.utpRowFailCounts = window.utpRowFailCounts || {};
    window.utpRowFailOrder = window.utpRowFailOrder || [];
    if (!(key in window.utpRowFailCounts)) {
      window.utpRowFailOrder.push(key);
      if (window.utpRowFailOrder.length > 200) {
        var oldestKey = window.utpRowFailOrder.shift();
        delete window.utpRowFailCounts[oldestKey];
      }
    }
    window.utpRowFailCounts[key] = (window.utpRowFailCounts[key] || 0) + 1;
    return window.utpRowFailCounts[key];
  }

  /**
   * Set a cooldown timestamp for a chat and evict stale entries older than
   * 24 hours to prevent the Map from growing indefinitely.
   */
  function utpSetCooldown(chatName) {
    if (!chatName) return;
    window.utpChatCooldowns = window.utpChatCooldowns || new Map();
    window.utpChatCooldowns.set(chatName, Date.now());
    const cutoff = Date.now() - 86400000; // 24 hours in ms
    for (const [k, v] of window.utpChatCooldowns) {
      if (v < cutoff) window.utpChatCooldowns.delete(k);
    }
  }

  window.utpTrackOutgoing = utpTrackOutgoing;
  window.utpTrackReplied = utpTrackReplied;
  window.utpSetCooldown = utpSetCooldown;

  function isChatLoading() {
    var main = document.querySelector('#main');
    if (!main) return false;

    // If actual message bubbles have already rendered inside #main, the chat is NOT blocked loading
    var renderedMsgs = main.querySelectorAll('div.message-in, div.message-out, [data-testid="msg-container"]');
    if (renderedMsgs.length > 0) {
      return false;
    }

    // 1. Check ONLY the active sidebar row's preview subtitle (never whole row or sibling rows)
    var activeRow = document.querySelector('#pane-side [aria-selected="true"]');
    if (activeRow) {
      var subtitleEl = activeRow.querySelector('[data-testid="last-msg-status"]')?.parentElement || activeRow.querySelector('span[dir="ltr"], span[title]:not(:first-child)');
      if (subtitleEl && (subtitleEl.textContent || '').trim() === 'Loading...') {
        return true;
      }
    }

    // 2. Check for explicit central chat loading spinners (ignore spinners inside header/footer/bubbles)
    var spinner = main.querySelector(
      '[data-testid="chat-loading-spinner"], [data-testid="startup-progress"], span[data-icon="refresh"], span[data-icon="sync"]'
    );
    if (spinner && !spinner.closest('header, footer, div.message-in, div.message-out')) {
      return true;
    }

    // 3. Explicit decrypting/syncing notice when 0 real message bubbles exist
    var msgRegion = main.querySelector('[role="application"], [role="region"], .copyable-area') || main;
    var regionText = msgRegion.textContent || '';
    return (
      regionText.includes('Loading messages...') ||
      regionText.includes('Waiting for this message')
    );
  }

  async function waitForMessagesToMount(expectedChatTitle, maxTimeoutMs, opts) {
    if (!maxTimeoutMs) maxTimeoutMs = 8000;
    opts = opts || {};
    var allowReadOnly = !!opts.allowReadOnly;
    var startTime = Date.now();
    var settled = false;
    var didInitialScroll = false;
    var throttleTimer = null;
    utpDebug('Waiting for chat pane to mount...');

    return new Promise(function(resolve) {
      var mo = null;
      var fallbackInterval = null;

      function finish(result) {
        if (settled) return;
        settled = true;
        if (throttleTimer) { clearTimeout(throttleTimer); throttleTimer = null; }
        if (mo) { try { mo.disconnect(); } catch(e) {} }
        if (fallbackInterval) clearInterval(fallbackInterval);
        resolve(result);
      }

      // Helper: check current DOM state and resolve if ready (coalesced to prevent layout thrash)
      function checkReady() {
        if (settled) return;
        var mainPane = document.querySelector('#main, [role="region"][aria-label*="message" i]');

        // 0. VERIFY ACTIVE CHAT HEADER MATCHES EXPECTED CHAT (prevents stale previous-chat reads)
        var normExpected = (expectedChatTitle || '').replace(/\s+/g, ' ').trim().toLowerCase();
        var activeHeaderName = '';
        if (mainPane) {
          var hdrEl = mainPane.querySelector('header span[title][dir="auto"], header div[title][dir="auto"], header span[dir="auto"]');
          activeHeaderName = hdrEl ? (hdrEl.getAttribute('title') || hdrEl.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase() : '';
        }
        var headerMatched = !normExpected || normExpected === 'customer' ||
          (activeHeaderName && (activeHeaderName === normExpected || activeHeaderName.includes(normExpected) || normExpected.includes(activeHeaderName)));

        // Scroll chat to latest messages AT MOST ONCE after matching header mounts (avoids per-mutation reflow storm)
        if (mainPane && headerMatched && !didInitialScroll) {
          var scrollable = mainPane.querySelector('[role="region"]') || mainPane.querySelector('.copyable-area');
          if (scrollable) {
            scrollable.scrollTop = scrollable.scrollHeight;
            didInitialScroll = true;
          }
        }

        // 1. GOD-MODE COMPOSE BOX FINDER
        var composeBox = mainPane ? mainPane.querySelector(
          'div[contenteditable="true"][data-tab="10"], div[contenteditable="true"][aria-label*="message" i], ' +
          'div[contenteditable="true"][title*="message" i], footer div[contenteditable="true"], div[contenteditable="true"]'
        ) : null;
        var composeBoxReady = !!composeBox;

        // 2. #main-SCOPED MESSAGE BUBBLE FINDER (excludes sidebar & system banners)
        var rawBubbles = mainPane
          ? Array.from(mainPane.querySelectorAll('div.message-in, div.message-out, div[data-testid="msg-container"], div[data-id]'))
          : [];
        var bubbles = rawBubbles.filter(function(b) {
          if (b.closest('header, footer')) return false;
          var text = (b.textContent || '').toLowerCase().trim();
          if (!text) return false;
          return (
            !text.includes('end-to-end encrypted') &&
            !text.includes('messages and calls') &&
            !text.includes('use whatsapp on your phone to see older messages')
          );
        });

        var elapsed = Date.now() - startTime;
        var isLoading = bubbles.length === 0 ? isChatLoading() : false;

        if (headerMatched && bubbles.length > 0 && (composeBoxReady || allowReadOnly)) {
          if (mainPane) {
            var endScrollable = mainPane.querySelector('[role="region"]') || mainPane.querySelector('.copyable-area');
            if (endScrollable) endScrollable.scrollTop = endScrollable.scrollHeight;
          }
          finish(true);
        } else if (headerMatched && (composeBoxReady || allowReadOnly) && bubbles.length === 0 && !isLoading && elapsed >= 2500) {
          // Fallback for brand new or empty conversations after confirming not loading
          finish(true);
        } else if (elapsed >= maxTimeoutMs) {
          utpDebug('waitForMessagesToMount timeout. HeaderMatched: ' + headerMatched + ', ComposeBoxReady: ' + composeBoxReady + ', Bubbles: ' + bubbles.length + ', IsLoading: ' + isLoading);
          finish(false);
        }
      }

      function scheduleCheck() {
        if (settled || throttleTimer) return;
        throttleTimer = setTimeout(function() {
          throttleTimer = null;
          checkReady();
        }, 120);
      }

      // Observe #app / document.body with coalesced throttling so React virtual DOM bursts don't peg CPU
      var observeTarget = document.getElementById('app') || document.body;

      try {
        mo = new MutationObserver(scheduleCheck);
        mo.observe(observeTarget, { childList: true, subtree: true });
      } catch(e) {
        mo = null;
      }

      fallbackInterval = setInterval(checkReady, 400);

      checkReady();
    });
  }

  var processedUnreplied = new Set();
  window.lastAmScrollTop = -1;

  function simulateHumanClick(element) {
    if (!element) return;
    try { element.focus(); } catch (e) {}
    
    var rect = element.getBoundingClientRect();
    var x = rect.left + (rect.width / 2);
    var y = rect.top + (rect.height / 2);
    
    var eventProps = {
      bubbles: true,
      cancelable: true,
      view: window,
      button: 0,
      buttons: 1,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true
    };
    
    var down = new PointerEvent('pointerdown', eventProps);
    var md = new MouseEvent('mousedown', eventProps);
    var up = new PointerEvent('pointerup', eventProps);
    var mu = new MouseEvent('mouseup', eventProps);
    var clk = new MouseEvent('click', eventProps);
    
    element.dispatchEvent(down);
    element.dispatchEvent(md);
    element.dispatchEvent(up);
    element.dispatchEvent(mu);
    element.dispatchEvent(clk);
    
    try { element.click(); } catch(e){}
  }

  function refreshSidebarFilters(strategy, callback) {
    if (strategy !== 'unread') {
        if (callback) callback();
        return;
    }

    var filterButtons = Array.from(document.querySelectorAll('button, [role="button"]'));
    var allBtn = filterButtons.find(function(btn) { return (btn.textContent || btn.getAttribute('aria-label') || '').trim().toLowerCase() === 'all'; });
    var unreadBtn = filterButtons.find(function(btn) { return (btn.textContent || btn.getAttribute('aria-label') || '').trim().toLowerCase().includes('unread'); });

    if (allBtn && unreadBtn) {
        utpDebug('Toggling All -> Unread to clear sidebar cache...');
        simulateHumanClick(allBtn);
        
        setTimeout(function() {
            simulateHumanClick(unreadBtn);
            if (callback) setTimeout(callback, 300); // Give DOM time to settle before unlocking
        }, 200);
    } else {
        if (callback) callback();
    }
  }

  function getScrollableChatList() {
    var chatList = document.querySelector('[aria-label="Chat list"]') || document.querySelector('#pane-side') || document.querySelector('[data-testid="chat-list"]');
    if (!chatList) return null;
    var scrollContainer = chatList;
    while (scrollContainer && scrollContainer.scrollHeight <= scrollContainer.clientHeight && scrollContainer !== document.body) {
      scrollContainer = scrollContainer.parentElement;
    }
    if (!scrollContainer || scrollContainer === document.body) scrollContainer = chatList;
    return scrollContainer;
  }

  function safeOpenChat(targetRow) {
    return new Promise(function(resolve) {
      // 1. Force row into the middle of the screen so it's not hidden behind UI
      try { targetRow.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (e) {}

      // 2. WAIT FOR BROWSER PAINT BEFORE CALCULATING COORDINATES
      setTimeout(function() {
        var avatarImg = targetRow.querySelector('img[src*="blob:"], img[src*="https:"], div[style*="background-image"]');
        var titleSpan = targetRow.querySelector('span[title], span[dir="auto"]');
        var clickTarget = titleSpan || avatarImg || targetRow.querySelector('div[role="button"], div[tabindex="0"]') || targetRow;

        try { clickTarget.focus(); } catch (e) {}
        simulateHumanClick(clickTarget);
        try { clickTarget.click(); } catch (e) {}

        // React 18 Enter Key Fallback
        setTimeout(function() {
          if (!document.querySelector('#main, [role="region"][aria-label*="message" i]')) {
            var kd = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', code: 'Enter', keyCode: 13, which: 13 });
            var ku = new KeyboardEvent('keyup', { bubbles: true, cancelable: true, key: 'Enter', code: 'Enter', keyCode: 13, which: 13 });
            targetRow.dispatchEvent(kd);
            targetRow.dispatchEvent(ku);
          }
          resolve(true);
        }, 350);
      }, 150);
    });
  }

  async function runImportCrawlStep(data) {
    if (Date.now() < (window.utpNextImportAllowedAt || 0)) {
      return;
    }

    var filterScope = data.importCrawlFilter || 'all'; // 'all' | 'unread' | 'unsaved'
    var includeGroups = !!data.importIncludeGroups;
    var deepLookup = data.importDeepPhoneLookup !== false;
    var useAiExtract = !!data.importUseAiExtract;
    var crawlDelayMs = Math.max(1, parseInt(data.importCrawlDelay, 10) || 2) * 1000;
    var maxChats = parseInt(data.importCrawlMaxChats, 10) || 0;

    // 1. Switch Native Sidebar Filter (Unread vs All)
    var filterButtons = Array.from(document.querySelectorAll('#side button, header button, [role="button"], button[aria-controls="chat-list"]'));
    var unreadFilterBtn = filterButtons.find(function(b) {
      var t = (b.textContent || b.getAttribute('aria-label') || b.getAttribute('title') || '').trim().toLowerCase();
      return t === 'unread' || t.includes('unread chats') || (b.getAttribute('id') || '').includes('unread');
    });
    var allFilterBtn = filterButtons.find(function(b) {
      var t = (b.textContent || b.getAttribute('aria-label') || b.getAttribute('title') || '').trim().toLowerCase();
      return t === 'all' || t === 'all chats' || (b.getAttribute('id') || '').includes('all');
    });
    var isUnreadFilterActive = unreadFilterBtn && (
      unreadFilterBtn.getAttribute('aria-pressed') === 'true' ||
      unreadFilterBtn.classList.contains('active') ||
      unreadFilterBtn.getAttribute('data-selected') === 'true'
    );

    if (filterScope === 'unread' && unreadFilterBtn && !isUnreadFilterActive) {
      simulateHumanClick(unreadFilterBtn);
      window.utpNextImportAllowedAt = Date.now() + 800;
      return;
    } else if (filterScope !== 'unread' && allFilterBtn && isUnreadFilterActive) {
      simulateHumanClick(allFilterBtn);
      window.utpNextImportAllowedAt = Date.now() + 800;
      return;
    }

    var chatList = document.querySelector('[aria-label="Chat list"]') || document.querySelector('#pane-side');
    if (!chatList) return;
    var scrollContainer = getScrollableChatList();
    if (!scrollContainer) return;

    if (!_importCrawledLoaded && 'importCrawledKeys' in data) {
      syncImportKeysFromArray(data.importCrawledKeys);
    }
    var crawledSet = _importCrawledSet;

    if (maxChats > 0 && (window.utpSessionCrawlCount || 0) >= maxChats) {
      flushImportKeysNow();
      setAutoStatus('✅ Import Limit Reached (' + maxChats + ' chats synced)', '#10b981');
      await chrome.storage.local.set({
        importCrawlEnabled: false,
        importCrawlerStats: Object.assign({}, data.importCrawlerStats || {}, { status: 'completed', running: false, completedAt: new Date().toISOString() })
      });
      return;
    }

    // 2. Sort visible virtualized rows strictly TOP-to-BOTTOM by visual rect (pure DOM reads first)
    var rows = Array.from(chatList.querySelectorAll('div[role="row"], div[role="listitem"]'))
      .map(function(r) { return { el: r, rect: r.getBoundingClientRect() }; })
      .filter(function(item) { return item.rect.height > 10 && item.rect.bottom > 0; })
      .sort(function(a, b) { return a.rect.top - b.rect.top; })
      .map(function(item) { return item.el; });

    var targetRow = null;
    var targetMeta = null;
    var targetKey = '';
    var deferredMarkRows = [];
    var antiDupActive = data.antiDuplicateNumbers !== false && _antiDuplicateNumbers;
    var skippedDupCount = 0;

    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (r.getAttribute('data-utp-imported') === 'true') continue;

      var meta = WhatsAppDOM.getSidebarRowMeta(r);
      if (!meta.chatName) continue;
      if (!includeGroups && meta.isGroup) continue;
      if (filterScope === 'unsaved' && !meta.isUnsavedNumber) continue;

      var rowKey = (meta.chatName + '||' + meta.lastChatTime).toLowerCase();
      if (crawledSet.has(rowKey)) {
        deferredMarkRows.push(r);
        continue;
      }

      if (antiDupActive && meta.isUnsavedNumber && isKnownPhoneNumber(meta.chatName)) {
        deferredMarkRows.push(r);
        addImportCrawledKey(rowKey);
        skippedDupCount++;
        continue;
      }

      targetRow = r;
      targetMeta = meta;
      targetKey = rowKey;
      break;
    }

    // Batch attribute writes after all DOM reads complete
    for (var m = 0; m < deferredMarkRows.length; m++) {
      deferredMarkRows[m].setAttribute('data-utp-imported', 'true');
    }

    if (skippedDupCount > 0) {
      var nextDupTotal = ((data.importCrawlerStats && data.importCrawlerStats.duplicateCount) || 0) + skippedDupCount;
      var updatedDupStats = Object.assign({}, data.importCrawlerStats || {}, {
        duplicateCount: nextDupTotal,
        lastUpdatedAt: new Date().toISOString()
      });
      data.importCrawlerStats = updatedDupStats;
      await chrome.storage.local.set({ importCrawlerStats: updatedDupStats });
    }

    // 3. Scan Target Chat (Strictly Read-Only — ZERO Reply Sending)
    if (targetRow && targetMeta) {
      window.utpConsecutiveEmptyScrolls = 0;
      window.utpPipelineActive = true;

      try {
        setAutoStatus('📥 Import Crawl: Scanning ' + targetMeta.chatName + '...', '#3b82f6');
        await safeOpenChat(targetRow);
        var mounted = await waitForMessagesToMount(targetMeta.chatName, 4500, { allowReadOnly: true });

        var activeTitleNow = WhatsAppDOM.getChatName();
        var normExp = targetMeta.chatName.toLowerCase();
        var normAct = (activeTitleNow || '').toLowerCase();
        var mainMatchesTarget = !!(normAct && (normAct === normExp || normAct.includes(normExp) || normExp.includes(normAct)));

        if (!mounted && !mainMatchesTarget) {
          utpDebug('[Import] Timeout opening "' + targetMeta.chatName + '".');
          var failCount = window.utpRowFailCounts ? (window.utpRowFailCounts[targetKey] || 0) : 0;
          if (failCount < 1) {
            utpTrackRowFail(targetKey);
            window.utpNextImportAllowedAt = Date.now() + 800;
            return;
          }
        }

        // Only inspect #main if it actually displays this chat (prevents cross-chat data contamination)
        if (mainMatchesTarget && !includeGroups && WhatsAppDOM.isGroupChat()) {
          targetRow.setAttribute('data-utp-imported', 'true');
          addImportCrawledKey(targetKey);
          return;
        }

        var context = mainMatchesTarget
          ? WhatsAppDOM.getChatContext()
          : {
              chatName: targetMeta.chatName,
              contactInfo: targetMeta.chatName,
              messages: targetMeta.lastSidebarMessage
                ? [{ sender: 'Customer', time: targetMeta.lastChatTime, text: 'Customer: ' + targetMeta.lastSidebarMessage, isFromMe: false }]
                : []
            };
        context.messageCount = mainMatchesTarget ? WhatsAppDOM.getMessageCount() : (context.messages ? context.messages.length : 0);
        context.lastChatTime = targetMeta.lastChatTime || '';
        context.lastSidebarMessage = targetMeta.lastSidebarMessage || '';
        context.unreadCount = targetMeta.unreadCount || 0;

        // Extract phone number from header / message JIDs (only if mainMatchesTarget) + sidebar row fallback
        var phoneNumber = mainMatchesTarget
          ? WhatsAppDOM.extractPhoneNumber(targetRow)
          : (targetMeta.isUnsavedNumber ? targetMeta.chatName : '');
        var aboutBio = '';

        // Optional Deep Contact Info Drawer lookup if number hidden under saved contact name
        if (mainMatchesTarget && !phoneNumber && deepLookup) {
          setAutoStatus('📥 Import Crawl: Looking up number for ' + targetMeta.chatName + '...', '#3b82f6');
          var drawerInfo = await WhatsAppDOM.extractContactDrawerInfo();
          if (drawerInfo.phoneNumber) phoneNumber = drawerInfo.phoneNumber;
          if (drawerInfo.aboutBio) aboutBio = drawerInfo.aboutBio;
        }

        context.phoneNumber = phoneNumber;
        context.aboutBio = aboutBio;
        context.contactInfo = phoneNumber || context.chatName;

        // Send read-only scraped payload to background -> Saves CRM + Pushes to Google Sheet
        var importRes = await new Promise(function(resolve) {
          chrome.runtime.sendMessage({
            action: 'importCrawledLead',
            chatContext: context,
            useAiExtract: useAiExtract,
            forceSync: true,
            antiDuplicateNumbers: antiDupActive,
            industryMode: data.savedIndustryMode || 'import_crawl',
            providerInfo: data.providerInfo || null
          }, function(res) {
            if (chrome.runtime.lastError) {
              resolve({ status: 'error', error: chrome.runtime.lastError.message });
            } else {
              resolve(res || { status: 'error', error: 'No response' });
            }
          });
        });

        window.utpSessionCrawlCount = (window.utpSessionCrawlCount || 0) + 1;
        targetRow.setAttribute('data-utp-imported', 'true');
        addImportCrawledKey(targetKey);
        if (phoneNumber) {
          addKnownPhone(phoneNumber);
        }

        if (importRes && importRes.status === 'success') {
          var displayId = importRes.phoneNumber || phoneNumber || targetMeta.chatName;
          if (importRes.duplicateSkipped) {
            setAutoStatus('⏭ Duplicate Skipped #' + window.utpSessionCrawlCount + ': ' + displayId + ' (Already in Sheet)', '#f59e0b');
          } else {
            var sheetTag = importRes.gsheetConfigured
              ? (importRes.sheetSynced ? ' ✓ Google Sheet' : ' ⚠ Sheet Error: ' + (importRes.sheetError || 'Check URL').slice(0, 28))
              : ' ✓ Saved Local (No Sheet URL)';
            setAutoStatus('📥 Scanned #' + window.utpSessionCrawlCount + ': ' + displayId + sheetTag, importRes.sheetSynced || !importRes.gsheetConfigured ? '#10b981' : '#f59e0b');
          }
        } else {
          setAutoStatus('📥 Import Warn: ' + (importRes?.error || 'Failed').slice(0, 40), '#ef4444');
        }
      } catch (err) {
        console.error('[UTP Import] Crawl step error:', err);
      } finally {
        window.utpNextImportAllowedAt = Date.now() + crawlDelayMs;
        window.utpPipelineActive = false;
      }
      return;
    }

    // 4. All visible rows processed — Scroll down smoothly with 28% viewport overlap
    var prevTop = scrollContainer.scrollTop;
    var stepPx = Math.max(240, Math.floor((scrollContainer.clientHeight || 500) * 0.72));
    var isNearBottom = Math.abs(scrollContainer.scrollHeight - scrollContainer.scrollTop - scrollContainer.clientHeight) < 30;

    setAutoStatus('📥 Import Crawl: Scrolling to next chats...', '#3b82f6');
    scrollContainer.scrollBy({ top: stepPx, behavior: 'auto' });
    await new Promise(function(r) { setTimeout(r, 1100); });

    var newTop = scrollContainer.scrollTop;
    if (Math.abs(newTop - prevTop) < 5 && isNearBottom) {
      window.utpConsecutiveEmptyScrolls = (window.utpConsecutiveEmptyScrolls || 0) + 1;
    } else {
      window.utpConsecutiveEmptyScrolls = 0;
    }

    if ((window.utpConsecutiveEmptyScrolls || 0) >= 2) {
      flushImportKeysNow();
      var doneCount = window.utpSessionCrawlCount || 0;
      setAutoStatus('✅ Import Crawl Complete! ' + doneCount + ' chats scanned & synced.', '#10b981');
      var statsUpdate = Object.assign({}, data.importCrawlerStats || {}, {
        status: 'completed',
        running: false,
        completedAt: new Date().toISOString()
      });
      var stopPayload = { importCrawlEnabled: false, importCrawlerStats: statsUpdate };
      if (data.autoTargetStrategy === 'import_only') {
        stopPayload.autoReplyEnabled = false;
        stopPayload.botEnabled = false;
      }
      await chrome.storage.local.set(stopPayload);
      window.utpSessionCrawlCount = 0;
      window.utpConsecutiveEmptyScrolls = 0;
    }
  }

  const autoLoopInterval = setInterval(function () {
    // --- ORPHANED SCRIPT KILL SWITCH ---
    if (!chrome.runtime || !chrome.runtime.id) {
        console.warn('[UTP] Extension updated. Killing old orphaned content script.');
        clearInterval(autoLoopInterval);
        return;
    }

    // Fast pre-check: skip ALL storage I/O when both autonomous modes are disabled or cadence not elapsed
    if (!_utpEnabled && !_utpImportEnabled) return;
    if (window.utpPipelineActive || window.utpIsScanning) return;

    var loopNow = Date.now();
    if (!_utpImportEnabled && loopNow - (window.utpLastAutoStepAt || 0) < 3800) return;
    if (_utpImportEnabled && !_utpEnabled && loopNow < (window.utpNextImportAllowedAt || 0)) return;

    window.utpIsScanning = true;

    var keysToRead = [
      'botEnabled', 'autoReplyEnabled', 'replyDelay', 'blocklist', 'providerInfo',
      'autoTargetStrategy', 'savedIndustryMode', 'business-hours-toggle', 'human-typing-toggle',
      'scrollDepth'
    ];
    if (_utpImportEnabled) {
      keysToRead.push(
        'importCrawlEnabled', 'importCrawlFilter', 'importDeepPhoneLookup',
        'importUseAiExtract', 'importCrawlDelay', 'importIncludeGroups',
        'importCrawlMaxChats', 'importCrawlerStats', 'antiDuplicateNumbers'
      );
      if (!_importCrawledLoaded) keysToRead.push('importCrawledKeys');
      if (!_knownPhonesLoaded) keysToRead.push('leads');
    }

    chrome.storage.local.get(keysToRead, async function(data) {
      var strategy = data.autoTargetStrategy || 'unread';
      var isImportMode = !!(data.importCrawlEnabled || (data.botEnabled && data.autoReplyEnabled && strategy === 'import_only'));

      // Check: Either Import-Only Crawl OR Master Auto-Reply must be enabled
      if (!isImportMode && (!data.botEnabled || !data.autoReplyEnabled)) { 
          setAutoStatus('', ''); 
          window.utpIsScanning = false;
          return; 
      }

      if (window.utpPipelineActive) { window.utpIsScanning = false; return; }

      try {
        // ROUTE A: READ-ONLY IMPORT CRAWLER -> GOOGLE SHEETS (Never sends any replies!)
        if (isImportMode) {
          if (!_importCrawledLoaded && !('importCrawledKeys' in data)) {
            var kData = await new Promise(function(r) { chrome.storage.local.get(['importCrawledKeys'], r); });
            syncImportKeysFromArray(kData.importCrawledKeys);
          }
          if (!_knownPhonesLoaded) {
            if ('leads' in data) {
              indexLeadPhones(data.leads);
            } else {
              var lData = await new Promise(function(r) { chrome.storage.local.get(['leads'], r); });
              indexLeadPhones(lData.leads);
            }
          }
          await runImportCrawlStep(data);
          return;
        }

        // Preserve exact 4s cadence for standard Auto-Reply mode
        if (Date.now() - (window.utpLastAutoStepAt || 0) < 3800) {
          return;
        }
        window.utpLastAutoStepAt = Date.now();

        // ROUTE B: AUTONOMOUS REPLY MODE
        // BUSINESS HOURS CHECK
        if (data['business-hours-toggle']) {
            var hour = new Date().getHours();
            if (hour < 9 || hour >= 18) {
                setAutoStatus('Auto Mode: Paused (Outside Business Hours)', '#8696a0');
                return;
            }
        }
        if (!data.providerInfo || !data.providerInfo.model) { setAutoStatus('Auto Mode: Missing LLM Settings', '#ef4444'); return; }

        var blocklist = (data.blocklist || '').split('\n').map(function(s) { return s.trim().toLowerCase(); }).filter(Boolean);

      // --- PHASE 1: Handle Active Chat (Priority Rule) ---
      var mainPane = document.querySelector('#main');
      if (mainPane && !WhatsAppDOM.isGroupChat()) {
        var activeChatName = WhatsAppDOM.getChatName();
        
        // SPAM KILLER: Check if we replied to this exact person less than 60 seconds ago
        var lastReplyTime = window.utpChatCooldowns.get(activeChatName) || 0;
        if (Date.now() - lastReplyTime < 60000) {
            utpDebug('Cooldown active for ' + activeChatName + '. Waiting before next check.');
            setAutoStatus('Auto Mode: Chat in cooldown', '#8696a0');
            return; 
        }

        var context = WhatsAppDOM.getChatContext();
        context.messageCount = WhatsAppDOM.getMessageCount();
        context.isGroup = false;
        
        // TELEMETRY: Prove to the user how many messages we are sending to LM Studio
        utpDebug('Successfully scraped ' + context.messages.length + ' messages for context history.');

        // Allow empty messages if it's a new chat, but ensure we don't trip the lastMsg check
        if (context.messages.length > 0) {
          var lastMsg = context.messages[context.messages.length - 1];
          var msgId = context.chatName + '|' + lastMsg.time + '|' + lastMsg.text;

          if (lastMsg.isFromMe || lastMsg.sender === 'Agent' || window.utpRepliedSignatures.has(msgId)) {
            lastRepliedMessage = msgId; 
            utpTrackUnreplied(context.chatName);
            setAutoStatus('Auto Mode: Up to date', '#00a884');
          } else if (lastRepliedMessage !== msgId && !blocklist.includes(context.chatName.toLowerCase())) {
            utpDebug('Active private chat "' + context.chatName + '" requires reply. Locking pipeline.');
            window.utpPipelineActive = true; // LOCK PIPELINE
            lastRepliedMessage = msgId;
            utpTrackUnreplied(context.chatName);
            
            executeDirectReplyPipeline(context, data).then(function(success) {
                if (success) {
                    utpTrackReplied(msgId); // Hard Memory upon verified send
                }
            }).finally(function() {
                // De-stick the active chat
                document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape', keyCode: 27, which: 27 }));
                refreshSidebarFilters(strategy, function() {
                    window.utpPipelineActive = false;
                });
            });
            return;
          }
        } else {
            if (isChatLoading()) {
                utpDebug('Active chat "' + context.chatName + '" is still syncing/decrypting messages from WhatsApp. Deferring.');
                setAutoStatus('Auto Mode: Chat syncing...', '#f59e0b');
                return;
            }
            var emptyMsgId = context.chatName + '|empty';
            if (window.utpRepliedSignatures.has(emptyMsgId)) {
                utpTrackUnreplied(context.chatName);
                setAutoStatus('Auto Mode: Up to date', '#00a884');
            } else if (!blocklist.includes(context.chatName.toLowerCase())) {
                utpDebug('Chat history is empty. Initiating new conversation.');
                window.utpPipelineActive = true;
                utpTrackUnreplied(context.chatName);
                
                executeDirectReplyPipeline(context, data).then(function(success) {
                    if (success) {
                        utpTrackReplied(emptyMsgId); // Hard Memory upon verified send
                    }
                }).finally(function() {
                    // De-stick the active chat
                    document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape', keyCode: 27, which: 27 }));
                    refreshSidebarFilters(strategy, function() {
                        window.utpPipelineActive = false;
                    });
                });
                return;
            } else {
                utpTrackUnreplied(context.chatName);
                setAutoStatus('Auto Mode: Scanning inbox...', '#00a884');
            }
        }
      }

      // --- PHASE 2: Strategy-Driven Sidebar Scan ---
      
      // Switch Native Filters based on Strategy
      var filterButtons = Array.from(document.querySelectorAll('#side button, header button, [role="button"], button[aria-controls="chat-list"]'));
      var unreadFilterBtn = filterButtons.find(function(b) {
          var t = (b.textContent || b.getAttribute('aria-label') || b.getAttribute('title') || '').trim().toLowerCase();
          return t === 'unread' || t.includes('unread chats') || b.getAttribute('id')?.includes('unread');
      });
      var allFilterBtn = filterButtons.find(function(b) {
          var t = (b.textContent || b.getAttribute('aria-label') || b.getAttribute('title') || '').trim().toLowerCase();
          return t === 'all' || t === 'all chats' || b.getAttribute('id')?.includes('all');
      });

      var isUnreadFilterActive = unreadFilterBtn && (
          unreadFilterBtn.getAttribute('aria-pressed') === 'true' || 
          unreadFilterBtn.classList.contains('active') || 
          unreadFilterBtn.getAttribute('data-selected') === 'true'
      );

      if (strategy === 'unread' && unreadFilterBtn && !isUnreadFilterActive) {
          simulateHumanClick(unreadFilterBtn);
          return;
      } else if ((strategy === 'random' || strategy === 'oldest') && allFilterBtn && isUnreadFilterActive) {
          simulateHumanClick(allFilterBtn);
          return;
      }

      var chatList = document.querySelector('[aria-label="Chat list"]') || document.querySelector('#pane-side');
      if (!chatList) return;
      var scrollContainer = getScrollableChatList();
      if (!scrollContainer) return;

      var scrolls = data.scrollDepth !== undefined ? data.scrollDepth : 3;
      // DEEP DIG AUTO-SCROLL
      if (scrollContainer && scrolls > 0 && (strategy === 'oldest' || strategy === 'random' || strategy === 'hybrid')) {
          for (let i = 0; i < scrolls; i++) {
              scrollContainer.scrollTop = scrollContainer.scrollHeight + 5000;
              // Wait 1.2 seconds per scroll for WhatsApp to lazy-load older chats
              await new Promise(resolve => setTimeout(resolve, 1200)); 
          }
      }

      var rows = Array.from(chatList.querySelectorAll('div[role="row"], div[role="listitem"]'));
      var targetRow = null;
      var unreadRows = [];
      var unrepliedRows = [];
      var randomPool = [];
      var allEligibleRows = [];

      for (var i = 0; i < rows.length; i++) {
          var r = rows[i];
          
          // 1. UNREAD BADGE & ACCESSIBILITY CHECK
          var unreadCountEl = r.querySelector('[data-testid="icon-unread-count"]');
          var titleSpan = r.querySelector('[data-testid="cell-frame-title"]');
          var titleAccessibilityText = titleSpan ? (titleSpan.textContent || titleSpan.innerText || '').toLowerCase() : '';
          
          var isUnread = !!(
              unreadCountEl || 
              titleAccessibilityText.includes('unread') || 
              r.querySelector('[aria-label*="unread" i]')
          );

          // Skip if already processed unless a new unread badge appeared
          if (r.getAttribute('data-utp-processed') === 'true' && !isUnread) {
              continue;
          }

          // Extract Contact Name / Number
          var nameEl = r.querySelector('span[title], span[dir="auto"]');
          var contactName = nameEl ? (nameEl.getAttribute('title') || nameEl.textContent).trim() : '';
          
          if (!contactName || blocklist.includes(contactName.toLowerCase())) continue;
          if (r.getAttribute('aria-selected') === 'true' || r.querySelector('[aria-selected="true"]')) continue;

          // Exclude Group Chats
          if (r.querySelector('[data-icon="default-group"], [data-testid="default-group"]') || contactName.includes(', ')) continue;

          // 2. CHECKMARK RECEIPT CHECK (wds-ic-read SVG detection)
          var lastMsgStatus = r.querySelector('[data-testid="last-msg-status"]');
          var svgTitle = lastMsgStatus ? lastMsgStatus.querySelector('svg title') : null;
          var svgTitleText = svgTitle ? svgTitle.textContent.toLowerCase() : '';

          var hasCheckmark = svgTitleText.includes('read') || 
                             svgTitleText.includes('check') || 
                             svgTitleText.includes('schedule') || 
                             r.querySelector('[data-icon*="check"], [data-icon*="status-"]') !== null;

          var isDraft = r.querySelector('[data-icon="draft"]') !== null;

          allEligibleRows.push(r);

          // Categorize rows into pools
          if (isUnread) {
              unreadRows.push(r);
          } else if (!hasCheckmark && !isDraft) {
              unrepliedRows.push(r); // Customer sent last message, needs reply
          } else if (hasCheckmark && !isDraft) {
              randomPool.push(r);
          }
      }

      if (strategy === 'hybrid') {
          if (unreadRows.length > 0) {
              strategy = 'unread';
          } else {
              strategy = 'oldest';
          }
      }

      // Deep Scroll Digging Logic
      if (strategy === 'oldest') {
          // Increased threshold to 150px to account for WhatsApp loading spinners/padding
          var isAtBottom = Math.abs(scrollContainer.scrollHeight - scrollContainer.scrollTop - scrollContainer.clientHeight) < 150;
          
          if (!isAtBottom) {
              scrollContainer.scrollBy({ top: scrollContainer.clientHeight * 2, behavior: 'auto' });
              setAutoStatus('Auto Mode: Digging for old chats...', '#f59e0b');
              return; 
          } else {
              setAutoStatus('Auto Mode: Target found at bottom', '#10b981');
              
              // Re-query to prevent stale detached nodes
              var freshRows = Array.from(chatList.querySelectorAll('div[role="row"], div[role="listitem"]'));
              targetRow = unrepliedRows[unrepliedRows.length - 1] || randomPool[randomPool.length - 1];
              
              // AGGRESSIVE FALLBACK: If standard arrays are empty at the bottom, force the absolute last valid row
              if (!targetRow) {
                  utpDebug('Standard pools empty at bottom. Forcing fallback to last valid row.');
                  var validRows = freshRows.filter(function(r) {
                      var text = r.textContent || r.innerText || '';
                      var isGroup = r.querySelector('[data-icon="default-group"]') || text.includes(', ');
                      var isProcessed = r.getAttribute('data-utp-processed') === 'true';
                      return !isGroup && !isProcessed;
                  });
                  targetRow = validRows[validRows.length - 1];
              }

              // If EVERYTHING at the bottom is processed, bump up to find older unreplied ones
              if (!targetRow) {
                  utpDebug('No valid rows at absolute bottom. Bumping scroll up...');
                  scrollContainer.scrollBy({ top: -400, behavior: 'auto' });
                  return;
              }
          }
      } else if (strategy === 'unread') {
        targetRow = unreadRows[0] || unrepliedRows[0] || allEligibleRows[0];
      } else if (strategy === 'unreplied') {
        targetRow = unrepliedRows[0] || unreadRows[0] || allEligibleRows[0];
      } else if (strategy === 'random') {
        targetRow = allEligibleRows.length > 0 ? allEligibleRows[Math.floor(Math.random() * allEligibleRows.length)] : (unreadRows[0] || unrepliedRows[0]);
      }

      if (targetRow) {
          var titleEl = targetRow.querySelector('span[title], span[dir="auto"]');
          var expectedTitle = titleEl ? (titleEl.getAttribute('title') || titleEl.textContent).trim() : 'Customer';
          utpDebug('Opening chat "' + expectedTitle + '" for direct processing...');
          
          window.utpPipelineActive = true; // LOCK PIPELINE
          setAutoStatus('Auto Mode: Opening ' + expectedTitle + '...', '#f59e0b');
          
          safeOpenChat(targetRow).then(function() {
              return waitForMessagesToMount(expectedTitle, 4000);
          }).then(async function(messagesReady) {
              if (!messagesReady) {
                  utpDebug('Messages did not finish mounting for "' + expectedTitle + '". Skipping for now.');
                  return;
              }

              if (WhatsAppDOM.isGroupChat()) {
                  utpDebug('Chat "' + expectedTitle + '" is a group chat. Skipping.');
                  targetRow.setAttribute('data-utp-processed', 'true');
                  return;
              }

              // Scrape context directly after DOM mounts
              var context = WhatsAppDOM.getChatContext();
              if (!context || !context.messages || context.messages.length === 0) {
                  utpDebug('No readable messages in "' + expectedTitle + '".');
                  return;
              }

              var lastMsg = context.messages[context.messages.length - 1];

              // CHECK: Did WE send the last message?
              if (lastMsg.isFromMe) {
                  utpDebug('Last message in "' + expectedTitle + '" was sent by Agent. No reply needed.');
                  targetRow.setAttribute('data-utp-processed', 'true');
                  // Safely close active chat
                  document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape', keyCode: 27, which: 27 }));
                  return;
              }

              // CHECK: Is the customer in an active 60s cooldown?
              var lastReplyTime = window.utpChatCooldowns.get(expectedTitle) || 0;
              if (Date.now() - lastReplyTime < 60000) {
                  utpDebug('Cooldown active for ' + expectedTitle + '. Skipping.');
                  document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape', keyCode: 27, which: 27 }));
                  return;
              }

              // CUSTOMER MESSAGE CONFIRMED -> GENERATE AND SEND REPLY
              utpDebug('Customer message detected in "' + expectedTitle + '". Generating reply...');
              
              const success = await executeDirectReplyPipeline(context, data);

              if (success) {
                  // Stamp as processed ONLY after verified delivery
                  targetRow.setAttribute('data-utp-processed', 'true');
                  
                  setTimeout(function() {
                      document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape', keyCode: 27, which: 27 }));
                  }, 1500);
              } else {
                  console.warn('[UTP DEBUG] Reply pipeline failed for "' + expectedTitle + '". Removing lock to allow future retry.');
                  targetRow.removeAttribute('data-utp-processed'); // DO NOT SKIP ON FAILURE
                  
                  document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape', keyCode: 27, which: 27 }));
              }

          }).catch(function(err) {
              console.error('[UTP DEBUG] Inline pipeline error for "' + expectedTitle + '":', err);
          }).finally(function() {
              refreshSidebarFilters(strategy, function() {
                  window.utpPipelineActive = false; // UNLOCK ONLY WHEN ENTIRE SEQUENCE ENDS
              });
          });

      } else {
          // Smart Virtualized Scrolling
          scrollContainer.scrollBy({ top: scrollContainer.clientHeight || 400, behavior: 'auto' });
          setAutoStatus('Auto Mode: Scrolling inbox...', '#00a884');
          
          if (scrollContainer.scrollTop === window.lastAmScrollTop) {
              scrollContainer.scrollTo({ top: 0, behavior: 'auto' });
              window.lastAmScrollTop = -1;
          } else {
              window.lastAmScrollTop = scrollContainer.scrollTop;
          }
      }
      } catch (err) {
          console.error('[UTP] Loop Error:', err);
      } finally {
          window.utpIsScanning = false;
      }
    });
  }, 2000);


  // BUG FIX: Dynamic Timestamp-validated watchdog breaker
  const deadlockInterval = setInterval(function() {
    if (!chrome.runtime || !chrome.runtime.id) {
        clearInterval(deadlockInterval);
        return;
    }

    // Fast idle guard: zero storage reads when neither lock is held
    if (!window.utpIsScanning && !window.utpPipelineActive) {
        window.utpScanLockedAt = null;
        window.utpPipelineLockedAt = null;
        return;
    }

    chrome.storage.local.get(['llmTimeout'], function(data) {
        var now = Date.now();
        var userTimeoutMs = (parseInt(data.llmTimeout, 10) || 180) * 1000;
        var watchdogLimit = userTimeoutMs + 60000; // Add 60s grace buffer

        // 1. SCAN LOCK PROTECTION
        if (window.utpIsScanning) {
          if (!window.utpScanLockedAt) window.utpScanLockedAt = now;
          if (now - window.utpScanLockedAt > watchdogLimit) {
              console.warn(`[UTP] utpIsScanning deadlock (>${watchdogLimit/1000}s) — force resetting.`);
              window.utpIsScanning = false;
              window.utpScanLockedAt = null;
          }
        } else {
          window.utpScanLockedAt = null;
        }

        // 2. PIPELINE LOCK PROTECTION
        if (window.utpPipelineActive) {
          if (!window.utpPipelineLockedAt) window.utpPipelineLockedAt = now;
          if (now - window.utpPipelineLockedAt > watchdogLimit) {
              console.warn(`[UTP] utpPipelineActive deadlock (>${watchdogLimit/1000}s) — force resetting.`);
              window.utpPipelineActive = false;
              window.utpPipelineLockedAt = null;
          }
        } else {
          window.utpPipelineLockedAt = null;
        }
    });
  }, 10000);

  async function autoSendDraft(editorElement, expectedChatName, expectedDraftText) {
    // 1. REVALIDATE RECIPIENT
    var currentChat = WhatsAppDOM.getChatName();
    if (!currentChat || (expectedChatName && currentChat !== expectedChatName)) {
      console.warn('[UTP Send] Pre-send revalidation failed: active chat "' + currentChat + '" does not match expected "' + expectedChatName + '". Aborting send.');
      setAutoStatus('Auto Mode: Chat changed, send aborted', '#ef4444');
      return false;
    }

    // 2. REVALIDATE GROUP STATUS
    if (WhatsAppDOM.isGroupChat()) {
      console.warn('[UTP Send] Pre-send revalidation failed: Group chat detected. Aborting send.');
      setAutoStatus('Auto Mode: Group detected, send aborted', '#ef4444');
      return false;
    }

    // 3. REVALIDATE STOP SWITCH & IMPORT-ONLY GUARD
    var freshSettings = await new Promise(function(r) {
      chrome.storage.local.get(['botEnabled', 'autoReplyEnabled', 'importCrawlEnabled', 'autoTargetStrategy'], r);
    });
    if (freshSettings.importCrawlEnabled || freshSettings.autoTargetStrategy === 'import_only') {
      console.warn('[UTP Send] Safety block: Import-Only Crawl mode is active. Refusing to send.');
      return false;
    }
    if (!freshSettings.botEnabled || !freshSettings.autoReplyEnabled) {
      console.warn('[UTP Send] Pre-send revalidation failed: Auto-reply disabled/stopped. Aborting send.');
      setAutoStatus('Auto Mode: Stopped (Send cancelled)', '#8696a0');
      return false;
    }

    // 4. REVALIDATE CURRENT DRAFT IN COMPOSER
    if (!editorElement) {
      editorElement = document.querySelector('#main footer div[contenteditable="true"], #main div[contenteditable="true"]');
    }
    if (!editorElement) {
      console.warn('[UTP Send] Pre-send revalidation failed: Compose box not found.');
      return false;
    }

    var currentContent = (editorElement.innerText || editorElement.textContent || '').trim();
    if (expectedDraftText && expectedDraftText.trim()) {
      var stripMd = function(str) { return str.replace(/[*_~`]/g, '').trim().replace(/\s+/g, ' '); };
      var cleanDraft = stripMd(expectedDraftText);
      var cleanContent = stripMd(currentContent);
      var prefix = cleanDraft.substring(0, Math.min(15, cleanDraft.length));
      if (!cleanContent || (!cleanContent.includes(prefix) && !cleanDraft.includes(cleanContent.substring(0, Math.min(15, cleanContent.length))))) {
        console.warn('[UTP Send] Pre-send revalidation failed: Compose box draft mismatch. Refusing to send unexpected text.');
        setAutoStatus('Auto Mode: Draft mismatch, send aborted', '#ef4444');
        return false;
      }
    }

    var initialCount = WhatsAppDOM.getMessageCount();
    editorElement.focus();

    // Dispatch simulated Enter key sequence to send the message
    var enterOpts = {
      key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
      bubbles: true, cancelable: true, view: window
    };

    editorElement.dispatchEvent(new KeyboardEvent('keydown', enterOpts));
    editorElement.dispatchEvent(new KeyboardEvent('keypress', enterOpts));
    editorElement.dispatchEvent(new KeyboardEvent('keyup', enterOpts));
    
    // Fallback: If Enter didn't send within 400ms, hunt for any rendered Send Icon and click it
    setTimeout(function() {
      var sendBtn = document.querySelector(
        'button[data-testid="compose-btn-send"], button[data-testid="send"], [data-icon="send"], [data-icon="wds-ic-send-solid"], [data-icon*="send"], button[aria-label*="Send" i]'
      );
      if (sendBtn) {
        var clickTarget = sendBtn.closest('button') || sendBtn;
        simulateHumanClick(clickTarget);
        try { clickTarget.click(); } catch (e) {}
      }
    }, 400);

    // 5. VERIFY ACTUAL SEND OUTCOME OVER UP TO 3.2 SECONDS
    var isVerified = false;
    var startTime = Date.now();
    while (Date.now() - startTime < 3200) {
      await new Promise(function(r) { setTimeout(r, 300); });
      var postCheckText = (editorElement.innerText || editorElement.textContent || '').trim();
      var boxCleared = (postCheckText === '' || postCheckText === '\n');
      var newCount = WhatsAppDOM.getMessageCount();
      var countIncremented = (newCount > initialCount);

      if (boxCleared && (countIncremented || Date.now() - startTime >= 1200)) {
        isVerified = true;
        if (expectedDraftText) {
          var dt = expectedDraftText.trim();
          utpTrackOutgoing(dt);
          utpTrackOutgoing(dt.replace(/[*_~`]/g, '').trim());
        }
        break;
      }
    }

    return isVerified;
  }

  // pasteMedia removed — dead code (executeMediaTransmission handles this inline)

  /**
   * Processes a matched media vault item and routes it to the WhatsApp DOM
   * Place or update this function inside your content.js execution pipeline
   */
  async function executeMediaTransmission(matchedItem, editorItem) {
      if (!matchedItem) return;
  
      // 1. If a file/image exists (type 'file' or 'mixed')
      if ((matchedItem.type === 'file' || matchedItem.type === 'mixed') && matchedItem.data) {
          try {
              // Validate Base64 data URI format before attempting decode
              if (typeof matchedItem.data !== 'string' || !matchedItem.data.includes(',')) {
                  console.error('[UTP Core] Invalid Base64 data URI. Skipping media transmission.');
                  return;
              }
              // CSP/Manifest V3 safe Base64 decoding (Bypasses fetch blocks)
              const base64Data = matchedItem.data.split(',')[1];
              if (!base64Data) {
                  console.error('[UTP Core] Empty Base64 payload after split. Skipping.');
                  return;
              }
              const byteString = atob(base64Data);
              const ab = new ArrayBuffer(byteString.length);
              const ia = new Uint8Array(ab);
              for (let i = 0; i < byteString.length; i++) {
                  ia[i] = byteString.charCodeAt(i);
              }
              const blob = new Blob([ab], { type: matchedItem.mimeType });
              const file = new File([blob], matchedItem.fileName, { type: matchedItem.mimeType });
  
              // Create a simulated paste event
              const dataTransfer = new DataTransfer();
              dataTransfer.items.add(file);
              
              const pasteEvent = new ClipboardEvent('paste', {
                  clipboardData: dataTransfer,
                  bubbles: true,
                  cancelable: true
              });
  
              // Dispatch paste strictly to the active WhatsApp text box, not the #main wrapper
              editorItem.focus();
              editorItem.dispatchEvent(pasteEvent);
              
              // Wait 1500ms for WhatsApp's media preview modal to fully render
              await new Promise(resolve => setTimeout(resolve, 1500));
  
          } catch (err) {
              console.error('[UTP Core] Failed executing file transmission:', err);
          }
      } 
      // 2. Alternate Case: Link only
      else if (matchedItem.type === 'link' && matchedItem.link) {
          WhatsAppDOM.insertDraft(matchedItem.link);
      }
  }

  async function executeDirectReplyPipeline(context, data) {
    try {
      if (data && (data.importCrawlEnabled || data.autoTargetStrategy === 'import_only')) {
        console.warn('[UTP Pipeline] Blocked reply pipeline while Import-Only Crawl mode is active.');
        return false;
      }
      setAutoStatus('Auto Mode: Generating reply...', '#8b5cf6');
      
      // BUG 2 FIX: Dashboard saves mode under 'savedIndustryMode', not 'industryMode'
      var industryMode = await new Promise(function(r) { 
          chrome.storage.local.get(['savedIndustryMode'], function(res) { r(res.savedIndustryMode || 'custom'); }); 
      });

      utpDebug('Sending ' + context.messages.length + ' messages of "' + context.chatName + '" to LLM provider...');

      var llmResponse = await new Promise(function(res) {
        chrome.runtime.sendMessage({
          action: 'generateReply',
          chatContext: context,
          providerInfo: data.providerInfo,
          industryMode: industryMode
        }, function(response) { 
            if (chrome.runtime.lastError) {
                console.error('[UTP DEBUG] Runtime error communicating with background:', chrome.runtime.lastError.message);
                res({ error: chrome.runtime.lastError.message });
            } else {
                res(response); 
            }
        });
      });

      if (llmResponse && llmResponse.status === 'success' && llmResponse.data) {
        // 1. REVALIDATE RECIPIENT & CONVERSATION BEFORE TOUCHING COMPOSER
        var currentChatName = WhatsAppDOM.getChatName();
        if (!currentChatName || currentChatName !== context.chatName) {
          console.warn('[UTP Pipeline] Operator switched chats away from "' + context.chatName + '". Aborting auto-send.');
          setAutoStatus('Auto Mode: Chat changed, aborted', '#f59e0b');
          return false;
        }

        if (WhatsAppDOM.isGroupChat()) {
          console.warn('[UTP Pipeline] Group chat detected. Aborting auto-send.');
          return false;
        }

        // Re-check stop state from storage
        var freshStorage = await new Promise(function(r) {
          chrome.storage.local.get(['botEnabled', 'autoReplyEnabled'], r);
        });
        if (!freshStorage.botEnabled || !freshStorage.autoReplyEnabled) {
          console.warn('[UTP Pipeline] Auto-Reply disabled during generation. Aborting.');
          setAutoStatus('Auto Mode: Paused', '#8696a0');
          return false;
        }

        // Trigger visual HUD if lead captured
        if (llmResponse.extractedInfo && llmResponse.extractedInfo !== 'N/A') {
            showExtractionHUD(llmResponse.extractedInfo);
        }

        if (llmResponse.matchedItem) {
            // --- MEDIA FILE INJECTION PIPELINE ---
            setAutoStatus('Auto Mode: Attaching Media...', '#10b981');
            var editor = document.querySelector('#main footer div[contenteditable="true"], #main div[contenteditable="true"]');
            
            if (editor) {
                editor.focus();
                
                await executeMediaTransmission(llmResponse.matchedItem, editor);
                
                // Wait for the WhatsApp Media Preview screen to animate in
                await new Promise(function(r) { setTimeout(r, 1800); });
                
                var midChatCheck = WhatsAppDOM.getChatName();
                if (midChatCheck !== context.chatName) {
                    console.warn('[UTP Pipeline] Chat switched during media render. Aborting.');
                    return false;
                }

                setAutoStatus('Auto Mode: Adding Caption...', '#10b981');
                WhatsAppDOM.insertDraft(llmResponse.data);
                
                await new Promise(function(r) { setTimeout(r, 800); });
                
                var preSendCheck = WhatsAppDOM.getChatName();
                if (preSendCheck !== context.chatName) {
                    console.warn('[UTP Pipeline] Chat switched right before media send. Aborting.');
                    return false;
                }

                setAutoStatus('Auto Mode: Sending Media...', '#10b981');
                var activeEditor = document.querySelector('div[role="dialog"] div[contenteditable="true"], [data-testid="drawer-middle"] div[contenteditable="true"]') ||
                                   document.querySelector('#main footer div[contenteditable="true"], #main div[contenteditable="true"]');
                var mediaSent = await autoSendDraft(activeEditor, context.chatName, llmResponse.data);
                if (mediaSent) {
                    if (llmResponse.data) {
                        utpTrackOutgoing(llmResponse.data.trim());
                        utpTrackOutgoing(llmResponse.data.trim().replace(/[*_~`]/g, '').trim());
                    }
                    setAutoStatus('Auto Mode: Sent (Verified) ✓', '#10b981');
                    utpSetCooldown(context.chatName);
                    return true;
                } else {
                    setAutoStatus('Auto Mode: Send Unconfirmed (Review chat)', '#f59e0b');
                    return false;
                }
            } else {
                return false;
            }
        } else {
            // --- STANDARD TEXT PIPELINE ---
            setAutoStatus('Auto Mode: Typing reply...', '#10b981');
            WhatsAppDOM.insertDraft(llmResponse.data);
            
            var typingDelay = 600;
            if (data && data.replyDelay) {
                typingDelay = (parseInt(data.replyDelay, 10) || 1) * 1000;
            }
            if (data && data['human-typing-toggle']) {
                typingDelay += Math.floor(Math.random() * 2000);
            }
            
            await new Promise(function(r) { setTimeout(r, typingDelay); });
            
            // SECOND REVALIDATION IMMEDIATELY BEFORE SENDING
            var finalChat = WhatsAppDOM.getChatName();
            if (finalChat !== context.chatName) {
                console.warn('[UTP Pipeline] Chat switched right before send. Aborting auto-send.');
                return false;
            }

            setAutoStatus('Auto Mode: Sending...', '#10b981');
            var textEditor = document.querySelector('#main footer div[contenteditable="true"], #main div[contenteditable="true"]');
            var textSent = await autoSendDraft(textEditor, context.chatName, llmResponse.data);
            if (textSent) {
                if (llmResponse.data) {
                    utpTrackOutgoing(llmResponse.data.trim());
                    utpTrackOutgoing(llmResponse.data.trim().replace(/[*_~`]/g, '').trim());
                }
                setAutoStatus('Auto Mode: Sent (Verified) ✓', '#10b981');
                utpSetCooldown(context.chatName);
                return true;
            } else {
                setAutoStatus('Auto Mode: Send Unconfirmed (Review chat)', '#f59e0b');
                return false;
            }
        }
      } else {
        throw new Error((llmResponse && llmResponse.error) ? llmResponse.error : 'LLM returned empty or failed.');
      }
    } catch (err) {
      console.error('[UTP DEBUG] Pipeline Error Full Stack:', err);
      const safeErrorMessage = err.message ? err.message.substring(0, 50) : 'Unknown Error';
      setAutoStatus('Pipeline Error: ' + safeErrorMessage, '#ef4444');
      return false;
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Manual Copilot Action Bar (Auto-Draft, Products, Templates, TL;DR)*/
  /* ------------------------------------------------------------------ */
  function injectManualGenerateButton() {
      // Only inject if a chat is actively open
      var footer = document.querySelector('#main footer');
      if (!footer) return;

      // Don't inject twice
      if (document.getElementById('utp-in-chat-toolbar') || document.getElementById('utp-manual-draft-btn')) return;

      var bar = document.createElement('div');
      bar.id = 'utp-in-chat-toolbar';
      bar.style.position = 'absolute';
      bar.style.bottom = '100%';
      bar.style.right = '16px';
      bar.style.marginBottom = '8px';
      bar.style.display = 'flex';
      bar.style.alignItems = 'center';
      bar.style.gap = '6px';
      bar.style.zIndex = '1000';

      // 1. AUTO-DRAFT BUTTON
      var btn = document.createElement('button');
      btn.id = 'utp-manual-draft-btn';
      btn.innerHTML = '✨ Auto-Draft';
      btn.style.padding = '6px 12px';
      btn.style.background = '#00a884';
      btn.style.color = '#ffffff';
      btn.style.borderRadius = '16px';
      btn.style.fontSize = '12px';
      btn.style.fontWeight = 'bold';
      btn.style.border = 'none';
      btn.style.cursor = 'pointer';
      btn.style.boxShadow = '0 2px 5px rgba(0,0,0,0.2)';
      btn.style.transition = 'all 0.2s';
      
      btn.onmouseover = function() { btn.style.background = '#008f6f'; btn.style.transform = 'translateY(-1px)'; };
      btn.onmouseout = function() { btn.style.background = '#00a884'; btn.style.transform = 'translateY(0px)'; };

      btn.addEventListener('click', async function() {
          if (btn.innerText === '⏳ Thinking...') return;
          try {
              btn.innerText = '⏳ Thinking...';
              btn.style.background = '#f59e0b';
              
              var context = WhatsAppDOM.getChatContext();
              context.messages = WhatsAppDOM.getMessages() || [];
              if (!context || !context.chatName) throw new Error('No active chat selected.');

              var storageData = await new Promise(function(resolve) {
                  chrome.storage.local.get(['providerInfo', 'savedIndustryMode'], function(data) {
                      resolve(data);
                  });
              });
              var providerInfo = storageData.providerInfo || {};
              var industryMode = storageData.savedIndustryMode || 'custom';
              if (!providerInfo.model) throw new Error('No LLM model configured. Open Dashboard > Settings.');

              chrome.runtime.sendMessage({
                  action: 'generateReply',
                  chatContext: context,
                  providerInfo: providerInfo,
                  industryMode: industryMode
              }, function(response) {
                  if (chrome.runtime.lastError) {
                      var errMsg = chrome.runtime.lastError.message || 'Runtime error';
                      btn.innerText = '❌ ' + errMsg.substring(0, 30);
                      btn.style.background = '#ef4444';
                      setTimeout(function() { btn.innerText = '✨ Auto-Draft'; btn.style.background = '#00a884'; }, 4000);
                      return;
                  }
                  if (!response || response.status !== 'success') {
                      var errDetail = (response && response.error) ? response.error : 'No response';
                      btn.innerText = '❌ ' + errDetail.substring(0, 30);
                      btn.style.background = '#ef4444';
                      setTimeout(function() { btn.innerText = '✨ Auto-Draft'; btn.style.background = '#00a884'; }, 4000);
                      return;
                  }

                  var currentChatName = WhatsAppDOM.getChatName();
                  if (!currentChatName || currentChatName !== context.chatName) {
                      btn.innerText = '⚠️ Chat Switched';
                      btn.style.background = '#f59e0b';
                      setTimeout(function() { btn.innerText = '✨ Auto-Draft'; btn.style.background = '#00a884'; }, 3000);
                      return;
                  }

                  WhatsAppDOM.insertDraft(response.data);
                  if (response.data) {
                      utpTrackOutgoing(response.data.trim());
                      utpTrackOutgoing(response.data.trim().replace(/[*_~`]/g, '').trim());
                  }
                  
                  btn.innerText = '✅ Drafted!';
                  btn.style.background = '#10b981';
                  setTimeout(function() { btn.innerText = '✨ Auto-Draft'; btn.style.background = '#00a884'; }, 2000);
              });
              
          } catch (err) {
              console.error('[UTP Manual] Error:', err);
              var safeMsg = err.message ? err.message.substring(0, 35) : 'Unknown Error';
              btn.innerText = '❌ ' + safeMsg;
              btn.style.background = '#ef4444';
              setTimeout(function() { btn.innerText = '✨ Auto-Draft'; btn.style.background = '#00a884'; }, 3000);
          }
      });

      // 2. PRODUCTS PICKER BUTTON
      var btnProducts = document.createElement('button');
      btnProducts.id = 'utp-bar-products';
      btnProducts.innerHTML = '🛍️';
      btnProducts.title = 'Insert Product Card';
      btnProducts.style.padding = '6px 10px';
      btnProducts.style.background = '#202c33';
      btnProducts.style.color = '#e9edef';
      btnProducts.style.border = '1px solid rgba(134,150,160,0.3)';
      btnProducts.style.borderRadius = '16px';
      btnProducts.style.fontSize = '12px';
      btnProducts.style.cursor = 'pointer';

      btnProducts.addEventListener('click', function(e) {
          e.stopPropagation();
          var existing = document.getElementById('utp-floating-picker');
          if (existing) { existing.remove(); return; }

          chrome.runtime.sendMessage({ action: 'getProducts' }, function(res) {
              var list = (res && (res.products || res.data)) ? (res.products || res.data) : [];
              var popup = document.createElement('div');
              popup.id = 'utp-floating-picker';
              popup.style.position = 'absolute';
              popup.style.bottom = '44px';
              popup.style.right = '0';
              popup.style.width = '280px';
              popup.style.maxHeight = '320px';
              popup.style.overflowY = 'auto';
              popup.style.background = '#111b21';
              popup.style.border = '1px solid #2a3942';
              popup.style.borderRadius = '12px';
              popup.style.boxShadow = '0 6px 20px rgba(0,0,0,0.5)';
              popup.style.padding = '10px';
              popup.style.color = '#e9edef';
              popup.style.zIndex = '9999';

              popup.innerHTML = `
                <div style="font-weight:700; font-size:12px; margin-bottom:8px; display:flex; justify-content:space-between;">
                  <span>🛍️ Product Catalog</span>
                  <span style="cursor:pointer;" id="utp-close-prod-picker">&times;</span>
                </div>
                <div style="display:flex; flex-direction:column; gap:6px;">
                  ${list.length === 0 ? '<div style="font-size:11px; color:#8696a0;">No products in catalog. Add them in Dashboard.</div>' : ''}
                  ${list.map(function(p, i) {
                    var prodName = String(p.title || p.name || 'Product').replace(/</g, '&lt;');
                    return '<div data-prod-idx="' + i + '" class="utp-picker-item" style="padding:6px 8px; border-radius:8px; background:#202c33; cursor:pointer; font-size:11px; transition:0.15s;">' +
                      '<div style="font-weight:600; color:#e9edef;">' + prodName + '</div>' +
                      '<div style="color:#00a884; font-size:10px;">₹' + Number(p.price || 0).toLocaleString('en-IN') + ' • ' + (p.stockStatus || 'in_stock') + '</div>' +
                    '</div>';
                  }).join('')}
                </div>
              `;

              popup.querySelectorAll('.utp-picker-item').forEach(function(el) {
                  el.addEventListener('click', function() {
                      var idx = parseInt(el.getAttribute('data-prod-idx'));
                      var p = list[idx];
                      if (p) {
                          chrome.runtime.sendMessage({ action: 'formatProductCard', product: p }, function(cardRes) {
                              var cardText = (cardRes && (cardRes.card || cardRes.data)) ? (cardRes.card || cardRes.data) : ('*' + (p.title || p.name) + '*\nPrice: ₹' + p.price);
                              WhatsAppDOM.insertDraft(cardText);
                          });
                      }
                      popup.remove();
                  });
              });

              var closeBtn = popup.querySelector('#utp-close-prod-picker');
              if (closeBtn) closeBtn.onclick = function() { popup.remove(); };

              bar.appendChild(popup);
          });
      });

      // 3. TEMPLATES PICKER BUTTON
      var btnTemplates = document.createElement('button');
      btnTemplates.id = 'utp-bar-templates';
      btnTemplates.innerHTML = '📝';
      btnTemplates.title = 'Canned Response Templates';
      btnTemplates.style.padding = '6px 10px';
      btnTemplates.style.background = '#202c33';
      btnTemplates.style.color = '#e9edef';
      btnTemplates.style.border = '1px solid rgba(134,150,160,0.3)';
      btnTemplates.style.borderRadius = '16px';
      btnTemplates.style.fontSize = '12px';
      btnTemplates.style.cursor = 'pointer';

      btnTemplates.addEventListener('click', function(e) {
          e.stopPropagation();
          var existing = document.getElementById('utp-floating-picker');
          if (existing) { existing.remove(); return; }

          chrome.runtime.sendMessage({ action: 'getTemplates' }, function(res) {
              var list = (res && (res.templates || res.data)) ? (res.templates || res.data) : [];
              var popup = document.createElement('div');
              popup.id = 'utp-floating-picker';
              popup.style.position = 'absolute';
              popup.style.bottom = '44px';
              popup.style.right = '0';
              popup.style.width = '280px';
              popup.style.maxHeight = '320px';
              popup.style.overflowY = 'auto';
              popup.style.background = '#111b21';
              popup.style.border = '1px solid #2a3942';
              popup.style.borderRadius = '12px';
              popup.style.boxShadow = '0 6px 20px rgba(0,0,0,0.5)';
              popup.style.padding = '10px';
              popup.style.color = '#e9edef';
              popup.style.zIndex = '9999';

              popup.innerHTML = `
                <div style="font-weight:700; font-size:12px; margin-bottom:8px; display:flex; justify-content:space-between;">
                  <span>📝 Canned Responses</span>
                  <span style="cursor:pointer;" id="utp-close-tmpl-picker">&times;</span>
                </div>
                <div style="display:flex; flex-direction:column; gap:6px;">
                  ${list.length === 0 ? '<div style="font-size:11px; color:#8696a0;">No templates saved. Add them in Dashboard.</div>' : ''}
                  ${list.map(function(t, i) {
                    var tmplTitle = String(t.title || t.shortcut || 'Template').replace(/</g, '&lt;');
                    var tmplBody = String(t.content || t.text || '').replace(/</g, '&lt;');
                    return '<div data-tmpl-idx="' + i + '" class="utp-tmpl-item" style="padding:6px 8px; border-radius:8px; background:#202c33; cursor:pointer; font-size:11px;">' +
                      '<div style="font-weight:600; color:#e9edef;">' + tmplTitle + '</div>' +
                      '<div style="color:#8696a0; font-size:10px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">' + tmplBody + '</div>' +
                    '</div>';
                  }).join('')}
                </div>
              `;

              popup.querySelectorAll('.utp-tmpl-item').forEach(function(el) {
                  el.addEventListener('click', function() {
                      var idx = parseInt(el.getAttribute('data-tmpl-idx'));
                      var t = list[idx];
                      var bodyText = t ? (t.content || t.text) : '';
                      if (bodyText) {
                          var contact = WhatsAppDOM.getChatName() || 'Valued Customer';
                          var interpolated = bodyText.replace(/\{\{name\}\}/gi, contact).replace(/\{\{customerName\}\}/gi, contact);
                          WhatsAppDOM.insertDraft(interpolated);
                      }
                      popup.remove();
                  });
              });

              var closeBtn = popup.querySelector('#utp-close-tmpl-picker');
              if (closeBtn) closeBtn.onclick = function() { popup.remove(); };

              bar.appendChild(popup);
          });
      });

      // 4. TL;DR SUMMARY BUTTON
      var btnSummary = document.createElement('button');
      btnSummary.id = 'utp-bar-summary';
      btnSummary.innerHTML = '⚡';
      btnSummary.title = 'TL;DR Chat Summary';
      btnSummary.style.padding = '6px 10px';
      btnSummary.style.background = '#202c33';
      btnSummary.style.color = '#e9edef';
      btnSummary.style.border = '1px solid rgba(134,150,160,0.3)';
      btnSummary.style.borderRadius = '16px';
      btnSummary.style.fontSize = '12px';
      btnSummary.style.cursor = 'pointer';

      btnSummary.addEventListener('click', async function() {
          btnSummary.innerText = '⏳';
          try {
              var ctx = WhatsAppDOM.getChatContext();
              var res = await new Promise(function(resolve) {
                  chrome.runtime.sendMessage({ action: 'summarizeChat', chatContext: ctx }, resolve);
              });
              btnSummary.innerText = '⚡';
              if (res && (res.status === 'success' || res.status === 'ok') && res.summary) {
                  alert('📋 TL;DR Chat Summary:\n\n' + res.summary);
              } else {
                  alert('Unable to summarize: ' + (res && res.error ? res.error : 'Not enough message history.'));
              }
          } catch (e) {
              btnSummary.innerText = '⚡';
              alert('Summary error: ' + e.message);
          }
      });

      // 5. TRANSLATE BUTTON
      var btnTranslate = document.createElement('button');
      btnTranslate.id = 'utp-bar-translate';
      btnTranslate.innerHTML = '🌐';
      btnTranslate.title = 'Translate Compose Box (Hindi / Spanish / Arabic)';
      btnTranslate.style.padding = '6px 10px';
      btnTranslate.style.background = '#202c33';
      btnTranslate.style.color = '#e9edef';
      btnTranslate.style.border = '1px solid rgba(134,150,160,0.3)';
      btnTranslate.style.borderRadius = '16px';
      btnTranslate.style.fontSize = '12px';
      btnTranslate.style.cursor = 'pointer';

      btnTranslate.addEventListener('click', function() {
          var draft = WhatsAppDOM.getDraft();
          if (!draft || !draft.trim()) {
              alert('Please type or auto-draft a message into the compose box first, then click translate.');
              return;
          }
          var targetLang = prompt('Translate draft to which language? (e.g. Hindi, Spanish, Arabic, French, German, Gujarati):', 'Hindi');
          if (!targetLang) return;
          btnTranslate.innerText = '⏳';
          chrome.runtime.sendMessage({ action: 'translateDraft', text: draft, targetLanguage: targetLang }, function(res) {
              btnTranslate.innerText = '🌐';
              var outText = res && (res.translation || res.translatedText);
              if (res && (res.status === 'success' || res.status === 'ok') && outText) {
                  WhatsAppDOM.insertDraft(outText);
              } else {
                  alert('Translation failed: ' + (res && res.error ? res.error : 'API error'));
              }
          });
      });

      // 6. FORMATTING PILLS (*B*, _I_, ~S~)
      var fmtGroup = document.createElement('div');
      fmtGroup.style.display = 'flex';
      fmtGroup.style.gap = '2px';
      fmtGroup.style.background = '#202c33';
      fmtGroup.style.borderRadius = '16px';
      fmtGroup.style.padding = '2px 6px';
      fmtGroup.style.border = '1px solid rgba(134,150,160,0.3)';

      function createFmtBtn(label, marker, title) {
          var b = document.createElement('button');
          b.innerText = label;
          b.title = title;
          b.style.background = 'none';
          b.style.border = 'none';
          b.style.color = '#8696a0';
          b.style.fontSize = '11px';
          b.style.cursor = 'pointer';
          b.style.padding = '2px 4px';
          b.style.fontWeight = 'bold';
          b.onmouseover = function() { b.style.color = '#00a884'; };
          b.onmouseout = function() { b.style.color = '#8696a0'; };
          b.addEventListener('click', function() {
              var cur = WhatsAppDOM.getDraft();
              WhatsAppDOM.insertDraft(cur + ' ' + marker + 'text' + marker);
          });
          return b;
      }

      fmtGroup.appendChild(createFmtBtn('*B*', '*', 'Bold (*text*)'));
      fmtGroup.appendChild(createFmtBtn('_I_', '_', 'Italic (_text_)'));
      fmtGroup.appendChild(createFmtBtn('~S~', '~', 'Strikethrough (~text~)'));

      bar.appendChild(btn);
      bar.appendChild(btnProducts);
      bar.appendChild(btnTemplates);
      bar.appendChild(btnSummary);
      bar.appendChild(btnTranslate);
      bar.appendChild(fmtGroup);

      if (!footer.style.position && window.getComputedStyle(footer).position === 'static') {
          footer.style.position = 'relative';
      }
      footer.appendChild(bar);
  }

  /* ------------------------------------------------------------------ */
  /*  5. Global WhatsApp Web Keyboard Shortcuts                         */
  /* ------------------------------------------------------------------ */
  window.addEventListener('keydown', function (e) {
    // Alt + D: Trigger Auto-Draft
    if (e.altKey && (e.key === 'd' || e.key === 'D')) {
      e.preventDefault();
      var draftBtn = document.getElementById('utp-manual-draft-btn');
      if (draftBtn) draftBtn.click();
    }
    // Alt + S: Emergency Stop / Pause Auto-Reply & Import Crawl
    if (e.altKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      chrome.storage.local.set({ autoReplyEnabled: false, botEnabled: false, importCrawlEnabled: false }, function() {
        setAutoStatus('Bot & Import Crawl: STOPPED (Alt+S)', '#ef4444');
        window.utpPipelineActive = false;
        setTimeout(function() { setAutoStatus('', ''); }, 4000);
      });
    }
    // Alt + U: Toggle Side Panel / Open Studio
    if (e.altKey && (e.key === 'u' || e.key === 'U')) {
      e.preventDefault();
      var toggleBtn = document.getElementById('utp-toggle-btn');
      if (toggleBtn) toggleBtn.click();
    }
  });

  console.log('[UTP] Unreal Talker Pro content script loaded with visual Auto Mode support and hotkeys (Alt+D, Alt+U).');
})();

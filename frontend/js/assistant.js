/* ============================================================
   assistant.js — Global floating chat widget for Athi Soko Connect
   Include this script on any page where you want the assistant.

   Header buttons:  ↻ New chat (clears the conversation)   × Close
   ============================================================ */

(function () {
  const WELCOME =
    "Hello! I'm your Athi Soko Assistant. I can help you find service providers, understand estate fees, or navigate the portal. How can I help?";

  // 1. Inject the HTML
  const widgetHtml = `
    <button id="ai-chat-toggle" aria-label="Open Assistant" style="position:fixed; bottom:24px; right:24px; z-index:9999; background:#16233f; color:#fff; border:none; border-radius:50%; width:56px; height:56px; font-size:22px; cursor:pointer; box-shadow:0 4px 12px rgba(0,0,0,0.3); display:flex; align-items:center; justify-content:center; transition:transform 0.2s;">
      <i class="fas fa-robot"></i>
    </button>

    <div id="ai-chat-window" style="display:none; position:fixed; bottom:90px; right:24px; width:360px; height:520px; background:#fff; border-radius:12px; box-shadow:0 8px 30px rgba(0,0,0,0.2); z-index:9999; flex-direction:column; overflow:hidden; border:1px solid #e5e7eb; font-family:inherit;">

      <div style="background:#16233f; color:#fff; padding:16px; display:flex; justify-content:space-between; align-items:center;">
        <strong style="font-size:1rem;"><i class="fas fa-robot" style="color:#c8862a; margin-right:8px;"></i> Athi Assistant</strong>
        <span style="display:flex; align-items:center; gap:14px;">
          <button id="ai-chat-reset" type="button" title="Start a new chat" aria-label="Start a new chat" style="background:none; border:none; color:#fff; font-size:13px; cursor:pointer; line-height:1; display:flex; align-items:center; gap:6px; opacity:.85;">
            <i class="fas fa-rotate-right"></i> New chat
          </button>
          <button id="ai-chat-close" type="button" aria-label="Close" style="background:none; border:none; color:#fff; font-size:24px; cursor:pointer; line-height:1;">&times;</button>
        </span>
      </div>

      <div id="ai-chat-messages" style="flex:1; padding:16px; overflow-y:auto; display:flex; flex-direction:column; gap:12px; background:#f9fafb;"></div>

      <div style="padding:12px; border-top:1px solid #e5e7eb; display:flex; gap:8px; background:#fff;">
        <input type="text" id="ai-chat-input" placeholder="Ask a question..." style="flex:1; padding:10px 12px; border:1px solid #d1d5db; border-radius:6px; outline:none; font-size:0.9rem;">
        <button id="ai-chat-send" type="button" aria-label="Send" style="background:#c8862a; color:#fff; border:none; padding:0 16px; border-radius:6px; cursor:pointer; display:flex; align-items:center; justify-content:center;">
          <i class="fas fa-paper-plane"></i>
        </button>
      </div>
    </div>
  `;

  // Wait for DOM to load
  document.addEventListener("DOMContentLoaded", () => {
    document.body.insertAdjacentHTML('beforeend', widgetHtml);

    let chatHistory = [];
    let chatId = 0;          // changes on every reset, so a late reply from an old chat is ignored
    let busy = false;
    let controller = null;   // lets "New chat" cancel a request that is still running

    const toggleBtn = document.getElementById('ai-chat-toggle');
    const closeBtn = document.getElementById('ai-chat-close');
    const resetBtn = document.getElementById('ai-chat-reset');
    const win = document.getElementById('ai-chat-window');
    const input = document.getElementById('ai-chat-input');
    const sendBtn = document.getElementById('ai-chat-send');
    const messages = document.getElementById('ai-chat-messages');

    const STYLES = {
      bot:  "background:#e5e7eb; color:#16233f; padding:12px; border-radius:8px; font-size:0.9rem; align-self:flex-start; max-width:85%; line-height:1.4;",
      user: "background:#c8862a; color:#fff; padding:12px; border-radius:8px; font-size:0.9rem; align-self:flex-end; max-width:85%; line-height:1.4;",
      error:"background:#fee2e2; color:#b91c1c; padding:12px; border-radius:8px; font-size:0.9rem; align-self:flex-start; max-width:85%; line-height:1.4;"
    };

    // Add a message bubble. Text is inserted as plain text (never as HTML),
    // so nothing typed by a user or returned by the AI can inject markup.
    function addMessage(kind, text) {
      const el = document.createElement('div');
      el.style.cssText = STYLES[kind];
      el.style.whiteSpace = 'pre-wrap';      // keeps line breaks and bullet lists
      el.style.wordBreak = 'break-word';
      el.textContent = text;
      messages.appendChild(el);
      messages.scrollTop = messages.scrollHeight;
      return el;
    }

    function showWelcome() {
      messages.innerHTML = '';
      addMessage('bot', WELCOME);
    }

    function setBusy(state) {
      busy = state;
      sendBtn.disabled = state;
      sendBtn.style.opacity = state ? '0.6' : '1';
    }

    // Start over: forget the conversation, clear the window, cancel anything still loading
    function resetChat() {
      chatId++;
      if (controller) { controller.abort(); controller = null; }
      chatHistory = [];
      setBusy(false);
      input.value = '';
      showWelcome();
      input.focus();
    }

    showWelcome();

    // UI toggles
    toggleBtn.addEventListener('click', () => {
      if (win.style.display === 'none') {
        win.style.display = 'flex';
        input.focus();
        toggleBtn.style.transform = 'scale(0)'; // Hide button when open
      }
    });

    closeBtn.addEventListener('click', () => {
      win.style.display = 'none';
      toggleBtn.style.transform = 'scale(1)';
    });

    resetBtn.addEventListener('click', resetChat);

    // Message handling
    async function sendMessage() {
      const text = input.value.trim();
      if (!text || busy) return;

      const myChat = chatId;
      setBusy(true);

      addMessage('user', text);
      input.value = '';
      const loadingEl = addMessage('bot', 'Thinking...');

      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 75000);   // the server gives up after ~50 s

      try {
        // Use the global API discovery if available, otherwise fallback to localhost
        const base = typeof window.discoverApiBase === 'function'
          ? await window.discoverApiBase()
          : "http://localhost:4050/api";

        const token = localStorage.getItem("asc_token") || "";
        const headers = { "Content-Type": "application/json" };
        if (token) headers["Authorization"] = `Bearer ${token}`;

        const res = await fetch(`${base}/assistant/chat`, {
          method: "POST",
          headers,
          body: JSON.stringify({ message: text, history: chatHistory }),
          signal: controller.signal
        });

        const data = await res.json().catch(() => ({}));
        if (myChat !== chatId) return;            // the chat was reset while waiting
        loadingEl.remove();

        if (data.reply) {
          addMessage('bot', data.reply);
          chatHistory.push({ role: "user", content: text });
          chatHistory.push({ role: "assistant", content: data.reply });
        } else {
          addMessage('error', "Error: " + (data.error || 'Unknown error'));
        }
      } catch (err) {
        if (myChat !== chatId) return;            // cancelled by "New chat"
        loadingEl.remove();
        addMessage('error', err.name === 'AbortError'
          ? "The assistant took too long to answer. Please try again."
          : "Connection failed. Please try again.");
      } finally {
        clearTimeout(timeout);
        if (myChat === chatId) { setBusy(false); controller = null; input.focus(); }
      }
    }

    sendBtn.addEventListener('click', sendMessage);
    input.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') sendMessage();
    });
  });
})();
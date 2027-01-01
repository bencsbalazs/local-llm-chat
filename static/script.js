// ==========================================================================
// Local LLM — Client Script
// ==========================================================================

function escapeHtml(text) {
  if (text == null) return "";
  if (typeof text !== "string") {
    try {
      text = typeof text === "object" ? JSON.stringify(text) : String(text);
    } catch {
      text = String(text);
    }
  }
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

const SPARKLE_SVG = `
  <svg viewBox="0 0 28 28" fill="none" aria-hidden="true">
    <path
      d="M14 2C14.7 8.4 19.6 13.3 26 14C19.6 14.7 14.7 19.6 14 26C13.3 19.6 8.4 14.7 2 14C8.4 13.3 13.3 8.4 14 2Z"
      fill="url(#geminiSparkleGrad)"
    />
  </svg>
`;

document.addEventListener("DOMContentLoaded", () => {
  // ========================================================================
  // DOM References
  // ========================================================================
  const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
  const themeToggleBtn = document.getElementById("themeToggleBtn");
  const langSelect = document.getElementById("langSelect");

  const chatSidebar = document.getElementById("chatSidebar");
  const sidebarBackdrop = document.getElementById("sidebarBackdrop");
  const toggleSidebarBtn = document.getElementById("toggleSidebarBtn");
  const mobileMenuBtn = document.getElementById("mobileMenuBtn");
  const brandHomeBtn = document.getElementById("brandHomeBtn");
  const newChatBtn = document.getElementById("newChatBtn");
  const chatHistoryList = document.getElementById("chatHistoryList");
  const sidebarEmptyHint = document.getElementById("sidebarEmptyHint");

  const modelSelect = document.getElementById("modelSelect");
  const refreshModelsBtn = document.getElementById("refreshModelsBtn");
  const ollamaStatusDot = document.getElementById("ollamaStatusDot");
  const composerModelName = document.getElementById("composerModelName");

  const configureApiBtn = document.getElementById("configureApiBtn");
  const apiConfigModal = document.getElementById("apiConfigModal");
  const closeApiModalBtn = document.getElementById("closeApiModalBtn");
  const apiUrlInput = document.getElementById("apiUrlInput");
  const modalModelSelect = document.getElementById("modalModelSelect");

  const chatContainer = document.getElementById("chatContainer");
  const emptyState = document.getElementById("emptyState");
  const messageFeed = document.getElementById("messageFeed");
  const suggestionCards = document.querySelectorAll(".suggestion-card");

  const promptForm = document.getElementById("promptForm");
  const promptInput = document.getElementById("promptInput");
  const submitBtn = document.getElementById("submitBtn");

  // ========================================================================
  // Color Scheme Toggle (Modern Web Guidance: 2-state system-aware override)
  // ========================================================================
  const darkMediaQuery = window.matchMedia("(prefers-color-scheme: dark)");

  function getStoredScheme() {
    try {
      const val = localStorage.getItem("color-scheme");
      return val === "light" || val === "dark" ? val : null;
    } catch {
      return null;
    }
  }

  function applyColorSchemeMeta(scheme) {
    if (colorSchemeMeta) {
      colorSchemeMeta.content = scheme || "light dark";
    }
  }

  function getSystemScheme() {
    return darkMediaQuery.matches ? "dark" : "light";
  }

  if (themeToggleBtn) {
    themeToggleBtn.addEventListener("click", () => {
      const stored = getStoredScheme();
      const rendered = stored || getSystemScheme();
      const target = rendered === "dark" ? "light" : "dark";
      const system = getSystemScheme();

      try {
        if (target === system) {
          localStorage.removeItem("color-scheme");
          localStorage.removeItem("llm-theme");
          applyColorSchemeMeta(null);
        } else {
          localStorage.setItem("color-scheme", target);
          applyColorSchemeMeta(target);
        }
      } catch {
        applyColorSchemeMeta(target);
      }
    });
  }

  window.addEventListener("storage", (e) => {
    if (e.key === "color-scheme") {
      applyColorSchemeMeta(getStoredScheme());
    }
  });

  // ========================================================================
  // Internationalization (Dropdown Language Switcher: EN default, DE, HU)
  // ========================================================================
  const SUPPORTED_LANGS = ["en", "de", "hu"];
  let currentLang = localStorage.getItem("llm-lang") || "en";
  if (!SUPPORTED_LANGS.includes(currentLang)) {
    currentLang = "en";
    try {
      localStorage.setItem("llm-lang", "en");
    } catch { }
  }
  let currentTranslations = {};

  function getActiveLanguage() {
    const val = langSelect?.value || currentLang || "en";
    return SUPPORTED_LANGS.includes(val) ? val : "en";
  }

  function t(key, fallback = "") {
    return currentTranslations[key] || fallback;
  }

  function applyTranslations(translations) {
    currentTranslations = translations || {};

    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.dataset.i18n;
      if (translations[key]) el.textContent = translations[key];
    });

    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      const key = el.dataset.i18nPlaceholder;
      if (translations[key]) el.setAttribute("placeholder", translations[key]);
    });

    document.querySelectorAll("[data-i18n-title]").forEach((el) => {
      const key = el.dataset.i18nTitle;
      if (translations[key]) {
        el.setAttribute("title", translations[key]);
        if (el.hasAttribute("aria-label")) {
          el.setAttribute("aria-label", translations[key]);
        }
      }
    });

    if (translations.app_title) {
      document.title = translations.app_title;
    }

    // Keep disconnected/empty Ollama select label localized
    if (ollamaModels.length === 0) {
      renderModelSelectOptions([], ollamaConnected);
    }
  }

  function setLanguage(lang) {
    if (!SUPPORTED_LANGS.includes(lang)) lang = "en";
    currentLang = lang;
    try {
      localStorage.setItem("llm-lang", lang);
    } catch { }
    document.documentElement.lang = lang;

    if (langSelect && langSelect.value !== lang) {
      langSelect.value = lang;
    }

    fetch(`/static/locales/${lang}.json`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then(applyTranslations)
      .catch((err) => console.error("Error loading translations:", err));
  }

  if (langSelect) {
    langSelect.value = currentLang;
    langSelect.addEventListener("change", (e) => {
      setLanguage(e.target.value);
    });
  }

  // ========================================================================
  // Chat & Ollama State
  // ========================================================================
  let conversationHistory = [];
  let isGenerating = false;
  let currentController = null;
  let activeHistoryIndex = -1;

  let apiUrl = localStorage.getItem("llm-api-url") || "/prompt";
  let ollamaModels = [];
  let ollamaDetails = {};
  let ollamaConnected = true;
  let modelName = localStorage.getItem("llm-model-name") || "";
  let chatHistory = [];
  try {
    chatHistory = JSON.parse(localStorage.getItem("llm-chat-history")) || [];
  } catch {
    chatHistory = [];
  }

  // ========================================================================
  // Ollama Model Discovery & Select Synchronization
  // ========================================================================
  function clearSelectOptions(selectEl) {
    if (!selectEl) return;
    selectEl.querySelectorAll("option").forEach((opt) => opt.remove());
  }

  function formatModelOptionLabel(name) {
    const info = ollamaDetails[name];
    if (info && info.parameter_size && !name.toLowerCase().includes(info.parameter_size.toLowerCase())) {
      return `${name} (${info.parameter_size})`;
    }
    return name;
  }

  function renderModelSelectOptions(models, connected) {
    const targets = [modelSelect, modalModelSelect].filter(Boolean);
    targets.forEach((selectEl) => {
      clearSelectOptions(selectEl);
      if (models.length === 0) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.disabled = true;
        opt.selected = true;
        opt.textContent = connected
          ? t("model_none", "No Ollama models found")
          : t("model_offline", "Ollama unreachable");
        selectEl.appendChild(opt);
      } else {
        models.forEach((m) => {
          const opt = document.createElement("option");
          opt.value = m;
          opt.textContent = formatModelOptionLabel(m);
          selectEl.appendChild(opt);
        });
      }
    });

    if (ollamaStatusDot) {
      ollamaStatusDot.classList.toggle("connected", connected && models.length > 0);
      ollamaStatusDot.classList.toggle("disconnected", !connected || models.length === 0);
    }
  }

  function syncModelSelection(selected) {
    modelName = selected || "";
    if (modelName) {
      try {
        localStorage.setItem("llm-model-name", modelName);
      } catch { }
    }

    [modelSelect, modalModelSelect].forEach((selectEl) => {
      if (!selectEl) return;
      if (modelName && ollamaModels.includes(modelName)) {
        selectEl.value = modelName;
      }
    });

    if (composerModelName) {
      if (modelName) {
        composerModelName.textContent = modelName;
      } else {
        composerModelName.textContent = ollamaConnected
          ? t("model_none", "No Ollama models found")
          : t("model_offline", "Ollama unreachable");
      }
    }
  }

  function loadOllamaModels(isManualRefresh = false) {
    if (isManualRefresh && refreshModelsBtn) {
      refreshModelsBtn.classList.add("spinning");
    }

    return fetch("/api/models", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        ollamaModels = Array.isArray(data.models) ? data.models : [];
        ollamaDetails = data.details || {};
        ollamaConnected = data.connected !== false;

        renderModelSelectOptions(ollamaModels, ollamaConnected);

        if (ollamaModels.length === 0) {
          syncModelSelection("");
          return;
        }

        const saved = localStorage.getItem("llm-model-name");
        if (saved && ollamaModels.includes(saved)) {
          syncModelSelection(saved);
        } else if (data.default && ollamaModels.includes(data.default)) {
          syncModelSelection(data.default);
        } else {
          syncModelSelection(ollamaModels[0]);
        }
      })
      .catch((err) => {
        console.error("Error fetching Ollama models:", err);
        ollamaModels = [];
        ollamaDetails = {};
        ollamaConnected = false;
        renderModelSelectOptions([], false);
        syncModelSelection("");
      })
      .finally(() => {
        if (refreshModelsBtn) {
          refreshModelsBtn.classList.remove("spinning");
        }
      });
  }

  if (modelSelect) {
    modelSelect.addEventListener("change", (e) => {
      if (e.target.value) syncModelSelection(e.target.value);
    });
  }

  if (refreshModelsBtn) {
    refreshModelsBtn.addEventListener("click", () => loadOllamaModels(true));
  }

  // ========================================================================
  // Sidebar Rail & Mobile Drawer
  // ========================================================================
  const isMobileView = () => window.matchMedia("(max-width: 768px)").matches;

  function setDesktopSidebarCollapsed(collapsed) {
    chatSidebar.classList.toggle("collapsed", collapsed);
    toggleSidebarBtn.setAttribute("aria-expanded", String(!collapsed));
    try {
      localStorage.setItem("llm-sidebar-collapsed", collapsed ? "1" : "0");
    } catch { }
  }

  function setMobileSidebarOpen(open) {
    chatSidebar.classList.toggle("mobile-open", open);
    sidebarBackdrop.classList.toggle("visible", open);
    toggleSidebarBtn.setAttribute("aria-expanded", String(open));
  }

  if (!isMobileView() && localStorage.getItem("llm-sidebar-collapsed") === "1") {
    chatSidebar.classList.add("collapsed");
    toggleSidebarBtn.setAttribute("aria-expanded", "false");
  }

  toggleSidebarBtn.addEventListener("click", () => {
    if (isMobileView()) {
      setMobileSidebarOpen(!chatSidebar.classList.contains("mobile-open"));
    } else {
      setDesktopSidebarCollapsed(!chatSidebar.classList.contains("collapsed"));
    }
  });

  if (mobileMenuBtn) {
    mobileMenuBtn.addEventListener("click", () => setMobileSidebarOpen(true));
  }

  sidebarBackdrop.addEventListener("click", () => setMobileSidebarOpen(false));

  // ========================================================================
  // Native Settings Dialog (with closedby="any" fallback)
  // ========================================================================
  if (!("closedBy" in HTMLDialogElement.prototype) && apiConfigModal) {
    const isOutside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    apiConfigModal.addEventListener("pointerdown", (e) => {
      pressedOutside = isOutside(e, apiConfigModal);
    });
    apiConfigModal.addEventListener("pointerup", (e) => {
      if (pressedOutside && isOutside(e, apiConfigModal)) {
        apiConfigModal.close("cancel");
      }
    });
  }

  configureApiBtn.addEventListener("click", () => {
    if (isMobileView()) setMobileSidebarOpen(false);
    apiUrlInput.value = apiUrl;
    if (modalModelSelect && modelName && ollamaModels.includes(modelName)) {
      modalModelSelect.value = modelName;
    }
    apiConfigModal.showModal();
  });

  closeApiModalBtn.addEventListener("click", () => {
    apiConfigModal.close("cancel");
  });

  apiConfigModal.addEventListener("close", () => {
    if (apiConfigModal.returnValue === "save") {
      apiUrl = apiUrlInput.value.trim() || "/prompt";
      try {
        localStorage.setItem("llm-api-url", apiUrl);
      } catch { }
      if (modalModelSelect && modalModelSelect.value) {
        syncModelSelection(modalModelSelect.value);
      }
    }
    apiConfigModal.returnValue = "";
  });

  // ========================================================================
  // Textarea Auto-sizing (CSS field-sizing + fallback) & IME-Safe Enter
  // ========================================================================
  const supportsFieldSizing = CSS.supports("field-sizing", "content");

  function updateComposerHeight() {
    if (!supportsFieldSizing) {
      promptInput.style.height = "auto";
      promptInput.style.height = Math.min(promptInput.scrollHeight, 200) + "px";
    }
  }

  function updateSendButtonActive() {
    if (!isGenerating) {
      submitBtn.classList.toggle("active", promptInput.value.trim().length > 0);
    }
  }

  promptInput.addEventListener("input", () => {
    updateComposerHeight();
    updateSendButtonActive();
  });

  promptInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      // IME-safe check (including Safari keyCode 229 fallback)
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if (!isGenerating) {
        promptForm.requestSubmit();
      }
    }
  });

  promptForm.addEventListener("submit", (e) => {
    e.preventDefault();
    submitForm();
  });

  // Suggestion Cards
  suggestionCards.forEach((card) => {
    card.addEventListener("click", () => {
      const promptTextEl = card.querySelector(".suggestion-text");
      const text = promptTextEl ? promptTextEl.textContent.trim() : "";
      if (!text) return;
      promptInput.value = text;
      updateComposerHeight();
      updateSendButtonActive();
      promptForm.requestSubmit();
    });
  });

  // ========================================================================
  // Chat History Management
  // ========================================================================
  function saveHistory() {
    try {
      localStorage.setItem("llm-chat-history", JSON.stringify(chatHistory));
    } catch { }
    renderHistoryList();
  }

  function renderHistoryList() {
    chatHistoryList.innerHTML = "";
    if (sidebarEmptyHint) {
      sidebarEmptyHint.hidden = chatHistory.length > 0;
    }

    chatHistory.forEach((chat, idx) => {
      const item = document.createElement("div");
      item.className = "history-item";
      item.setAttribute("role", "listitem");
      if (idx === activeHistoryIndex) item.classList.add("active");

      const icon = document.createElement("i");
      icon.className = "bi bi-chat-left-text history-item-icon";
      icon.setAttribute("aria-hidden", "true");

      const title = document.createElement("span");
      title.className = "history-item-title";
      title.textContent = chat.title;
      title.title = chat.title;

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "history-delete-btn";
      delBtn.title = t("btn_delete_chat", "Delete chat");
      delBtn.setAttribute("aria-label", t("btn_delete_chat", "Delete chat"));
      delBtn.innerHTML = '<i class="bi bi-trash3" aria-hidden="true"></i>';

      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        chatHistory.splice(idx, 1);
        if (idx === activeHistoryIndex) {
          saveHistory();
          startNewChat();
        } else {
          if (idx < activeHistoryIndex) activeHistoryIndex--;
          saveHistory();
        }
      });

      item.addEventListener("click", () => {
        loadConversation(idx);
        if (isMobileView()) setMobileSidebarOpen(false);
      });

      item.append(icon, title, delBtn);
      chatHistoryList.appendChild(item);
    });
  }

  function startNewChat() {
    if (isGenerating && currentController) currentController.abort();
    activeHistoryIndex = -1;
    conversationHistory = [];
    messageFeed.innerHTML = "";
    emptyState.style.display = "flex";
    promptInput.value = "";
    updateComposerHeight();
    resetButtonState();
    renderHistoryList();
    if (isMobileView()) setMobileSidebarOpen(false);
    promptInput.focus();
  }

  newChatBtn.addEventListener("click", startNewChat);
  if (brandHomeBtn) brandHomeBtn.addEventListener("click", startNewChat);

  function loadConversation(idx) {
    if (isGenerating && currentController) currentController.abort();
    activeHistoryIndex = idx;
    const chat = chatHistory[idx];
    conversationHistory = [...chat.messages];
    renderConversation();
    renderHistoryList();
  }

  function renderConversation() {
    messageFeed.innerHTML = "";
    if (conversationHistory.length === 0) {
      emptyState.style.display = "flex";
      return;
    }
    emptyState.style.display = "none";
    conversationHistory.forEach((msg) => {
      if (msg.role === "user") {
        addUserMessage(msg.content);
      } else {
        addAssistantMessage(msg.content, msg.model || modelName);
      }
    });
    scrollToBottom();
  }

  function saveCurrentConversationToHistory(prompt) {
    const cleanTitle = prompt.replace(/\s+/g, " ").trim();
    const title = cleanTitle.length > 36 ? cleanTitle.slice(0, 36) + "…" : cleanTitle;
    if (activeHistoryIndex === -1) {
      chatHistory.unshift({
        title,
        messages: [...conversationHistory],
      });
      activeHistoryIndex = 0;
    } else {
      chatHistory[activeHistoryIndex].messages = [...conversationHistory];
    }
    saveHistory();
  }

  // ========================================================================
  // Markdown Rendering, Code Block Copy Buttons & Message Helpers
  // ========================================================================
  function copyTextToClipboard(text, btn) {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(text).then(() => {
      const original = btn.innerHTML;
      btn.innerHTML = `<i class="bi bi-check2" aria-hidden="true"></i> <span>${escapeHtml(t("btn_copied", "Copied"))}</span>`;
      setTimeout(() => {
        btn.innerHTML = original;
      }, 1600);
    });
  }

  function enhanceCodeBlocks(container) {
    container.querySelectorAll("pre").forEach((pre) => {
      if (pre.parentElement && pre.parentElement.classList.contains("code-block-wrapper")) {
        return;
      }
      const code = pre.querySelector("code");
      if (code && typeof hljs !== "undefined" && !code.dataset.highlighted) {
        hljs.highlightElement(code);
      }

      const langClass = code
        ? Array.from(code.classList).find((c) => c.startsWith("language-"))
        : null;
      const langLabel = langClass ? langClass.replace("language-", "") : "code";

      const wrapper = document.createElement("div");
      wrapper.className = "code-block-wrapper";

      const header = document.createElement("div");
      header.className = "code-block-header";
      header.innerHTML = `<span>${escapeHtml(langLabel)}</span>`;

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "code-copy-btn";
      copyBtn.innerHTML = `<i class="bi bi-clipboard" aria-hidden="true"></i> <span>${escapeHtml(t("btn_copy", "Copy"))}</span>`;
      copyBtn.addEventListener("click", () => {
        copyTextToClipboard(code ? code.textContent : pre.textContent, copyBtn);
      });

      header.appendChild(copyBtn);
      pre.parentNode.insertBefore(wrapper, pre);
      wrapper.append(header, pre);
    });
  }

  function renderMarkdownInto(el, markdownText) {
    if (typeof marked !== "undefined") {
      el.innerHTML = marked.parse(markdownText);
    } else {
      el.textContent = markdownText;
    }
    enhanceCodeBlocks(el);
  }

  function appendCopyAction(bodyEl, rawText) {
    if (!rawText) return;
    let actionsEl = bodyEl.querySelector(".assistant-actions");
    if (!actionsEl) {
      actionsEl = document.createElement("div");
      actionsEl.className = "assistant-actions";
      bodyEl.appendChild(actionsEl);
    }
    actionsEl.innerHTML = "";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "msg-action-btn";
    copyBtn.innerHTML = `<i class="bi bi-clipboard" aria-hidden="true"></i> <span>${escapeHtml(t("btn_copy", "Copy"))}</span>`;
    copyBtn.addEventListener("click", () => copyTextToClipboard(rawText, copyBtn));
    actionsEl.appendChild(copyBtn);
  }

  function addUserMessage(message) {
    const row = document.createElement("div");
    row.className = "message-row user";
    const bubble = document.createElement("div");
    bubble.className = "user-bubble";
    bubble.textContent = message;
    row.appendChild(bubble);
    messageFeed.appendChild(row);
  }

  function addAssistantMessage(markdownText, usedModel) {
    const row = document.createElement("div");
    row.className = "message-row assistant";
    row.innerHTML = `
      <div class="assistant-avatar">${SPARKLE_SVG}</div>
      <div class="assistant-body">
        <div class="assistant-meta">
          <span>${escapeHtml(t("app_title", "Local LLM"))}</span>
          ${usedModel ? `<span class="assistant-model-tag">${escapeHtml(usedModel)}</span>` : ""}
        </div>
        <div class="assistant-prose"></div>
      </div>
    `;
    const proseEl = row.querySelector(".assistant-prose");
    const bodyEl = row.querySelector(".assistant-body");
    renderMarkdownInto(proseEl, markdownText);
    appendCopyAction(bodyEl, markdownText);
    messageFeed.appendChild(row);
  }

  function createStreamingAssistantRow(usedModel) {
    const id = "msg_" + Date.now();
    const row = document.createElement("div");
    row.className = "message-row assistant";
    row.id = id;
    row.innerHTML = `
      <div class="assistant-avatar thinking" id="${id}_avatar">${SPARKLE_SVG}</div>
      <div class="assistant-body" id="${id}_body">
        <div class="assistant-meta">
          <span>${escapeHtml(t("app_title", "Local LLM"))}</span>
          ${usedModel ? `<span class="assistant-model-tag">${escapeHtml(usedModel)}</span>` : ""}
        </div>
        <ul class="states-list" id="${id}_states"></ul>
        <div class="gemini-loader" id="${id}_loader" aria-label="Generating response">
          <div class="shimmer-bar"></div>
          <div class="shimmer-bar"></div>
          <div class="shimmer-bar"></div>
        </div>
        <div class="assistant-prose" id="${id}_prose" hidden></div>
      </div>
    `;
    messageFeed.appendChild(row);
    return id;
  }

  function scrollToBottom() {
    chatContainer.scrollTo({ top: chatContainer.scrollHeight, behavior: "smooth" });
  }

  // ========================================================================
  // Submit & Stop Controls
  // ========================================================================
  function setButtonToStopState() {
    submitBtn.innerHTML = '<i class="bi bi-stop-fill" aria-hidden="true"></i>';
    submitBtn.className = "send-circle-btn stop-btn active";
    submitBtn.title = t("btn_stop", "Stop generating");
    submitBtn.setAttribute("aria-label", t("btn_stop", "Stop generating"));
  }

  function resetButtonState() {
    submitBtn.innerHTML = '<i class="bi bi-send-fill" aria-hidden="true"></i>';
    submitBtn.className = "send-circle-btn";
    submitBtn.title = t("btn_send", "Send");
    submitBtn.setAttribute("aria-label", t("btn_send", "Send"));
    updateSendButtonActive();
  }

  function submitForm() {
    if (isGenerating) {
      if (currentController) currentController.abort();
      return;
    }

    const prompt = promptInput.value.trim();
    if (!prompt) return;

    promptInput.value = "";
    updateComposerHeight();
    submitBtn.classList.remove("active");
    emptyState.style.display = "none";

    addUserMessage(prompt);
    conversationHistory.push({ role: "user", content: prompt });

    const activeModel = modelName;
    const msgId = createStreamingAssistantRow(activeModel);
    const avatarEl = document.getElementById(`${msgId}_avatar`);
    const bodyEl = document.getElementById(`${msgId}_body`);
    const statesEl = document.getElementById(`${msgId}_states`);
    const loaderEl = document.getElementById(`${msgId}_loader`);
    const proseEl = document.getElementById(`${msgId}_prose`);

    scrollToBottom();

    isGenerating = true;
    currentController = new AbortController();
    promptForm.setAttribute("novalidate", "novalidate");
    setButtonToStopState();

    let assistantText = "";
    let responseStarted = false;

    fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: conversationHistory,
        model: activeModel,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
      signal: currentController.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          let errDetail = `Server error (${response.status})`;
          try {
            const errJson = await response.json();
            if (errJson.error) errDetail = errJson.error;
          } catch { }
          throw new Error(errDetail);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";

        async function readChunk() {
          const { done, value } = await reader.read();
          if (done) {
            if (avatarEl) avatarEl.classList.remove("thinking");
            if (loaderEl) loaderEl.hidden = true;
            if (assistantText) {
              conversationHistory.push({
                role: "assistant",
                content: assistantText,
                model: activeModel,
              });
              saveCurrentConversationToHistory(prompt);
              appendCopyAction(bodyEl, assistantText);
            }
            return;
          }

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop();

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const data = JSON.parse(trimmed);
              if (data.error) {
                if (!responseStarted) {
                  if (loaderEl) loaderEl.hidden = true;
                  if (proseEl) proseEl.hidden = false;
                  responseStarted = true;
                }
                const errText =
                  typeof data.error === "string" ? data.error : JSON.stringify(data.error);
                proseEl.insertAdjacentHTML(
                  "beforeend",
                  `<div class="error-msg">${escapeHtml(errText)}</div>`
                );
              } else if (data.state && statesEl) {
                const li = document.createElement("li");
                li.className = "state-pill";
                li.innerHTML = `<i class="bi bi-stars" aria-hidden="true"></i><span>${escapeHtml(data.state)}</span>`;
                statesEl.appendChild(li);
              } else {
                const content = data.message?.content || data.response;
                if (content) {
                  assistantText += typeof content === "string" ? content : JSON.stringify(content);
                  if (!responseStarted) {
                    responseStarted = true;
                    if (loaderEl) loaderEl.hidden = true;
                    if (proseEl) proseEl.hidden = false;
                  }
                  if (proseEl) {
                    renderMarkdownInto(proseEl, assistantText);
                  }
                }
              }
            } catch (err) {
              console.error("Error parsing stream line:", err);
            }
          }

          scrollToBottom();
          return readChunk();
        }

        return readChunk();
      })
      .catch((error) => {
        if (avatarEl) avatarEl.classList.remove("thinking");
        if (loaderEl) loaderEl.hidden = true;

        if (error.name === "AbortError") {
          if (assistantText) {
            conversationHistory.push({
              role: "assistant",
              content: assistantText,
              model: activeModel,
            });
            saveCurrentConversationToHistory(prompt);
            appendCopyAction(bodyEl, assistantText);
            bodyEl.insertAdjacentHTML(
              "beforeend",
              `<div class="generation-stopped-badge"><i class="bi bi-stop-circle" aria-hidden="true"></i><span>${escapeHtml(t("stopped_label", "Response stopped"))}</span></div>`
            );
          } else {
            document.getElementById(msgId)?.remove();
          }
        } else if (proseEl) {
          proseEl.hidden = false;
          proseEl.insertAdjacentHTML(
            "beforeend",
            `<div class="error-msg">${escapeHtml(error.message || "Unknown error")}</div>`
          );
        }
        scrollToBottom();
      })
      .finally(() => {
        isGenerating = false;
        currentController = null;
        promptForm.removeAttribute("novalidate");
        resetButtonState();
      });
  }

  // ========================================================================
  // Radio & Continuous Music Player + Half-Hourly Budapest News Broadcast
  // ========================================================================
  const radioPanel = document.getElementById("radioPanel");
  const toggleRadioSidebarBtn = document.getElementById("toggleRadioSidebarBtn");
  const toggleRadioTopBtn = document.getElementById("toggleRadioTopBtn");
  const closeRadioPanelBtn = document.getElementById("closeRadioPanelBtn");
  const radioSidebarDot = document.getElementById("radioSidebarDot");
  const radioTopDot = document.getElementById("radioTopDot");

  const radioMiniBar = document.getElementById("radioMiniBar");
  const radioMiniOpenBtn = document.getElementById("radioMiniOpenBtn");
  const radioMiniEq = document.getElementById("radioMiniEq");
  const radioMiniTitle = document.getElementById("radioMiniTitle");
  const radioMiniSub = document.getElementById("radioMiniSub");
  const miniPrevBtn = document.getElementById("miniPrevBtn");
  const miniPlayPauseBtn = document.getElementById("miniPlayPauseBtn");
  const miniNextBtn = document.getElementById("miniNextBtn");

  const radioAlbumBadge = document.getElementById("radioAlbumBadge");
  const radioTrackTitle = document.getElementById("radioTrackTitle");
  const radioTrackSub = document.getElementById("radioTrackSub");
  const radioCurrentTime = document.getElementById("radioCurrentTime");
  const radioDuration = document.getElementById("radioDuration");
  const radioSeekSlider = document.getElementById("radioSeekSlider");
  const radioShuffleBtn = document.getElementById("radioShuffleBtn");
  const radioPrevBtn = document.getElementById("radioPrevBtn");
  const radioPlayPauseBtn = document.getElementById("radioPlayPauseBtn");
  const radioNextBtn = document.getElementById("radioNextBtn");
  const radioVolumeSlider = document.getElementById("radioVolumeSlider");

  const radioNewsStatusPill = document.getElementById("radioNewsStatusPill");
  const radioAutoNewsToggle = document.getElementById("radioAutoNewsToggle");
  const radioLocationInput = document.getElementById("radioLocationInput");
  const radioIntervalInput = document.getElementById("radioIntervalInput");
  const playNewsNowBtn = document.getElementById("playNewsNowBtn");
  const resumeMusicBtn = document.getElementById("resumeMusicBtn");
  const radioBulletinBox = document.getElementById("radioBulletinBox");
  const radioBulletinMeta = document.getElementById("radioBulletinMeta");
  const radioBulletinScript = document.getElementById("radioBulletinScript");
  const radioBulletinSourcesWrap = document.getElementById("radioBulletinSourcesWrap");
  const radioBulletinSources = document.getElementById("radioBulletinSources");

  const radioTrackCount = document.getElementById("radioTrackCount");
  const radioMusicDirPath = document.getElementById("radioMusicDirPath");
  const radioPlaylist = document.getElementById("radioPlaylist");
  const radioEmptyFolder = document.getElementById("radioEmptyFolder");
  const refreshMusicBtn = document.getElementById("refreshMusicBtn");
  const localFolderInput = document.getElementById("localFolderInput");

  const musicAudio = document.getElementById("musicAudio");
  const newsAudio = document.getElementById("newsAudio");

  let tracks = [];
  let currentTrackIndex = -1;
  let localObjectUrls = [];
  let isShuffle = localStorage.getItem("radio-shuffle") === "1";
  let isSeeking = false;
  let isFetchingNews = false;
  let isSpeakingNews = false;
  let shouldResumeMusicAfterNews = false;
  let nextNewsAt = null;
  let newsTickTimer = null;
  let currentNewsAudioUrl = null;
  let speechFallbackTimer = null;

  function syncSliderVisual(slider, valueText) {
    if (!slider) return;
    slider.style.setProperty("--attr-min", slider.min || 0);
    slider.style.setProperty("--attr-max", slider.max || 100);
    slider.style.setProperty("--control-value", slider.value || 0);
    if (valueText != null) {
      slider.setAttribute("aria-valuetext", valueText);
    }
  }

  function formatSeconds(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function setRadioPanelOpen(open) {
    if (!radioPanel) return;
    radioPanel.hidden = !open;
    [toggleRadioSidebarBtn, toggleRadioTopBtn].forEach((btn) => {
      if (!btn) return;
      btn.classList.toggle("active", open);
      btn.setAttribute("aria-expanded", String(open));
    });
    if (open && isMobileView()) {
      setMobileSidebarOpen(false);
    }
  }

  function playNewsChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const notes = [523.25, 659.25, 783.99];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + i * 0.14);
        gain.gain.setValueAtTime(0.001, now + i * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.12, now + i * 0.14 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.14 + 0.28);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.14);
        osc.stop(now + i * 0.14 + 0.3);
      });
      setTimeout(() => ctx.close().catch(() => { }), 900);
    } catch { }
  }

  function getNewsIntervalMs() {
    const raw = Number.parseInt(radioIntervalInput?.value || "30", 10);
    const mins = Number.isFinite(raw) && raw >= 1 ? Math.min(raw, 180) : 30;
    return mins * 60 * 1000;
  }

  function getNewsLocation() {
    return (radioLocationInput?.value || "Budapest").trim() || "Budapest";
  }

  function scheduleNextNews() {
    if (radioAutoNewsToggle && radioAutoNewsToggle.checked) {
      nextNewsAt = Date.now() + getNewsIntervalMs();
    } else {
      nextNewsAt = null;
    }
    updateRadioStatusUI();
  }

  function updateRadioStatusUI() {
    const musicPlaying = Boolean(musicAudio && !musicAudio.paused && !musicAudio.ended);
    const active = musicPlaying || isFetchingNews || isSpeakingNews;

    // Live indicator dots
    [radioSidebarDot, radioTopDot].forEach((dot) => {
      if (!dot) return;
      dot.hidden = !active;
      dot.classList.toggle("on-air", isSpeakingNews || isFetchingNews);
    });

    // Mini player visibility & content
    if (radioMiniBar) {
      radioMiniBar.hidden = !active && currentTrackIndex === -1;
    }
    if (radioMiniEq) {
      radioMiniEq.classList.toggle("playing", musicPlaying || isSpeakingNews);
      radioMiniEq.classList.toggle("on-air", isSpeakingNews || isFetchingNews);
    }
    if (radioAlbumBadge) {
      radioAlbumBadge.classList.toggle("spinning", musicPlaying);
    }

    // Play/Pause button icons
    const iconHtml = musicPlaying
      ? '<i class="bi bi-pause-fill" aria-hidden="true"></i>'
      : '<i class="bi bi-play-fill" aria-hidden="true"></i>';
    const playLabel = musicPlaying ? t("radio_pause", "Pause") : t("radio_play", "Play");
    [radioPlayPauseBtn, miniPlayPauseBtn].forEach((btn) => {
      if (!btn) return;
      btn.innerHTML = iconHtml;
      btn.title = playLabel;
      btn.setAttribute("aria-label", playLabel);
    });

    // Status pill & mini-bar subtitle
    let statusText = t("radio_status_idle", "Standby");
    let statusClass = "";

    if (isSpeakingNews) {
      statusText = t("radio_status_on_air", "ON AIR — News Bulletin");
      statusClass = "on-air";
    } else if (isFetchingNews) {
      statusText = t("radio_status_fetching", "Searching latest news...");
      statusClass = "on-air";
    } else if (radioAutoNewsToggle?.checked && nextNewsAt) {
      const remainingSec = Math.max(0, Math.ceil((nextNewsAt - Date.now()) / 1000));
      const m = Math.floor(remainingSec / 60);
      const s = remainingSec % 60;
      statusText = `${t("radio_next_in", "Next news in")} ${m}:${String(s).padStart(2, "0")}`;
      statusClass = "counting";
    }

    if (radioNewsStatusPill) {
      radioNewsStatusPill.textContent = statusText;
      radioNewsStatusPill.className = `news-status-pill ${statusClass}`.trim();
    }

    if (radioMiniTitle) {
      if (isSpeakingNews || isFetchingNews) {
        radioMiniTitle.textContent = `${getNewsLocation()} — ${t("radio_news_title", "Half-Hourly News")}`;
      } else if (currentTrackIndex >= 0 && tracks[currentTrackIndex]) {
        radioMiniTitle.textContent = tracks[currentTrackIndex].name;
      } else {
        radioMiniTitle.textContent = t("radio_no_track", "No track selected");
      }
    }

    if (radioMiniSub) {
      radioMiniSub.textContent = statusText;
    }

    if (resumeMusicBtn) {
      resumeMusicBtn.hidden = !isSpeakingNews;
    }
    if (playNewsNowBtn) {
      playNewsNowBtn.disabled = isFetchingNews;
    }
  }

  function renderPlaylist() {
    if (!radioPlaylist) return;
    radioPlaylist.innerHTML = "";
    if (radioTrackCount) radioTrackCount.textContent = String(tracks.length);
    if (radioEmptyFolder) radioEmptyFolder.hidden = tracks.length > 0;

    tracks.forEach((track, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "playlist-item";
      btn.setAttribute("role", "listitem");
      if (idx === currentTrackIndex) btn.classList.add("active");

      const iconClass =
        idx === currentTrackIndex && musicAudio && !musicAudio.paused
          ? "bi-volume-up-fill"
          : "bi-music-note";

      btn.innerHTML = `
        <i class="bi ${iconClass}" aria-hidden="true"></i>
        <span class="playlist-item-name">${escapeHtml(track.name)}</span>
      `;
      btn.title = track.folder ? `${track.folder}/${track.filename}` : track.filename;
      btn.addEventListener("click", () => playTrackAt(idx, true));
      radioPlaylist.appendChild(btn);
    });
  }

  function playTrackAt(index, autoplay = true) {
    if (!tracks.length || !musicAudio) return;
    const safeIdx = ((index % tracks.length) + tracks.length) % tracks.length;
    currentTrackIndex = safeIdx;
    const track = tracks[safeIdx];

    musicAudio.src = track.url;
    if (radioTrackTitle) radioTrackTitle.textContent = track.name;
    if (radioTrackSub) {
      radioTrackSub.textContent = track.folder || track.filename;
    }
    if (radioSeekSlider) {
      radioSeekSlider.value = "0";
      syncSliderVisual(radioSeekSlider, "0:00");
    }
    if (radioCurrentTime) radioCurrentTime.textContent = "0:00";
    if (radioDuration) radioDuration.textContent = "0:00";

    if (autoplay) {
      if (isSpeakingNews) {
        stopNewsBroadcast(false);
      }
      musicAudio.play().catch((err) => console.warn("Audio playback blocked:", err));
      if (radioAutoNewsToggle?.checked && !nextNewsAt) {
        scheduleNextNews();
      }
    }

    renderPlaylist();
    updateRadioStatusUI();
  }

  function playNextTrack() {
    if (!tracks.length) return;
    if (isShuffle && tracks.length > 1) {
      let nextIdx = currentTrackIndex;
      while (nextIdx === currentTrackIndex) {
        nextIdx = Math.floor(Math.random() * tracks.length);
      }
      playTrackAt(nextIdx, true);
    } else {
      playTrackAt(currentTrackIndex + 1, true);
    }
  }

  function playPrevTrack() {
    if (!tracks.length) return;
    if (musicAudio && musicAudio.currentTime > 3) {
      musicAudio.currentTime = 0;
      return;
    }
    playTrackAt(currentTrackIndex - 1, true);
  }

  function toggleMusicPlayPause() {
    if (!musicAudio) return;
    if (isSpeakingNews) {
      stopNewsBroadcast(true);
      return;
    }
    if (!tracks.length) {
      setRadioPanelOpen(true);
      return;
    }
    if (currentTrackIndex === -1) {
      playTrackAt(0, true);
      return;
    }
    if (musicAudio.paused) {
      musicAudio.play().catch((err) => console.warn("Audio playback blocked:", err));
      if (radioAutoNewsToggle?.checked && !nextNewsAt) {
        scheduleNextNews();
      }
    } else {
      musicAudio.pause();
    }
    renderPlaylist();
    updateRadioStatusUI();
  }

  function loadMusicFolder(isManual = false) {
    if (isManual && refreshMusicBtn) {
      refreshMusicBtn.classList.add("spinning");
    }
    return fetch("/api/music/list", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        revokeLocalObjectUrls();
        tracks = Array.isArray(data.tracks) ? data.tracks : [];
        if (radioMusicDirPath && data.music_dir) {
          radioMusicDirPath.textContent = data.music_dir;
          radioMusicDirPath.title = data.music_dir;
        }
        if (currentTrackIndex >= tracks.length) {
          currentTrackIndex = tracks.length ? 0 : -1;
        }
        renderPlaylist();
        updateRadioStatusUI();
      })
      .catch((err) => {
        console.error("Error loading music folder:", err);
      })
      .finally(() => {
        if (refreshMusicBtn) refreshMusicBtn.classList.remove("spinning");
      });
  }

  function revokeLocalObjectUrls() {
    localObjectUrls.forEach((u) => URL.revokeObjectURL(u));
    localObjectUrls = [];
  }

  function handleLocalFolderSelection(fileList) {
    const audioFiles = Array.from(fileList || []).filter((f) => {
      if (f.type && f.type.startsWith("audio/")) return true;
      return /\.(mp3|wav|ogg|flac|m4a|aac|opus|webm)$/i.test(f.name);
    });
    if (!audioFiles.length) return;

    audioFiles.sort((a, b) =>
      (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name)
    );

    revokeLocalObjectUrls();
    tracks = audioFiles.map((file) => {
      const objUrl = URL.createObjectURL(file);
      localObjectUrls.push(objUrl);
      const rel = file.webkitRelativePath || file.name;
      const parts = rel.split("/");
      const folder = parts.length > 1 ? parts.slice(0, -1).join("/") : "";
      const stem = file.name.replace(/\.[^.]+$/, "");
      return {
        id: rel,
        name: stem,
        filename: file.name,
        folder,
        url: objUrl,
        size: file.size,
      };
    });

    if (radioMusicDirPath) {
      const rootFolder = tracks[0].folder ? tracks[0].folder.split("/")[0] : "Local folder";
      radioMusicDirPath.textContent = `${rootFolder} (${tracks.length})`;
    }
    currentTrackIndex = -1;
    playTrackAt(0, true);
  }

  // ---- News Speech Engine (Server Neural TTS -> Web Speech API fallback) ----
  function stopNewsBroadcast(resumeMusic = true) {
    if (speechFallbackTimer) {
      clearTimeout(speechFallbackTimer);
      speechFallbackTimer = null;
    }
    if (newsAudio) {
      newsAudio.pause();
      newsAudio.removeAttribute("src");
      newsAudio.load();
    }
    if (currentNewsAudioUrl) {
      URL.revokeObjectURL(currentNewsAudioUrl);
      currentNewsAudioUrl = null;
    }
    if ("speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch { }
    }

    isSpeakingNews = false;
    isFetchingNews = false;

    const resume = resumeMusic && shouldResumeMusicAfterNews;
    shouldResumeMusicAfterNews = false;

    if (radioAutoNewsToggle?.checked) {
      scheduleNextNews();
    }

    if (resume && musicAudio && tracks.length > 0 && currentTrackIndex >= 0) {
      musicAudio.play().catch((err) => console.warn("Could not resume music:", err));
    }

    renderPlaylist();
    updateRadioStatusUI();
  }

  function speakWithBrowserTTS(text, lang) {
    return new Promise((resolve) => {
      if (!("speechSynthesis" in window)) {
        speechFallbackTimer = setTimeout(resolve, 8000);
        return;
      }

      try {
        window.speechSynthesis.cancel();
        const voices = window.speechSynthesis.getVoices() || [];
        const langPrefix = lang === "hu" ? "hu" : lang === "de" ? "de" : "en";
        const bcp47 = lang === "hu" ? "hu-HU" : lang === "de" ? "de-DE" : "en-US";
        const matchedVoice =
          voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(langPrefix)) ||
          voices.find((v) => v.default) ||
          null;

        // Chunk into sentences so Chromium does not stall on long utterances
        const sentences = text
          .split(/(?<=[.!?])\s+/)
          .map((s) => s.trim())
          .filter(Boolean);

        if (!sentences.length) {
          resolve();
          return;
        }

        let idx = 0;
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          resolve();
        };

        const speakNext = () => {
          if (!isSpeakingNews || idx >= sentences.length) {
            done();
            return;
          }
          const utter = new SpeechSynthesisUtterance(sentences[idx++]);
          utter.lang = bcp47;
          if (matchedVoice) utter.voice = matchedVoice;
          utter.volume = musicAudio ? musicAudio.volume : 0.8;
          utter.onend = speakNext;
          utter.onerror = done;
          window.speechSynthesis.speak(utter);
        };

        // Safety timer in case Linux browser has no speech-dispatcher voices and never fires onend
        speechFallbackTimer = setTimeout(() => {
          if (!window.speechSynthesis.speaking) done();
        }, 4000);

        speakNext();
      } catch {
        speechFallbackTimer = setTimeout(resolve, 6000);
      }
    });
  }

  async function speakNewsScript(text, lang) {
    // 1. Try server-side neural TTS (/api/radio/tts) first
    try {
      const ttsRes = await fetch("/api/radio/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, language: lang }),
      });
      if (ttsRes.ok) {
        const blob = await ttsRes.blob();
        if (blob.size > 0 && newsAudio && isSpeakingNews) {
          if (currentNewsAudioUrl) URL.revokeObjectURL(currentNewsAudioUrl);
          currentNewsAudioUrl = URL.createObjectURL(blob);
          newsAudio.src = currentNewsAudioUrl;
          newsAudio.volume = musicAudio ? musicAudio.volume : 0.8;
          await new Promise((resolve) => {
            const onDone = () => {
              newsAudio.removeEventListener("ended", onDone);
              newsAudio.removeEventListener("error", onDone);
              resolve();
            };
            newsAudio.addEventListener("ended", onDone);
            newsAudio.addEventListener("error", onDone);
            newsAudio.play().catch(onDone);
          });
          return;
        }
      }
    } catch (err) {
      console.warn("Server TTS unavailable, falling back to browser SpeechSynthesis:", err);
    }

    // 2. Fallback to browser Web Speech API
    if (isSpeakingNews) {
      await speakWithBrowserTTS(text, lang);
    }
  }

  function renderNewsBulletin(data) {
    if (!radioBulletinBox) return;
    radioBulletinBox.hidden = false;
    const timeLabel = data.generated_at ? data.generated_at.slice(11, 16) : "";
    if (radioBulletinMeta) {
      radioBulletinMeta.textContent = `${data.location || getNewsLocation()}${timeLabel ? " · " + timeLabel : ""}`;
    }
    if (radioBulletinScript) {
      radioBulletinScript.textContent = data.script || "";
    }
    if (radioBulletinSources && radioBulletinSourcesWrap) {
      radioBulletinSources.innerHTML = "";
      const srcs = Array.isArray(data.sources) ? data.sources : [];
      radioBulletinSourcesWrap.hidden = srcs.length === 0;
      srcs.forEach((s) => {
        const li = document.createElement("li");
        if (s.url) {
          const a = document.createElement("a");
          a.href = s.url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = s.title || s.source || s.url;
          li.appendChild(a);
        } else {
          li.textContent = s.title || s.source || "";
        }
        radioBulletinSources.appendChild(li);
      });
    }
  }

  async function triggerBudapestNewsBulletin() {
    if (isFetchingNews || isSpeakingNews) return;

    const activeLang = getActiveLanguage();
    shouldResumeMusicAfterNews = Boolean(musicAudio && !musicAudio.paused && !musicAudio.ended);
    isFetchingNews = true;
    updateRadioStatusUI();

    try {
      const res = await fetch("/api/radio/news", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          location: getNewsLocation(),
          model: modelName,
          language: activeLang,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      // Stop/pause the music before telling the news
      if (musicAudio && !musicAudio.paused) {
        musicAudio.pause();
      }

      isFetchingNews = false;
      isSpeakingNews = true;
      renderNewsBulletin(data);
      renderPlaylist();
      updateRadioStatusUI();

      playNewsChime();
      await new Promise((r) => setTimeout(r, 450));

      if (isSpeakingNews && data.script) {
        await speakNewsScript(data.script, data.language || activeLang);
      }
    } catch (err) {
      console.error("Failed to run Budapest news bulletin:", err);
    } finally {
      if (isSpeakingNews || isFetchingNews) {
        stopNewsBroadcast(true);
      }
    }
  }

  function initRadioPlayer() {
    if (!musicAudio) return;

    // Restore persisted radio settings
    const savedVolume = localStorage.getItem("radio-volume");
    const initialVol = savedVolume != null ? Number(savedVolume) : 80;
    if (radioVolumeSlider) {
      radioVolumeSlider.value = String(Math.max(0, Math.min(100, initialVol)));
      syncSliderVisual(radioVolumeSlider, `${radioVolumeSlider.value}%`);
    }
    musicAudio.volume = Math.max(0, Math.min(1, initialVol / 100));

    const savedLoc = localStorage.getItem("radio-location");
    if (radioLocationInput && savedLoc) radioLocationInput.value = savedLoc;

    const savedInterval = localStorage.getItem("radio-interval");
    if (radioIntervalInput && savedInterval) radioIntervalInput.value = savedInterval;

    const savedAuto = localStorage.getItem("radio-auto-news");
    if (radioAutoNewsToggle && savedAuto != null) {
      radioAutoNewsToggle.checked = savedAuto === "1";
    }

    if (radioShuffleBtn) {
      radioShuffleBtn.setAttribute("aria-pressed", String(isShuffle));
    }

    // Panel open/close toggles
    toggleRadioSidebarBtn?.addEventListener("click", () => setRadioPanelOpen(radioPanel.hidden));
    toggleRadioTopBtn?.addEventListener("click", () => setRadioPanelOpen(radioPanel.hidden));
    closeRadioPanelBtn?.addEventListener("click", () => setRadioPanelOpen(false));
    radioMiniOpenBtn?.addEventListener("click", () => setRadioPanelOpen(true));

    // Transport buttons
    radioPlayPauseBtn?.addEventListener("click", toggleMusicPlayPause);
    miniPlayPauseBtn?.addEventListener("click", toggleMusicPlayPause);
    radioNextBtn?.addEventListener("click", playNextTrack);
    miniNextBtn?.addEventListener("click", playNextTrack);
    radioPrevBtn?.addEventListener("click", playPrevTrack);
    miniPrevBtn?.addEventListener("click", playPrevTrack);

    radioShuffleBtn?.addEventListener("click", () => {
      isShuffle = !isShuffle;
      radioShuffleBtn.setAttribute("aria-pressed", String(isShuffle));
      try {
        localStorage.setItem("radio-shuffle", isShuffle ? "1" : "0");
      } catch { }
    });

    // Seek slider
    if (radioSeekSlider) {
      syncSliderVisual(radioSeekSlider, "0:00");
      radioSeekSlider.addEventListener("input", () => {
        isSeeking = true;
        const pct = Number(radioSeekSlider.value) / 100;
        const targetTime = Number.isFinite(musicAudio.duration) ? pct * musicAudio.duration : 0;
        if (radioCurrentTime) radioCurrentTime.textContent = formatSeconds(targetTime);
        syncSliderVisual(radioSeekSlider, formatSeconds(targetTime));
      });
      radioSeekSlider.addEventListener("change", () => {
        if (Number.isFinite(musicAudio.duration)) {
          musicAudio.currentTime = (Number(radioSeekSlider.value) / 100) * musicAudio.duration;
        }
        isSeeking = false;
      });
    }

    // Volume slider
    if (radioVolumeSlider) {
      radioVolumeSlider.addEventListener("input", () => {
        const vol = Number(radioVolumeSlider.value);
        musicAudio.volume = vol / 100;
        if (newsAudio) newsAudio.volume = vol / 100;
        syncSliderVisual(radioVolumeSlider, `${vol}%`);
        try {
          localStorage.setItem("radio-volume", String(vol));
        } catch { }
      });
    }

    // Audio element events for continuous folder playback
    musicAudio.addEventListener("timeupdate", () => {
      if (isSeeking || !Number.isFinite(musicAudio.duration) || musicAudio.duration <= 0) return;
      const pct = (musicAudio.currentTime / musicAudio.duration) * 100;
      if (radioSeekSlider) {
        radioSeekSlider.value = pct.toFixed(2);
        syncSliderVisual(radioSeekSlider, formatSeconds(musicAudio.currentTime));
      }
      if (radioCurrentTime) radioCurrentTime.textContent = formatSeconds(musicAudio.currentTime);
    });

    musicAudio.addEventListener("loadedmetadata", () => {
      if (radioDuration) radioDuration.textContent = formatSeconds(musicAudio.duration);
    });

    musicAudio.addEventListener("ended", () => {
      playNextTrack();
    });

    musicAudio.addEventListener("play", () => {
      if (radioAutoNewsToggle?.checked && !nextNewsAt) {
        scheduleNextNews();
      }
      renderPlaylist();
      updateRadioStatusUI();
    });

    musicAudio.addEventListener("pause", () => {
      renderPlaylist();
      updateRadioStatusUI();
    });

    musicAudio.addEventListener("error", () => {
      if (tracks.length > 1 && !musicAudio.paused) {
        playNextTrack();
      }
    });

    // News settings & manual trigger
    radioAutoNewsToggle?.addEventListener("change", () => {
      try {
        localStorage.setItem("radio-auto-news", radioAutoNewsToggle.checked ? "1" : "0");
      } catch { }
      if (radioAutoNewsToggle.checked) {
        scheduleNextNews();
      } else {
        nextNewsAt = null;
        updateRadioStatusUI();
      }
    });

    radioLocationInput?.addEventListener("change", () => {
      try {
        localStorage.setItem("radio-location", getNewsLocation());
      } catch { }
      updateRadioStatusUI();
    });

    radioIntervalInput?.addEventListener("change", () => {
      const clamped = Math.max(1, Math.min(180, Number.parseInt(radioIntervalInput.value || "30", 10) || 30));
      radioIntervalInput.value = String(clamped);
      try {
        localStorage.setItem("radio-interval", String(clamped));
      } catch { }
      if (radioAutoNewsToggle?.checked && nextNewsAt) {
        scheduleNextNews();
      }
    });

    playNewsNowBtn?.addEventListener("click", () => {
      triggerBudapestNewsBulletin();
    });

    resumeMusicBtn?.addEventListener("click", () => {
      stopNewsBroadcast(true);
    });

    // Music folder actions
    refreshMusicBtn?.addEventListener("click", () => loadMusicFolder(true));
    localFolderInput?.addEventListener("change", (e) => {
      if (e.target.files && e.target.files.length) {
        handleLocalFolderSelection(e.target.files);
      }
    });

    // 1-second timer for the 30-minute Budapest news bulletin countdown
    newsTickTimer = setInterval(() => {
      if (!radioAutoNewsToggle?.checked || !nextNewsAt || isFetchingNews || isSpeakingNews) {
        return;
      }
      if (Date.now() >= nextNewsAt) {
        triggerBudapestNewsBulletin();
      } else {
        updateRadioStatusUI();
      }
    }, 1000);

    loadMusicFolder();
  }

  // ========================================================================
  // Initialize
  // ========================================================================
  setLanguage(currentLang);
  renderHistoryList();
  loadOllamaModels();
  initRadioPlayer();
});

// ==========================================================================
// Local Gemini — Client Script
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
  // Internationalization (Dropdown Language Switcher)
  // ========================================================================
  const SUPPORTED_LANGS = ["en", "hu", "et"];
  let currentLang = localStorage.getItem("llm-lang") || "en";
  if (!SUPPORTED_LANGS.includes(currentLang)) currentLang = "en";
  let currentTranslations = {};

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
    } catch {}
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
      } catch {}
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
    } catch {}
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
      } catch {}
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
    } catch {}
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
          <span>${escapeHtml(t("app_title", "Local Gemini"))}</span>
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
          <span>${escapeHtml(t("app_title", "Local Gemini"))}</span>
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
      body: JSON.stringify({ messages: conversationHistory, model: activeModel }),
      signal: currentController.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          let errDetail = `Server error (${response.status})`;
          try {
            const errJson = await response.json();
            if (errJson.error) errDetail = errJson.error;
          } catch {}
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
  // Initialize
  // ========================================================================
  setLanguage(currentLang);
  renderHistoryList();
  loadOllamaModels();
});

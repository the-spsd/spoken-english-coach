(() => {
  const STORAGE_KEY = "voicecraft_state_v1";
  const AI_CONFIG_STORAGE = "voicecraft_ai_config";
  const THEME_STORAGE = "voicecraft_theme";
  const VOICE_STORAGE = "voicecraft_voice";
  const VOICE_FILTER_STORAGE = "voicecraft_voice_filter";
  const DAILY_GOAL = 5;
  const DATA = window.VOICECRAFT_DATA;
  const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition || null;

  // --- Persistent State ---
  const todayStr = () => new Date().toISOString().slice(0, 10);

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.lastPracticeDate !== todayStr()) {
          parsed.dailyCount = 0;
        }
        return {
          micLang: "en-US",
          streak: 0,
          lastPracticeDate: null,
          dailyCount: 0,
          scores: {},
          history: [],
          customLessons: [],
          ...parsed,
          dailyCount: parsed.lastPracticeDate === todayStr() ? (parsed.dailyCount || 0) : 0
        };
      }
    } catch (_) {}
    return {
      micLang: "en-US",
      streak: 0,
      lastPracticeDate: null,
      dailyCount: 0,
      scores: {},
      history: [],
      customLessons: []
    };
  }

  let state = loadState();

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
  }

  // --- Active Session State ---
  let activeCategory = null;
  let activeLessons = [];
  let activeLessonIndex = 0;
  let activePassageIndex = 0;
  let activePromptIndex = 0;

  let mediaRecorder = null;
  let mediaStream = null;
  let audioChunks = [];
  let audioCtx = null;
  let analyser = null;
  let rafId = null;
  let recognition = null;
  let recStartTime = 0;
  let isRecording = false;
  let activeMode = null; // 'coach' | 'shadow' | 'free'
  let latestTranscript = "";
  let userAudioUrls = { coach: null, shadow: null, free: null };
  let userAudioBlobs = { coach: null, shadow: null, free: null };
  let correctionMode = false;
  let correctionWord = "";
  let missedWords = [];
  let repeatLoopTimer = null;
  let passageRepeatTimer = null;

  // --- DOM Helpers ---
  const $ = (id) => document.getElementById(id);

  function getAmericanVoices() {
    if (!("speechSynthesis" in window)) return [];
    const voices = window.speechSynthesis.getVoices();
    const usVoices = voices.filter((voice) =>
      /^en[-_]US/i.test(voice.lang) || /United States|US English/i.test(voice.name)
    );
    return usVoices.length ? usVoices : voices.filter((voice) => /^en/i.test(voice.lang));
  }

  function friendlyVoiceName(voice) {
    return voice.name
      .replace(/Microsoft|Google|Apple|Natural|Online|Desktop/g, "")
      .replace(/\s+/g, " ")
      .trim() || "English Voice";
  }

  function getVoiceGender(voice) {
    const name = `${voice.name || ""} ${voice.voiceURI || ""}`.toLowerCase();
    if (/female|woman|samantha|victoria|ava|allison|susan|zira|jenny|aria|sara|ana|hazel|michelle|karen|serena|tessa|moira|fiona|veena|raveena|julia|emma|olivia|amy|alice|natalie|claire|linda/.test(name)) {
      return "women";
    }
    if (/male|man|daniel|david|mark|james|alex|tom|ryan|fred|george|richard|aaron|guy|jack|christopher|noah/.test(name)) {
      return "men";
    }
    return "other";
  }

  function getSelectedVoice() {
    const voices = getAmericanVoices();
    const savedName = localStorage.getItem(VOICE_STORAGE);
    return voices.find((voice) => voice.name === savedName) ||
      voices.find((voice) => /Samantha|Jenny|Aria|Ava|Natural|Google US/i.test(voice.name)) ||
      voices[0] ||
      null;
  }

  function populateVoicePicker() {
    const voices = getAmericanVoices();
    const select = $("voiceSelect");
    const selected = getSelectedVoice();
    const filter = localStorage.getItem(VOICE_FILTER_STORAGE) || "all";

    document.querySelectorAll(".voice-filter").forEach((button) => {
      button.classList.toggle("active", button.dataset.voiceFilter === filter);
    });

    const filtered = filter === "all"
      ? [...voices].sort((a, b) =>
          Number(getVoiceGender(b) === "women") - Number(getVoiceGender(a) === "women")
        )
      : voices.filter((voice) => getVoiceGender(voice) === filter);

    const women = filtered.filter((voice) => getVoiceGender(voice) === "women");
    const men = filtered.filter((voice) => getVoiceGender(voice) === "men");
    const other = filtered.filter((voice) => getVoiceGender(voice) === "other");

    const optionGroup = (label, group) => group.length
      ? `<optgroup label="${label}">${group.map((voice) =>
          `<option value="${escapeHtml(voice.name)}">${escapeHtml(friendlyVoiceName(voice))}</option>`
        ).join("")}</optgroup>`
      : "";

    select.innerHTML =
      optionGroup("Women voices", women) +
      optionGroup("Men voices", men) +
      optionGroup("Other voices", other);

    if (selected) {
      select.value = selected.name;
      $("currentVoiceName").textContent = friendlyVoiceName(selected);
    } else {
      $("currentVoiceName").textContent = "Automatic device voice";
    }
  }

  function openVoicePicker() {
    populateVoicePicker();
    $("voicePicker").classList.remove("hidden");
  }

  function cycleNextVoice() {
    const filter = localStorage.getItem(VOICE_FILTER_STORAGE) || "all";
    const available = getAmericanVoices();
    const voices = filter === "all"
      ? available
      : available.filter((voice) => getVoiceGender(voice) === filter);
    if (!voices.length) {
      populateVoicePicker();
      return;
    }
    const selected = getSelectedVoice();
    const currentIndex = voices.findIndex((voice) => voice.name === selected?.name);
    const next = voices[(currentIndex + 1) % voices.length];
    localStorage.setItem(VOICE_STORAGE, next.name);
    populateVoicePicker();
    speakText("This is a clear American English voice.", 0.92);
  }

  $("closeVoicePickerBtn").addEventListener("click", () => {
    $("voicePicker").classList.add("hidden");
  });

  $("nextVoiceBtn").addEventListener("click", cycleNextVoice);

  document.querySelectorAll(".voice-filter").forEach((button) => {
    button.addEventListener("click", () => {
      const filter = button.dataset.voiceFilter;
      localStorage.setItem(VOICE_FILTER_STORAGE, filter);
      populateVoicePicker();
      const selected = getSelectedVoice();
      if (selected) speakText("This is a clear American English voice.", 0.92);
    });
  });

  $("voiceSelect").addEventListener("change", () => {
    localStorage.setItem(VOICE_STORAGE, $("voiceSelect").value);
    populateVoicePicker();
    speakText("This is a clear American English voice.", 0.92);
  });

  if ("speechSynthesis" in window) {
    window.speechSynthesis.onvoiceschanged = populateVoicePicker;
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    const isDark = theme === "dark";
    $("themeIcon").innerHTML = isDark
      ? '<use href="#icon-moon"/>'
      : '<use href="#icon-sun"/>';
    $("themeToggleBtn").setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
  }

  const savedTheme = localStorage.getItem(THEME_STORAGE);
  const initialTheme = savedTheme || (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
  applyTheme(initialTheme);

  $("themeToggleBtn").addEventListener("click", () => {
    const nextTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    localStorage.setItem(THEME_STORAGE, nextTheme);
    applyTheme(nextTheme);
  });

  // --- AI Provider Management ---
  const AI_DEFAULTS = {
    gemini: {
      endpoint: "https://generativelanguage.googleapis.com",
      model: "gemini-2.5-flash",
      help: "Gemini supports audio analysis. A valid Gemini API key is required.",
      links: [["Get Gemini API key", "https://aistudio.google.com/app/apikey"]]
    },
    openai: {
      endpoint: "https://api.openai.com/v1",
      model: "gpt-4o-audio-preview",
      help: "Use a multimodal audio model or another OpenAI-compatible /chat/completions endpoint.",
      links: [
        ["Get OpenAI API key", "https://platform.openai.com/api-keys"],
        ["OpenAI API reference", "https://platform.openai.com/docs/api-reference"]
      ]
    },
    github: {
      endpoint: "https://models.inference.ai.azure.com",
      model: "gpt-4o",
      help: "Use GitHub Models with a capable multimodal model and a personal access token.",
      links: [["GitHub Models", "https://github.com/marketplace/models"], ["Create a personal token", "https://github.com/settings/tokens"]]
    },
    ollama: {
      endpoint: "http://localhost:11434",
      model: "llama3.2",
      help: "Best for local use: run VoiceCraft on localhost. For this HTTPS site, Ollama needs an HTTPS reachable endpoint and CORS allowed for https://the-spsd.github.io.",
      links: [["Get Ollama", "https://ollama.com/download"], ["Ollama models", "https://ollama.com/library"]]
    }
  };

  function getAIConfig() {
    try {
      const saved = JSON.parse(localStorage.getItem(AI_CONFIG_STORAGE) || "{}");
      return { provider: "gemini", endpoint: "", model: "", key: "", ...saved };
    } catch (_) {
      return { provider: "gemini", endpoint: "", model: "", key: "" };
    }
  }

  function isAIConfigured(config = getAIConfig()) {
    if (config.provider === "ollama") return Boolean(config.endpoint && config.model);
    return Boolean(config.key);
  }

  function updateAiStatusUI() {
    const enabled = isAIConfigured();
    $("aiStatusLabel").textContent = enabled ? "AI Ready" : "AI Setup";
    $("aiSettingsBtn").classList.toggle("active", enabled);
  }

  function updateAIProviderFields() {
    const provider = $("aiProviderSelect").value;
    document.querySelectorAll(".ai-provider-card").forEach((card) => {
      const active = card.dataset.provider === provider;
      card.classList.toggle("active", active);
      card.setAttribute("aria-checked", active ? "true" : "false");
    });
    const defaults = AI_DEFAULTS[provider];
    const saved = getAIConfig();
    const endpoint = saved.provider === provider && saved.endpoint ? saved.endpoint : defaults.endpoint;
    const model = saved.provider === provider && saved.model ? saved.model : defaults.model;
    const key = saved.provider === provider ? saved.key : "";

    $("aiEndpointInput").value = endpoint;
    $("aiModelInput").value = model;
    $("aiKeyInput").value = key;
    $("aiProviderHelp").textContent = defaults.help;
    $("aiKeyLabel").classList.toggle("hidden", provider === "ollama");
    $("aiKeyInput").classList.toggle("hidden", provider === "ollama");
    $("aiKeyLinks").innerHTML = defaults.links.map(([label, url]) =>
      `<a href="${url}" target="_blank" rel="noopener noreferrer">${label} ↗</a>`
    ).join("");
  }

  $("aiSettingsBtn").addEventListener("click", () => {
    const config = getAIConfig();
    $("aiProviderSelect").value = AI_DEFAULTS[config.provider] ? config.provider : "gemini";
    updateAIProviderFields();
    $("aiModal").classList.remove("hidden");
  });

  $("aiProviderSelect").addEventListener("change", updateAIProviderFields);
  document.querySelectorAll(".ai-provider-card").forEach((card) => {
    card.addEventListener("click", () => {
      $("aiProviderSelect").value = card.dataset.provider;
      updateAIProviderFields();
    });
  });
  $("closeAiModalBtn").addEventListener("click", () => $("aiModal").classList.add("hidden"));
  $("aiModal").addEventListener("click", (event) => {
    if (event.target === $("aiModal")) $("aiModal").classList.add("hidden");
  });

  $("saveAiKeyBtn").addEventListener("click", () => {
    const config = {
      provider: $("aiProviderSelect").value,
      endpoint: $("aiEndpointInput").value.trim().replace(/\/+$/, ""),
      model: $("aiModelInput").value.trim(),
      key: $("aiKeyInput").value.trim()
    };
    if (!config.endpoint || !config.model) {
      $("aiSetupStatus").textContent = "Enter an API endpoint and model name.";
      $("aiSetupStatus").className = "ai-setup-status error";
      return;
    }
    if (config.provider !== "ollama" && !config.key) {
      $("aiSetupStatus").textContent = "Paste an API key, or choose Ollama for local use.";
      $("aiSetupStatus").className = "ai-setup-status error";
      return;
    }
    localStorage.setItem(AI_CONFIG_STORAGE, JSON.stringify(config));
    $("aiSetupStatus").textContent = "AI configuration saved. Test the connection before recording.";
    $("aiSetupStatus").className = "ai-setup-status success";
    updateAiStatusUI();
    window.setTimeout(() => {
      $("aiModal").classList.add("hidden");
    }, 350);
  });

  $("clearAiKeyBtn").addEventListener("click", () => {
    localStorage.removeItem(AI_CONFIG_STORAGE);
    $("aiProviderSelect").value = "gemini";
    updateAIProviderFields();
    updateAiStatusUI();
    $("aiSetupStatus").textContent = "";
    $("aiModal").classList.add("hidden");
  });

  $("testAiBtn").addEventListener("click", async () => {
    const status = $("aiSetupStatus");
    const provider = $("aiProviderSelect").value;
    const endpoint = $("aiEndpointInput").value.trim().replace(/\/+$/, "");
    const model = $("aiModelInput").value.trim();
    const key = $("aiKeyInput").value.trim();

    if (!endpoint || !model) {
      status.textContent = "Enter an API endpoint and model name.";
      status.className = "ai-setup-status error";
      return;
    }
    if (provider !== "ollama" && !key) {
      status.textContent = "Paste an API key before testing.";
      status.className = "ai-setup-status error";
      return;
    }

    status.textContent = "Testing connection...";
    status.className = "ai-setup-status";
    $("testAiBtn").disabled = true;

    if (provider === "ollama" &&
        window.location.protocol === "https:" &&
        endpoint.toLowerCase().startsWith("http://")) {
      status.textContent =
        "This HTTPS app cannot call a plain HTTP Ollama endpoint. Open VoiceCraft on HTTP localhost, or use a secure HTTPS Ollama tunnel. Also allow https://the-spsd.github.io in OLLAMA_ORIGINS.";
      status.className = "ai-setup-status error";
      $("testAiBtn").disabled = false;
      return;
    }

    try {
      let resp;
      if (provider === "gemini") {
        resp = await fetch(`${endpoint}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contents: [{ parts: [{ text: "Reply with: connected" }] }] })
        });
      } else if (provider === "ollama") {
        resp = await fetch(`${endpoint}/api/tags`);
      } else {
        resp = await fetch(`${endpoint}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${key}`
          },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: "Reply with: connected" }],
            max_tokens: 8
          })
        });
      }

      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      status.textContent = provider === "ollama"
        ? "Connected to Ollama. If this phone cannot reach localhost, use an accessible Ollama host."
        : "Connection successful.";
      status.className = "ai-setup-status success";
    } catch (err) {
      if (provider === "ollama") {
        status.textContent =
          `Ollama could not be reached. Set OLLAMA_ORIGINS=https://the-spsd.github.io, restart Ollama, and use an HTTPS tunnel or HTTP localhost. ${err.message}`;
      } else {
        status.textContent = `Connection failed: ${err.message}. Check CORS, endpoint, network, key, and model.`;
      }
      status.className = "ai-setup-status error";
    } finally {
      $("testAiBtn").disabled = false;
    }
  });

  // --- Navigation ---
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll(".nav-item").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      document.querySelectorAll(".tab-view").forEach((v) => v.classList.remove("active"));
      $(`tab-${tab}`).classList.add("active");
      if (tab === "progress") renderProgress();
      if (tab === "custom") renderCustomList();
    });
  });

  // --- Speech Synthesis (Always American English en-US) ---
  function speakText(text, rate = 1.0) {
    if (!("speechSynthesis" in window)) {
      alert("Text-to-speech is not supported in this browser.");
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = "en-US";
    utter.rate = rate;

    const selected = getSelectedVoice();
    if (selected) utter.voice = selected;

    window.speechSynthesis.speak(utter);
  }

  // --- Category List & Daily Goal ---
  function renderCategories() {
    const masteredCount = Object.values(state.scores).filter((s) => s >= 85).length;
    $("totalMasteredLabel").textContent = `${masteredCount} mastered`;
    $("streakCount").textContent = state.streak;

    const capped = Math.min(state.dailyCount, DAILY_GOAL);
    $("dailyGoalText").textContent = `${capped}/${DAILY_GOAL}`;
    const circumference = 150.8;
    const offset = circumference - (capped / DAILY_GOAL) * circumference;
    $("dailyRing").style.strokeDashoffset = offset;

    const container = $("categoryCards");
    container.innerHTML = "";
    DATA.categories.forEach((cat) => {
      const doneInCat = cat.lessons.filter((l) => (state.scores[l.id] || 0) >= 85).length;
      const card = document.createElement("button");
      card.className = "cat-card";
      card.innerHTML = `
        <div class="cat-left">
          <span class="cat-badge">${cat.badge}</span>
          <span class="cat-title">${cat.title}</span>
          <span class="cat-sub">${cat.subtitle}</span>
        </div>
        <div class="cat-right">${doneInCat}/${cat.lessons.length} →</div>
      `;
      card.addEventListener("click", () => openCategory(cat));
      container.appendChild(card);
    });
  }

  function openCategory(cat) {
    activeCategory = cat;
    activeLessons = cat.lessons;
    activeLessonIndex = 0;
    if ($("coachView").classList.contains("hidden")) {
      window.history.pushState({ voicecraftView: "coach" }, "", window.location.href);
    }
    $("categoryListView").classList.add("hidden");
    $("coachView").classList.remove("hidden");
    renderLesson();
  }

  function openCustomInCoach(customItem) {
    activeCategory = { title: "My List", badge: "Custom" };
    activeLessons = [{
      id: customItem.id,
      phrase: customItem.phrase,
      ipa: "",
      focus: "Personal practice item",
      syllables: customItem.phrase.split(/\s+/),
      tip: customItem.tip || "Speak clearly, pause naturally between words, and listen back to your recording."
    }];
    activeLessonIndex = 0;
    document.querySelector('[data-tab="practice"]').click();
    if ($("coachView").classList.contains("hidden")) {
      window.history.pushState({ voicecraftView: "coach" }, "", window.location.href);
    }
    $("categoryListView").classList.add("hidden");
    $("coachView").classList.remove("hidden");
    renderLesson();
  }

  function closeCoachView() {
    stopActiveRecording();
    $("coachView").classList.add("hidden");
    $("categoryListView").classList.remove("hidden");
    renderCategories();
  }

  function returnToPreviousScreen() {
    if (!$("voicePicker").classList.contains("hidden")) {
      $("voicePicker").classList.add("hidden");
      return;
    }
    if (!$("aiModal").classList.contains("hidden")) {
      $("aiModal").classList.add("hidden");
      return;
    }
    if (!$("missedWordsPanel").classList.contains("hidden")) {
      closeCorrectionPractice();
      return;
    }
    if (!$("coachView").classList.contains("hidden")) {
      const wasCoachHistory = window.history.state && window.history.state.voicecraftView === "coach";
      closeCoachView();
      if (wasCoachHistory) {
        window.history.back();
      }
      return;
    }

    const activeTab = document.querySelector(".tab-view.active");
    if (activeTab && activeTab.id !== "tab-practice") {
      document.querySelector('[data-tab="practice"]').click();
      return;
    }
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  }

  $("backToCategoriesBtn").addEventListener("click", returnToPreviousScreen);

  window.addEventListener("popstate", returnToPreviousScreen);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      returnToPreviousScreen();
    }
  });

  let swipeStartX = null;
  let swipeStartY = null;
  document.addEventListener("touchstart", (event) => {
    if (!event.changedTouches.length) return;
    swipeStartX = event.changedTouches[0].clientX;
    swipeStartY = event.changedTouches[0].clientY;
  }, { passive: true });

  document.addEventListener("touchend", (event) => {
    if (swipeStartX === null || !event.changedTouches.length) return;
    const dx = event.changedTouches[0].clientX - swipeStartX;
    const dy = event.changedTouches[0].clientY - swipeStartY;
    swipeStartX = null;
    swipeStartY = null;
    if (dx > 90 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      returnToPreviousScreen();
    }
  }, { passive: true });

  function renderLesson() {
    const lesson = activeLessons[activeLessonIndex];
    $("lessonCounter").textContent = `${activeLessonIndex + 1} / ${activeLessons.length}`;
    $("coachBadge").textContent = activeCategory.badge || activeCategory.title;
    $("coachFocus").textContent = lesson.focus;
    const coachPhrase = $("coachPhrase");
    coachPhrase.innerHTML = "";
    lesson.phrase.split(/(\s+)/).forEach((part) => {
      if (/^\s+$/.test(part)) {
        coachPhrase.appendChild(document.createTextNode(part));
        return;
      }
      const word = part.replace(/[^a-zA-Z0-9'-]/g, "");
      if (!word) {
        coachPhrase.appendChild(document.createTextNode(part));
        return;
      }
      const button = document.createElement("button");
      button.type = "button";
      button.className = "phrase-word";
      button.textContent = word;
      button.title = `Play "${word}"`;
      button.setAttribute("aria-label", `Play word ${word}`);
      button.addEventListener("click", () => {
        openVoicePicker();
        speakText(word, 0.72);
      });
      coachPhrase.appendChild(button);
      const punctuation = part.slice(word.length);
      if (punctuation) coachPhrase.appendChild(document.createTextNode(punctuation));
    });
    $("coachIpa").textContent = lesson.ipa || "";
    $("coachIpa").classList.toggle("hidden", !lesson.ipa);

    const hasShift = Boolean(lesson.indianHabit && lesson.americanGuide);
    $("accentShiftBox").classList.toggle("hidden", !hasShift);
    if (hasShift) {
      $("indianHabitText").textContent = lesson.indianHabit;
      $("americanGuideText").textContent = lesson.americanGuide;
    }

    $("coachTip").textContent = lesson.tip;

    const strip = $("syllableStrip");
    strip.innerHTML = "";
    (lesson.syllables || []).forEach((syl) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "syl-chip";
      const spoken = syl.replace(/\([^)]*\)/g, "").replace(/[-_]/g, " ").trim();
      chip.textContent = syl;
      chip.title = `Play ${spoken}`;
      chip.addEventListener("click", () => {
        openVoicePicker();
        speakText(spoken || syl, 0.72);
      });
      strip.appendChild(chip);
    });

    $("resultPanel").classList.add("hidden");
    $("selfRateRow").classList.add("hidden");
    $("aiFeedbackBox").classList.add("hidden");
    $("aiFeedbackBox").innerHTML = "";
    $("recordingStatus").textContent = "Tap mic and read the phrase aloud";
    closeCorrectionPractice();
    clearCanvas();
  }

  $("listenNormalBtn").addEventListener("click", () => {
    openVoicePicker();
    speakText(activeLessons[activeLessonIndex].phrase, 1.0);
  });

  $("listenSlowBtn").addEventListener("click", () => {
    speakText(activeLessons[activeLessonIndex].phrase, 0.75);
  });

  $("prevLessonBtn").addEventListener("click", () => {
    if (activeLessonIndex > 0) {
      activeLessonIndex--;
      renderLesson();
    }
  });

  $("nextLessonBtn").addEventListener("click", () => {
    if (activeLessonIndex < activeLessons.length - 1) {
      activeLessonIndex++;
      renderLesson();
    } else {
      $("backToCategoriesBtn").click();
    }
  });

  // --- Text Normalization & Pronunciation Scoring ---
  function normalizeWords(str) {
    return str
      .toLowerCase()
      .replace(/[^a-z0-9'\s]/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
  }

  function similarity(a, b) {
    if (a === b) return 1;
    if (!a.length || !b.length) return 0;
    const dp = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
    for (let i = 0; i <= a.length; i++) dp[i][0] = i;
    for (let j = 0; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      }
    }
    return 1 - dp[a.length][b.length] / Math.max(a.length, b.length);
  }

  function evaluateAttempt(targetText, spokenText) {
    const targetWords = normalizeWords(targetText);
    const spokenWords = normalizeWords(spokenText);
    if (!targetWords.length) return { score: 0, tokens: [] };

    let totalPoints = 0;
    const tokens = targetWords.map((tw, idx) => {
      // Look in a small window around idx or anywhere in spokenWords for best match
      let bestSim = 0;
      spokenWords.forEach((sw, sIdx) => {
        const distPenalty = Math.abs(sIdx - idx) > 3 ? 0.1 : 0;
        const sim = Math.max(0, similarity(tw, sw) - distPenalty);
        if (sim > bestSim) bestSim = sim;
      });
      if (bestSim >= 0.9) {
        totalPoints += 1;
        return { word: tw, status: "ok" };
      }
      if (bestSim >= 0.6) {
        totalPoints += 0.65;
        return { word: tw, status: "close" };
      }
      return { word: tw, status: "miss" };
    });

    const score = Math.round((totalPoints / targetWords.length) * 100);
    return { score, tokens };
  }

  function recordProgress(lessonId, phrase, score) {
    const today = todayStr();
    if (state.lastPracticeDate !== today) {
      const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      state.streak = state.lastPracticeDate === yesterday ? state.streak + 1 : 1;
      state.lastPracticeDate = today;
      state.dailyCount = 0;
    }
    state.dailyCount += 1;
    state.scores[lessonId] = Math.max(state.scores[lessonId] || 0, score);
    state.history.unshift({
      phrase: phrase.length > 42 ? phrase.slice(0, 40) + "…" : phrase,
      score,
      date: today
    });
    state.history = state.history.slice(0, 25);
    saveState();
    $("streakCount").textContent = state.streak;
  }

  // --- Audio Recording + Visualizer + SpeechRecognition ---
  function clearCanvas() {
    const canvas = $("micCanvas");
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function drawVisualizer() {
    if (!isRecording || !analyser) return;
    const canvas = $("micCanvas");
    const ctx = canvas.getContext("2d");
    const data = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(data);

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const bars = 28;
    const step = Math.floor(data.length / bars);
    const barW = (canvas.width - 20) / bars;

    for (let i = 0; i < bars; i++) {
      const val = data[i * step] / 255;
      const h = Math.max(4, val * (canvas.height - 8));
      const x = 10 + i * barW;
      const y = (canvas.height - h) / 2;
      ctx.fillStyle = `rgba(129, 140, 248, ${0.4 + val * 0.6})`;
      ctx.fillRect(x, y, Math.max(3, barW - 3), h);
    }
    rafId = requestAnimationFrame(drawVisualizer);
  }

  async function startRecording(mode) {
    if (isRecording) {
      stopActiveRecording();
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      alert("Microphone access requires HTTPS or localhost in your browser.");
      return;
    }

    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      alert("Could not access microphone. Please allow mic permission in your browser settings.");
      return;
    }

    activeMode = mode;
    isRecording = true;
    latestTranscript = "";
    audioChunks = [];
    recStartTime = Date.now();

    // Update UI
    setMicUI(mode, true);

    // Setup AudioContext visualizer for coach mode
    if (mode === "coach") {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        audioCtx = new AudioCtx();
        const src = audioCtx.createMediaStreamSource(mediaStream);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 128;
        src.connect(analyser);
        drawVisualizer();
      } catch (_) {}
    }

    // MediaRecorder for playback
    try {
      mediaRecorder = new MediaRecorder(mediaStream);
      mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) audioChunks.push(e.data);
      };
      mediaRecorder.onstop = () => {
        const blob = new Blob(audioChunks, { type: mediaRecorder.mimeType || "audio/webm" });
        if (userAudioUrls[mode]) URL.revokeObjectURL(userAudioUrls[mode]);
        userAudioUrls[mode] = URL.createObjectURL(blob);
        userAudioBlobs[mode] = blob;
        onRecordingFinished(mode);
      };
      mediaRecorder.start();
    } catch (_) {
      mediaRecorder = null;
    }

    // SpeechRecognition for transcription
    if (SpeechRecognitionAPI) {
      try {
        recognition = new SpeechRecognitionAPI();
        recognition.lang = "en-US";
        recognition.interimResults = true;
        recognition.continuous = mode !== "coach";

        recognition.onresult = (event) => {
          let text = "";
          for (let i = 0; i < event.results.length; i++) {
            text += event.results[i][0].transcript + " ";
          }
          latestTranscript = text.trim();
        };
        recognition.onerror = () => {};
        recognition.start();
      } catch (_) {
        recognition = null;
      }
    }
  }

  function stopActiveRecording() {
    if (!isRecording) return;
    isRecording = false;
    const mode = activeMode;
    setMicUI(mode, false);

    if (rafId) cancelAnimationFrame(rafId);
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    if (recognition) {
      try { recognition.stop(); } catch (_) {}
      recognition = null;
    }
    if (mediaRecorder && mediaRecorder.state !== "inactive") {
      mediaRecorder.stop();
    } else {
      onRecordingFinished(mode);
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
  }

  function setMicUI(mode, recording) {
    if (mode === "coach") {
      $("recordBtn").classList.toggle("recording", recording);
      $("micIcon").innerHTML = recording
        ? '<rect x="7" y="7" width="10" height="10" rx="2"/>'
        : '<use href="#icon-mic"/>';
      $("recordingStatus").textContent = recording
        ? (correctionMode ? `Repeat: "${correctionWord}"` : "Listening… tap again to finish")
        : "Processing…";
    } else if (mode === "shadow") {
      $("shadowRecordBtn").classList.toggle("recording", recording);
      $("shadowMicIcon").innerHTML = recording
        ? '<rect x="7" y="7" width="10" height="10" rx="2"/>'
        : '<use href="#icon-mic"/>';
      $("shadowStatus").textContent = recording ? "Recording… tap to stop" : "Analyzing…";
    } else if (mode === "free") {
      $("freeRecordBtn").classList.toggle("recording", recording);
      $("freeMicIcon").innerHTML = recording
        ? '<rect x="7" y="7" width="10" height="10" rx="2"/>'
        : '<use href="#icon-mic"/>';
      $("freeStatus").textContent = recording ? "Speak freely… tap to stop" : "Analyzing…";
    }
  }

  function onRecordingFinished(mode) {
    const durationSec = Math.max(1, (Date.now() - recStartTime) / 1000);

    if (mode === "coach") {
      const lesson = activeLessons[activeLessonIndex];
      $("recordingStatus").textContent = "Tap mic to try again";
      $("resultPanel").classList.remove("hidden");
      $("playUserAudioBtn").classList.toggle("hidden", !userAudioUrls.coach);

      if (correctionMode && correctionWord) {
        if (latestTranscript) {
          const target = normalizeWords(correctionWord)[0] || correctionWord;
          const spoken = normalizeWords(latestTranscript);
          let best = 0;
          spoken.forEach((word) => {
            best = Math.max(best, similarity(target, word));
          });
          const score = Math.round(best * 100);
          if (score >= 85) {
            $("correctionStatus").textContent = `Clear! "${correctionWord}" sounded close enough.`;
            $("correctionStatus").className = "correction-status clear";
            markCurrentWordClear(false);
          } else {
            $("correctionStatus").textContent =
              `Heard "${latestTranscript}". Try again slowly, or use the listen button.`;
            $("correctionStatus").className = "correction-status retry";
          }
        } else {
          $("correctionStatus").textContent =
            "No speech detected. Tap the mic, pause briefly, and repeat just the word.";
          $("correctionStatus").className = "correction-status retry";
        }
        return;
      }

      if (latestTranscript) {
        $("selfRateRow").classList.add("hidden");
        const { score, tokens } = evaluateAttempt(lesson.phrase, latestTranscript);
        displayCoachScore(score, tokens, `Heard: "${latestTranscript}"`);
        recordProgress(lesson.id, lesson.phrase, score);
      } else {
        $("scoreValue").textContent = "--";
        $("scoreBadge").className = "score-badge warn";
        $("scoreVerdict").textContent = "Listen & self-check";
        $("scoreSub").textContent = "Play your recording to compare";
        $("wordDiffBox").innerHTML = "";
        $("transcriptLine").textContent = "";
        $("selfRateRow").classList.remove("hidden");
      }

      if (isAIConfigured() && userAudioBlobs.coach) {
        analyzeWithAI(lesson, userAudioBlobs.coach, latestTranscript);
      } else {
        $("aiFeedbackBox").classList.remove("hidden");
        $("aiFeedbackBox").innerHTML = `
          <div class="ai-header"><span>✨ AI Pronunciation Coach</span></div>
          <p class="ai-next-tip">Tap <strong>✨ AI Setup</strong> at the top to enable BoldVoice-style audio analysis of your exact pronunciation.</p>
        `;
      }
    } else if (mode === "shadow") {
      const passage = DATA.shadowingPassages[activePassageIndex];
      $("shadowStatus").textContent = "Tap mic to retry";
      $("shadowResult").classList.remove("hidden");
      $("playShadowAudioBtn").classList.toggle("hidden", !userAudioUrls.shadow);

      if (latestTranscript) {
        const { score, tokens } = evaluateAttempt(passage.text, latestTranscript);
        const wordCount = normalizeWords(latestTranscript).length;
        const wpm = Math.round((wordCount / durationSec) * 60);
        $("shadowAccuracy").textContent = `${score}%`;
        $("shadowWpm").textContent = wpm;
        renderWordTokens($("shadowWordDiff"), tokens);
      } else {
        $("shadowAccuracy").textContent = "--%";
        $("shadowWpm").textContent = "--";
        $("shadowWordDiff").innerHTML = `<span class="muted-label">Speech-to-text unavailable; listen to your recording below.</span>`;
      }
    } else if (mode === "free") {
      $("freeStatus").textContent = "Tap mic to record another";
      $("freeResult").classList.remove("hidden");
      $("playFreeAudioBtn").classList.toggle("hidden", !userAudioUrls.free);

      if (latestTranscript) {
        const words = normalizeWords(latestTranscript);
        const wpm = Math.round((words.length / durationSec) * 60);
        const fillerRegex = /\b(um|uh|like|basically|actually|literally|you know)\b/gi;
        const fillers = (latestTranscript.match(fillerRegex) || []).length;
        $("freeWpm").textContent = wpm;
        $("freeFillers").textContent = fillers;
        $("freeTranscript").textContent = `"${latestTranscript}"`;
      } else {
        $("freeWpm").textContent = "--";
        $("freeFillers").textContent = "--";
        $("freeTranscript").textContent = "Speech-to-text unavailable in this browser; listen to your recording below.";
      }
    }
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = reader.result || "";
        resolve(res.split(",")[1] || "");
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  async function analyzeWithAI(lesson, audioBlob, transcriptHint) {
    const config = getAIConfig();
    if (!isAIConfigured(config)) return;

    const box = $("aiFeedbackBox");
    box.classList.remove("hidden");
    box.innerHTML = `<div class="ai-header"><span>✨ AI Coach</span><span>Listening to your audio…</span></div>`;

    try {
      const base64Audio = await blobToBase64(audioBlob);
      const cleanMime = (audioBlob.type || "audio/webm").split(";")[0];

      const prompt = `You are an expert American English pronunciation coach (like BoldVoice) helping an Indian English speaker sound naturally American.
Listen carefully to the attached audio recording where the user is trying to say:
"${lesson.phrase}"
Focus area: ${lesson.focus}
${transcriptHint ? `Speech-to-text heard: "${transcriptHint}"` : ""}

Evaluate their actual pronunciation acoustically (Flap T vs retroflex T, V vs W separation, American bunched R vs tapped/dropped R, TH airflow vs dental stop, vowel glides /oʊ/ & /eɪ/, open /ɑː/, and word stress/schwa).
Respond ONLY with valid JSON matching this schema:
{
  "score": <integer 0-100 for American accent accuracy>,
  "strength": "<1 short sentence praising what sounded good>",
  "corrections": [
    {
      "word": "<specific word from phrase>",
      "sound": "<e.g. Flap T, V vs W, American R, TH Airflow, Vowel Glide, Stress>",
      "issue": "<what they pronounced or Indian habit heard>",
      "fix": "<exact mouth/tongue instruction to sound American>"
    }
  ],
  "nextTip": "<1 concise actionable tip for their next attempt>"
}
Keep corrections to the top 1-3 most impactful items. If pronunciation was near-native, corrections can be empty [].`;

      let rawText = "{}";

      if (config.provider === "gemini") {
        const resp = await fetch(
          `${config.endpoint}/v1beta/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(config.key)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{
                parts: [
                  { text: prompt },
                  { inlineData: { mimeType: cleanMime, data: base64Audio } }
                ]
              }],
              generationConfig: { responseMimeType: "application/json" }
            })
          }
        );
        if (!resp.ok) throw new Error(`API ${resp.status}`);
        const data = await resp.json();
        rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
      } else if (config.provider === "ollama") {
        const resp = await fetch(`${config.endpoint}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: config.model,
            stream: false,
            format: "json",
            messages: [{ role: "user", content: prompt }]
          })
        });
        if (!resp.ok) throw new Error(`API ${resp.status}`);
        const data = await resp.json();
        rawText = data?.message?.content || "{}";
      } else {
        const resp = await fetch(`${config.endpoint}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${config.key}`
          },
          body: JSON.stringify({
            model: config.model,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: "You are an expert American English pronunciation coach." },
              { role: "user", content: `${prompt}\n\nAudio analysis is unavailable; judge from the speech-to-text text and phrase.` }
            ]
          })
        });
        if (!resp.ok) throw new Error(`API ${resp.status}`);
        const data = await resp.json();
        rawText = data?.choices?.[0]?.message?.content || "{}";
      }

      const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const ai = JSON.parse(cleaned);

      if (typeof ai.score === "number") {
        $("scoreValue").textContent = ai.score;
        const badge = $("scoreBadge");
        badge.className = "score-badge" + (ai.score >= 85 ? "" : ai.score >= 65 ? " warn" : " low");
        $("scoreSub").textContent = "AI Acoustic American Accent Score";
        $("selfRateRow").classList.add("hidden");
        recordProgress(lesson.id, lesson.phrase, ai.score);
      }

      const corrHtml = (ai.corrections || []).map((c) => `
        <div class="ai-corr-item">
          <div class="ai-corr-top">
            <button class="ai-word-practice" type="button" data-ai-word="${escapeHtml(c.word || "")}">
              "${escapeHtml(c.word || "")}"
            </button>
            <span class="ai-sound-tag">${escapeHtml(c.sound || "Accent")}</span>
          </div>
          <div>${escapeHtml(c.issue || "")} → <strong>${escapeHtml(c.fix || "")}</strong></div>
        </div>
      `).join("");

      box.innerHTML = `
        <div class="ai-header">
          <span><svg class="icon"><use href="#icon-spark"/></svg> AI Pronunciation Coach</span>
          <span>${escapeHtml(config.provider === "gemini" ? "Gemini Audio" : config.provider === "ollama" ? "Ollama Local" : "External AI")}</span>
        </div>
        ${ai.strength ? `<p class="ai-strength">✓ ${escapeHtml(ai.strength)}</p>` : ""}
        <div class="ai-correction-list">${corrHtml}</div>
        ${ai.nextTip ? `<p class="ai-next-tip"><strong>Next try:</strong> ${escapeHtml(ai.nextTip)}</p>` : ""}
      `;
      box.querySelectorAll("[data-ai-word]").forEach((button) => {
        button.addEventListener("click", () => openCorrectionPractice(button.dataset.aiWord));
      });
    } catch (err) {
      box.innerHTML = `
        <div class="ai-header"><span>✨ AI Coach</span></div>
        <p class="ai-next-tip">Could not reach ${escapeHtml(config.provider)} AI (${escapeHtml(err.message)}). Check the endpoint, model, and key in ✨ AI Setup.</p>
      `;
    }
  }

  function renderWordTokens(container, tokens) {
    container.innerHTML = "";
    tokens.forEach((t) => {
      if (t.status === "miss" || t.status === "close") {
        const group = document.createElement("div");
        group.className = `word-practice-token ${t.status}`;

        const wordButton = document.createElement("button");
        wordButton.type = "button";
        wordButton.className = "word-practice-name";
        wordButton.textContent = t.word;
        wordButton.title = `Practice "${t.word}"`;
        wordButton.addEventListener("click", () => openCorrectionPractice(t.word));

        const listenButton = document.createElement("button");
        listenButton.type = "button";
        listenButton.className = "word-practice-listen";
        listenButton.setAttribute("aria-label", `Play word ${t.word}`);
        listenButton.title = `Play "${t.word}"`;
        listenButton.innerHTML = '<svg class="icon"><use href="#icon-listen"/></svg>';
        listenButton.addEventListener("click", (event) => {
          event.stopPropagation();
          openVoicePicker();
          speakText(t.word, 0.72);
        });

        group.append(wordButton, listenButton);
        container.appendChild(group);
        return;
      }

      const span = document.createElement("span");
      span.className = `word-token ${t.status}`;
      span.textContent = t.word;
      container.appendChild(span);
    });
  }

  function stopRepeatLoop() {
    if (repeatLoopTimer) {
      window.clearInterval(repeatLoopTimer);
      repeatLoopTimer = null;
    }
    $("autoRepeatBtn").textContent = "🔁 Repeat Loop";
  }

  function openCorrectionPractice(word) {
    stopRepeatLoop();
    correctionMode = true;
    correctionWord = word;
    $("missedWordsPanel").classList.remove("hidden");
    $("correctionWord").textContent = word;
    $("missedWordPhraseInput").value =
      activeLessons[activeLessonIndex] &&
      activeLessons[activeLessonIndex].phrase.includes(word)
        ? activeLessons[activeLessonIndex].phrase
        : word;
    $("practiceMissedWordPhraseBtn").classList.add("hidden");
    $("markWordClearBtn").textContent = "✓ I cleared it";
    $("correctionStatus").textContent =
      `Listen, then tap the mic and repeat "${word}" until it is clear.`;
    $("correctionStatus").className = "correction-status";
    speakText(word, 0.75);
    $("missedWordsPanel").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function closeCorrectionPractice() {
    stopRepeatLoop();
    correctionMode = false;
    correctionWord = "";
    $("missedWordsPanel").classList.add("hidden");
  }

  function markCurrentWordClear(moveToNext = true) {
    const cleared = correctionWord;
    missedWords = missedWords.filter((word) =>
      normalizeWords(word)[0] !== normalizeWords(cleared)[0]
    );

    const nextWord = missedWords[0];
    if (moveToNext && nextWord) {
      openCorrectionPractice(nextWord);
    } else if (!nextWord) {
      stopRepeatLoop();
      correctionMode = false;
      $("correctionStatus").textContent = `All listed missed words cleared! "${cleared}" is complete.`;
      $("correctionStatus").className = "correction-status clear";
      $("markWordClearBtn").textContent = "✓ Cleared";
    }
  }

  function updateMissedWords(tokens) {
    missedWords = tokens
      .filter((token) => token.status === "miss" || token.status === "close")
      .map((token) => token.word);

    if (!missedWords.length) {
      closeCorrectionPractice();
      return;
    }

    const panel = $("missedWordsPanel");
    if (panel.classList.contains("hidden")) {
      $("correctionStatus").textContent =
        `${missedWords.length} word(s) need practice. Tap a red or amber word to begin.`;
    }
  }

  function displayCoachScore(score, tokens, transcriptMsg) {
    $("scoreValue").textContent = score;
    const badge = $("scoreBadge");
    badge.className = "score-badge" + (score >= 85 ? "" : score >= 65 ? " warn" : " low");
    $("scoreVerdict").textContent =
      score >= 90 ? "Excellent clarity!" :
      score >= 75 ? "Strong! Almost native." :
      score >= 55 ? "Good try — check red words" : "Slow down & try again";
    $("scoreSub").textContent = "American English mic • Tested against en-US";
    renderWordTokens($("wordDiffBox"), tokens);
    updateMissedWords(tokens);
    $("transcriptLine").textContent = transcriptMsg;
  }

  // Self-rate buttons
  document.querySelectorAll("[data-self-score]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const score = Number(btn.dataset.selfScore);
      const lesson = activeLessons[activeLessonIndex];
      $("scoreValue").textContent = score;
      $("scoreBadge").className = "score-badge" + (score >= 85 ? "" : score >= 65 ? " warn" : " low");
      $("scoreVerdict").textContent = "Self-rated";
      recordProgress(lesson.id, lesson.phrase, score);
      $("selfRateRow").classList.add("hidden");
    });
  });

  // Playback buttons
  function playAudio(url) {
    if (!url) return;
    new Audio(url).play().catch(() => {});
  }

  $("playUserAudioBtn").addEventListener("click", () => playAudio(userAudioUrls.coach));
  $("playShadowAudioBtn").addEventListener("click", () => playAudio(userAudioUrls.shadow));
  $("playFreeAudioBtn").addEventListener("click", () => playAudio(userAudioUrls.free));

  $("listenCorrectionBtn").addEventListener("click", () => {
    if (correctionWord) {
      openVoicePicker();
      speakText(correctionWord, 0.75);
    }
  });

  $("autoRepeatBtn").addEventListener("click", () => {
    if (repeatLoopTimer) {
      stopRepeatLoop();
      return;
    }
    if (!correctionWord) return;
    speakText(correctionWord, 0.75);
    repeatLoopTimer = window.setInterval(() => {
      if (correctionMode && correctionWord) speakText(correctionWord, 0.75);
    }, 2200);
    $("autoRepeatBtn").textContent = "⏹ Stop Repeat";
  });

  $("closeCorrectionBtn").addEventListener("click", closeCorrectionPractice);

  $("markWordClearBtn").addEventListener("click", () => {
    if (!correctionWord) return;
    stopRepeatLoop();
    markCurrentWordClear(true);
  });

  $("missedWordPhraseInput").addEventListener("input", () => {
    $("practiceMissedWordPhraseBtn").classList.add("hidden");
  });

  $("saveMissedWordPhraseBtn").addEventListener("click", () => {
    const phrase = $("missedWordPhraseInput").value.trim();
    if (!phrase) {
      $("correctionStatus").textContent = "Enter or change the phrase before adding it.";
      $("correctionStatus").className = "correction-status retry";
      return;
    }

    const existing = state.customLessons.find((item) =>
      normalizeWords(item.phrase).join(" ") === normalizeWords(phrase).join(" ")
    );
    if (!existing) {
      state.customLessons.unshift({
        id: "custom-" + Date.now(),
        phrase,
        tip: `Focus on the word "${correctionWord}". Listen, pause, and repeat it clearly.`
      });
      saveState();
      renderCustomList();
    }

    $("correctionStatus").textContent = `"${phrase}" is saved to My Practice List.`;
    $("correctionStatus").className = "correction-status clear";
    $("practiceMissedWordPhraseBtn").classList.remove("hidden");
  });

  $("practiceMissedWordPhraseBtn").addEventListener("click", () => {
    const phrase = $("missedWordPhraseInput").value.trim();
    if (!phrase) return;
    openCustomInCoach({
      id: "custom-" + Date.now(),
      phrase,
      tip: `Focus on "${correctionWord}" and repeat the phrase until it feels natural.`
    });
  });

  $("recordBtn").addEventListener("click", () => startRecording("coach"));
  $("shadowRecordBtn").addEventListener("click", () => startRecording("shadow"));
  $("freeRecordBtn").addEventListener("click", () => startRecording("free"));

  // --- Fluency Tab ---
  $("modeShadowBtn").addEventListener("click", () => {
    $("modeShadowBtn").classList.add("active");
    $("modeFreeBtn").classList.remove("active");
    $("shadowingPanel").classList.remove("hidden");
    $("freeSpeakPanel").classList.add("hidden");
  });

  $("modeFreeBtn").addEventListener("click", () => {
    $("modeFreeBtn").classList.add("active");
    $("modeShadowBtn").classList.remove("active");
    $("freeSpeakPanel").classList.remove("hidden");
    $("shadowingPanel").classList.add("hidden");
  });

  function renderShadowing() {
    const sel = $("passageSelector");
    sel.innerHTML = "";
    DATA.shadowingPassages.forEach((p, idx) => {
      const btn = document.createElement("button");
      btn.className = "passage-pill" + (idx === activePassageIndex ? " active" : "");
      btn.textContent = p.title;
      btn.addEventListener("click", () => {
        activePassageIndex = idx;
        $("shadowResult").classList.add("hidden");
        if (passageRepeatTimer) {
          window.clearTimeout(passageRepeatTimer);
          passageRepeatTimer = null;
          $("repeatPassageBtn").innerHTML = '<svg class="icon"><use href="#icon-repeat"/></svg> Repeat 3 times';
        }
        renderShadowing();
      });
      sel.appendChild(btn);
    });

    const cur = DATA.shadowingPassages[activePassageIndex];
    $("passageLevel").textContent = cur.level;
    $("passageTargetWpm").textContent = `Target: ${cur.targetWpm} WPM`;
    $("passageTitle").textContent = cur.title;
    $("passageText").textContent = cur.text;
  }

  $("listenPassageBtn").addEventListener("click", () => {
    openVoicePicker();
    speakText(DATA.shadowingPassages[activePassageIndex].text, 0.95);
  });

  $("listenPassageSlowBtn").addEventListener("click", () => {
    speakText(DATA.shadowingPassages[activePassageIndex].text, 0.68);
  });

  $("repeatPassageBtn").addEventListener("click", () => {
    if (passageRepeatTimer) {
      window.clearTimeout(passageRepeatTimer);
      passageRepeatTimer = null;
      $("repeatPassageBtn").innerHTML = '<svg class="icon"><use href="#icon-repeat"/></svg> Repeat 3 times';
      return;
    }

    const text = DATA.shadowingPassages[activePassageIndex].text;
    let remaining = 3;
    const playRound = () => {
      if (remaining <= 0) {
        passageRepeatTimer = null;
        $("repeatPassageBtn").innerHTML = '<svg class="icon"><use href="#icon-repeat"/></svg> Repeat 3 times';
        return;
      }
      remaining--;
      $("repeatPassageBtn").innerHTML = `<svg class="icon"><use href="#icon-repeat"/></svg> Round ${3 - remaining} of 3`;
      speakText(text, 0.72);
      passageRepeatTimer = window.setTimeout(playRound, 9000);
    };
    playRound();
  });

  function renderFreePrompt() {
    $("freePromptText").textContent = DATA.freeSpeakPrompts[activePromptIndex];
  }

  $("newPromptBtn").addEventListener("click", () => {
    activePromptIndex = (activePromptIndex + 1) % DATA.freeSpeakPrompts.length;
    $("freeResult").classList.add("hidden");
    renderFreePrompt();
  });

  // --- Custom List Tab ---
  $("customForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const phrase = $("customPhraseInput").value.trim();
    const tip = $("customTipInput").value.trim();
    if (!phrase) return;
    state.customLessons.unshift({
      id: "custom-" + Date.now(),
      phrase,
      tip
    });
    saveState();
    $("customPhraseInput").value = "";
    $("customTipInput").value = "";
    renderCustomList();
  });

  function renderCustomList() {
    const list = $("customList");
    list.innerHTML = "";
    if (!state.customLessons.length) {
      list.innerHTML = `<p class="muted-label">Add any word, name, or sentence you want to master.</p>`;
      return;
    }
    state.customLessons.forEach((item) => {
      const row = document.createElement("div");
      row.className = "custom-item";
      row.innerHTML = `
        <div>
          <div class="custom-item-text">${escapeHtml(item.phrase)}</div>
          ${item.tip ? `<div class="custom-item-note">${escapeHtml(item.tip)}</div>` : ""}
        </div>
        <div class="custom-item-actions">
          <button class="chip-btn practice-custom">Practice</button>
          <button class="ghost-btn edit-custom" title="Edit phrase">Edit</button>
          <button class="ghost-btn delete-custom" title="Delete">✕</button>
        </div>
      `;
      row.querySelector(".practice-custom").addEventListener("click", () => openCustomInCoach(item));
      row.querySelector(".edit-custom").addEventListener("click", () => {
        const nextPhrase = window.prompt("Change this practice phrase:", item.phrase);
        if (nextPhrase === null) return;
        const phrase = nextPhrase.trim();
        if (!phrase) return;
        item.phrase = phrase;
        saveState();
        renderCustomList();
      });
      row.querySelector(".delete-custom").addEventListener("click", () => {
        state.customLessons = state.customLessons.filter((c) => c.id !== item.id);
        saveState();
        renderCustomList();
      });
      list.appendChild(row);
    });
  }

  function escapeHtml(str) {
    return str.replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
  }

  // --- Progress Tab ---
  function renderProgress() {
    $("statStreak").textContent = state.streak;
    $("statTotal").textContent = state.history.length;
    const avg = state.history.length
      ? Math.round(state.history.reduce((a, b) => a + b.score, 0) / state.history.length)
      : null;
    $("statAvg").textContent = avg !== null ? `${avg}%` : "--%";
    $("statMastered").textContent = Object.values(state.scores).filter((s) => s >= 85).length;

    const hist = $("historyList");
    hist.innerHTML = "";
    if (!state.history.length) {
      hist.innerHTML = `<p class="muted-label">No attempts yet. Try a phrase in Practice!</p>`;
      return;
    }
    state.history.slice(0, 12).forEach((h) => {
      const row = document.createElement("div");
      row.className = "history-row";
      row.innerHTML = `
        <span>${escapeHtml(h.phrase)}</span>
        <strong>${h.score}%</strong>
      `;
      hist.appendChild(row);
    });
  }

  $("resetProgressBtn").addEventListener("click", () => {
    if (confirm("Reset all streaks, scores, and history?")) {
      state = {
        micLang: state.micLang,
        streak: 0,
        lastPracticeDate: null,
        dailyCount: 0,
        scores: {},
        history: [],
        customLessons: state.customLessons
      };
      saveState();
      renderProgress();
      renderCategories();
    }
  });

  // --- Init ---
  updateAiStatusUI();
  renderCategories();
  renderShadowing();
  renderFreePrompt();
})();

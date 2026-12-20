(() => {
  const STORAGE_KEY = "voicecraft_state_v1";
  const AI_KEY_STORAGE = "voicecraft_gemini_key";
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
          micLang: "en-IN",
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
      micLang: "en-IN",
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

  // --- DOM Helpers ---
  const $ = (id) => document.getElementById(id);

  // --- AI Key Management ---
  const getGeminiKey = () => localStorage.getItem(AI_KEY_STORAGE) || "";

  function updateAiStatusUI() {
    const hasKey = Boolean(getGeminiKey());
    $("aiStatusLabel").textContent = hasKey ? "✨ AI On" : "✨ AI Setup";
    $("aiSettingsBtn").classList.toggle("active", hasKey);
  }

  $("aiSettingsBtn").addEventListener("click", () => {
    $("geminiKeyInput").value = getGeminiKey();
    $("aiModal").classList.remove("hidden");
  });

  $("closeAiModalBtn").addEventListener("click", () => {
    $("aiModal").classList.add("hidden");
  });

  $("saveAiKeyBtn").addEventListener("click", () => {
    const key = $("geminiKeyInput").value.trim();
    if (key) {
      localStorage.setItem(AI_KEY_STORAGE, key);
    } else {
      localStorage.removeItem(AI_KEY_STORAGE);
    }
    updateAiStatusUI();
    $("aiModal").classList.add("hidden");
  });

  $("clearAiKeyBtn").addEventListener("click", () => {
    localStorage.removeItem(AI_KEY_STORAGE);
    $("geminiKeyInput").value = "";
    updateAiStatusUI();
    $("aiModal").classList.add("hidden");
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

  // --- Mic Mode Toggle (Indian Accent Friendly vs Strict US) ---
  function updateMicModeUI() {
    $("micModeLabel").textContent = state.micLang === "en-IN" ? "🇮🇳→🇺🇸 Guide" : "🇺🇸 Strict US";
  }

  $("micModeBtn").addEventListener("click", () => {
    state.micLang = state.micLang === "en-IN" ? "en-US" : "en-IN";
    saveState();
    updateMicModeUI();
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

    const voices = window.speechSynthesis.getVoices();
    const usVoices = voices.filter((v) => v.lang === "en-US" || v.lang === "en_US");
    const preferred =
      usVoices.find((v) => /google us|samantha|jenny|aria|ava|natural/i.test(v.name)) ||
      usVoices[0] ||
      voices.find((v) => v.lang.startsWith("en"));
    if (preferred) utter.voice = preferred;

    window.speechSynthesis.speak(utter);
  }

  if ("speechSynthesis" in window) {
    window.speechSynthesis.onvoiceschanged = () => {};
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
    $("categoryListView").classList.add("hidden");
    $("coachView").classList.remove("hidden");
    renderLesson();
  }

  $("backToCategoriesBtn").addEventListener("click", () => {
    stopActiveRecording();
    $("coachView").classList.add("hidden");
    $("categoryListView").classList.remove("hidden");
    renderCategories();
  });

  function renderLesson() {
    const lesson = activeLessons[activeLessonIndex];
    $("lessonCounter").textContent = `${activeLessonIndex + 1} / ${activeLessons.length}`;
    $("coachBadge").textContent = activeCategory.badge || activeCategory.title;
    $("coachFocus").textContent = lesson.focus;
    $("coachPhrase").textContent = lesson.phrase;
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
      const chip = document.createElement("span");
      chip.className = "syl-chip";
      chip.textContent = syl;
      strip.appendChild(chip);
    });

    $("resultPanel").classList.add("hidden");
    $("selfRateRow").classList.add("hidden");
    $("aiFeedbackBox").classList.add("hidden");
    $("aiFeedbackBox").innerHTML = "";
    $("recordingStatus").textContent = "Tap mic and read the phrase aloud";
    clearCanvas();
  }

  $("listenNormalBtn").addEventListener("click", () => {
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
        recognition.lang = state.micLang || "en-IN";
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
      $("micIcon").textContent = recording ? "⏹" : "🎙️";
      $("recordingStatus").textContent = recording ? "Listening… tap again to finish" : "Processing…";
    } else if (mode === "shadow") {
      $("shadowRecordBtn").classList.toggle("recording", recording);
      $("shadowMicIcon").textContent = recording ? "⏹" : "🎙️";
      $("shadowStatus").textContent = recording ? "Recording… tap to stop" : "Analyzing…";
    } else if (mode === "free") {
      $("freeRecordBtn").classList.toggle("recording", recording);
      $("freeMicIcon").textContent = recording ? "⏹" : "🎙️";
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

      if (getGeminiKey() && userAudioBlobs.coach) {
        analyzeWithGeminiAI(lesson, userAudioBlobs.coach, latestTranscript);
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

  async function analyzeWithGeminiAI(lesson, audioBlob, transcriptHint) {
    const apiKey = getGeminiKey();
    if (!apiKey) return;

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

      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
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

      if (!resp.ok) {
        throw new Error(`API ${resp.status}`);
      }

      const data = await resp.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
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
            <strong>"${escapeHtml(c.word || "")}"</strong>
            <span class="ai-sound-tag">${escapeHtml(c.sound || "Accent")}</span>
          </div>
          <div>${escapeHtml(c.issue || "")} → <strong>${escapeHtml(c.fix || "")}</strong></div>
        </div>
      `).join("");

      box.innerHTML = `
        <div class="ai-header">
          <span>✨ AI Pronunciation Coach</span>
          <span>Gemini Audio</span>
        </div>
        ${ai.strength ? `<p class="ai-strength">✓ ${escapeHtml(ai.strength)}</p>` : ""}
        <div class="ai-correction-list">${corrHtml}</div>
        ${ai.nextTip ? `<p class="ai-next-tip"><strong>Next try:</strong> ${escapeHtml(ai.nextTip)}</p>` : ""}
      `;
    } catch (err) {
      box.innerHTML = `
        <div class="ai-header"><span>✨ AI Coach</span></div>
        <p class="ai-next-tip">Could not reach Gemini AI (${escapeHtml(err.message)}). Check your API key in ✨ AI Setup.</p>
      `;
    }
  }

  function renderWordTokens(container, tokens) {
    container.innerHTML = "";
    tokens.forEach((t) => {
      const span = document.createElement("span");
      span.className = `word-token ${t.status}`;
      span.textContent = t.word;
      container.appendChild(span);
    });
  }

  function displayCoachScore(score, tokens, transcriptMsg) {
    $("scoreValue").textContent = score;
    const badge = $("scoreBadge");
    badge.className = "score-badge" + (score >= 85 ? "" : score >= 65 ? " warn" : " low");
    $("scoreVerdict").textContent =
      score >= 90 ? "Excellent clarity!" :
      score >= 75 ? "Strong! Almost native." :
      score >= 55 ? "Good try — check red words" : "Slow down & try again";
    $("scoreSub").textContent = state.micLang === "en-IN"
      ? "Indian-friendly mic • Compare with US audio"
      : "Strict US mic • Tested against en-US";
    renderWordTokens($("wordDiffBox"), tokens);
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
    speakText(DATA.shadowingPassages[activePassageIndex].text, 0.95);
  });

  $("stopSpeechBtn").addEventListener("click", () => {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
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
          <button class="ghost-btn delete-custom" title="Delete">✕</button>
        </div>
      `;
      row.querySelector(".practice-custom").addEventListener("click", () => openCustomInCoach(item));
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
  updateMicModeUI();
  renderCategories();
  renderShadowing();
  renderFreePrompt();
})();

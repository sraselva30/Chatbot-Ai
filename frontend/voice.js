/* =====================================================================
   Student Helper — Voice Helpers (Web Speech API)
   Speech-to-text (ta-IN / en-IN) & Read aloud with Tamil voice check
   ===================================================================== */

window.VoiceHelper = (function () {
  const SpeechRecognition =
    window.SpeechRecognition || window.webkitSpeechRecognition || null;
  const hasTTS = typeof window !== "undefined" && "speechSynthesis" in window;

  let recognition = null;
  let isListening = false;
  let cachedVoices = [];

  function refreshVoices() {
    if (!hasTTS) return [];
    try {
      const list = window.speechSynthesis.getVoices();
      if (Array.isArray(list) && list.length > 0) {
        cachedVoices = list;
      }
    } catch (_err) {
      // Ignore voice enumeration errors
    }
    return cachedVoices;
  }

  if (hasTTS) {
    refreshVoices();
    if (typeof window.speechSynthesis.addEventListener === "function") {
      window.speechSynthesis.addEventListener("voiceschanged", refreshVoices);
    } else {
      window.speechSynthesis.onvoiceschanged = refreshVoices;
    }
  }

  function getSTTLangCode(appLang) {
    if (appLang === "ta") {
      return "ta-IN";
    }
    return "en-IN";
  }

  function getTTSLangCode(appLang) {
    if (appLang === "ta") {
      return "ta-IN";
    }
    return "en-IN";
  }

  function supportsSTT() {
    return Boolean(SpeechRecognition);
  }

  function supportsTTS() {
    return hasTTS;
  }

  function findBestVoice(appLang) {
    const voices = refreshVoices();
    const targetLang = getTTSLangCode(appLang).toLowerCase();
    const prefix = targetLang.slice(0, 2);

    const exact = voices.find(
      (v) => v.lang && v.lang.toLowerCase() === targetLang
    );
    if (exact) return exact;

    const samePrefix = voices.find(
      (v) => v.lang && v.lang.toLowerCase().startsWith(prefix)
    );
    if (samePrefix) return samePrefix;

    // For Tamil specifically, also check voice name just in case lang tag is unusual
    if (appLang === "ta") {
      const byName = voices.find(
        (v) => v.name && v.name.toLowerCase().includes("tamil")
      );
      return byName || null;
    }

    return null;
  }

  function hasTamilVoice() {
    if (!hasTTS) return false;
    const voices = refreshVoices();
    if (voices.length === 0) {
      // Voices may not have finished loading yet
      return true;
    }
    return Boolean(findBestVoice("ta"));
  }

  function cleanTextForSpeech(rawText) {
    if (!rawText) return "";
    return String(rawText)
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/\$\$([\s\S]*?)\$\$/g, "$1")
      .replace(/\\\[([\s\S]*?)\\\]/g, "$1")
      .replace(/\\\(([\s\S]*?)\\\)/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/^#+\s*/gm, "")
      .replace(/^\s*[-*•]\s+/gm, "")
      .replace(/[📷💡🧩🎓🙋]/g, "")
      .replace(/\n{2,}/g, ". ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function startListening({ lang, onResult, onError, onEnd }) {
    if (!SpeechRecognition) {
      if (onError) onError("unsupported");
      return false;
    }

    stopListening();
    stopSpeaking();

    try {
      recognition = new SpeechRecognition();
      recognition.lang = getSTTLangCode(lang);
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;
      recognition.continuous = false;

      let finalTranscript = "";

      recognition.onresult = (event) => {
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const text = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            finalTranscript += text;
          } else {
            interim += text;
          }
        }
        if (onResult) {
          onResult((finalTranscript || interim).trim(), Boolean(finalTranscript));
        }
      };

      recognition.onerror = (event) => {
        isListening = false;
        if (onError) onError(event.error || "unknown");
      };

      recognition.onend = () => {
        isListening = false;
        if (onEnd) onEnd(finalTranscript.trim());
      };

      recognition.start();
      isListening = true;
      return true;
    } catch (_err) {
      isListening = false;
      if (onError) onError("start_failed");
      return false;
    }
  }

  function stopListening() {
    if (recognition && isListening) {
      try {
        recognition.stop();
      } catch (_err) {
        // Ignore stop errors when already ended
      }
    }
    isListening = false;
  }

  function speakText(text, lang, onEnd, onStatus) {
    if (!hasTTS) {
      if (onStatus) onStatus("unsupported");
      if (onEnd) onEnd();
      return { ok: false, reason: "unsupported" };
    }

    const cleaned = cleanTextForSpeech(text);
    if (!cleaned) {
      if (onEnd) onEnd();
      return { ok: false, reason: "empty" };
    }

    stopSpeaking();

    const voices = refreshVoices();
    const matchedVoice = findBestVoice(lang);

    // If the user selected Tamil and voices are loaded, detect missing Tamil voice honestly
    if (lang === "ta" && voices.length > 0 && !matchedVoice) {
      if (onStatus) onStatus("no_tamil_voice");
      if (onEnd) onEnd();
      return { ok: false, reason: "no_tamil_voice" };
    }

    // If text itself contains Tamil characters even while UI is English, warn if no Tamil voice
    const containsTamilScript = /[\u0B80-\u0BFF]/.test(cleaned);
    if (containsTamilScript && voices.length > 0 && !findBestVoice("ta")) {
      if (onStatus) onStatus("no_tamil_voice");
      if (onEnd) onEnd();
      return { ok: false, reason: "no_tamil_voice" };
    }

    const utterance = new SpeechSynthesisUtterance(cleaned);
    const targetLang = containsTamilScript ? "ta-IN" : getTTSLangCode(lang);
    utterance.lang = targetLang;
    utterance.rate = 0.92; // Slightly slower for clarity
    utterance.pitch = 1.0;

    const voiceToUse = containsTamilScript ? findBestVoice("ta") : matchedVoice;
    if (voiceToUse) {
      utterance.voice = voiceToUse;
    }

    utterance.onend = () => {
      if (onEnd) onEnd();
    };
    utterance.onerror = () => {
      if (onEnd) onEnd();
    };

    try {
      window.speechSynthesis.speak(utterance);
      return { ok: true };
    } catch (_err) {
      if (onStatus) onStatus("tts_error");
      if (onEnd) onEnd();
      return { ok: false, reason: "tts_error" };
    }
  }

  function stopSpeaking() {
    if (hasTTS) {
      try {
        window.speechSynthesis.cancel();
      } catch (_err) {
        // Ignore cancel errors
      }
    }
  }

  return {
    supportsSTT,
    supportsTTS,
    hasTamilVoice,
    startListening,
    stopListening,
    speakText,
    stopSpeaking,
  };
})();

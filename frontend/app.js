/* =====================================================================
   Student Helper — Main Frontend Logic
   Connected to FastAPI + Gemini API + SQLite chat history + Voice API
   ===================================================================== */

(function () {
  const USE_BACKEND = true;
  const CHAT_STORAGE_KEY = "student_helper_chat_id";
  const LANG_STORAGE_KEY = "student_helper_lang";
  const THEME_STORAGE_KEY = "student_helper_theme";

  const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
  const MAX_PDF_BYTES = 10 * 1024 * 1024;

  // Normalize saved language: only Tamil ('ta') and English ('en') are supported.
  // If an old session had 'tanglish' saved, switch cleanly to English.
  const rawSavedLang = localStorage.getItem(LANG_STORAGE_KEY);
  const initialLang = rawSavedLang === "ta" ? "ta" : "en";
  if (rawSavedLang && rawSavedLang !== initialLang) {
    localStorage.setItem(LANG_STORAGE_KEY, initialLang);
  }

  const state = {
    lang: initialLang,
    theme: document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light",
    chatId: localStorage.getItem(CHAT_STORAGE_KEY) || null,
    messages: [],
    isThinking: false,
    isListening: false,
    lastFailedRequest: null,
    speakingMessageId: null,
    pendingPhoto: null, // { file, previewUrl, sizeLabel }
    pendingPdf: null, // { file, name, sizeLabel }
    cameraStream: null,
    cameraFacingMode: "environment",
    cameraTarget: "chat", // "chat" or "maths"
    maths: {
      solution: null,
      stepIndex: 0,
      photoObj: null,
      abortController: null,
      isListening: false,
      speaking: false,
    },
    activeAbortController: null,
    requestSeq: 0,
    copiedMessageId: null,
    copiedTimer: null,
    lastPhotoMeta: null, // { photoObj, text } in memory for retrying latest photo answer
    pendingDeleteChatId: null, // null = delete all, string = delete one chat
    chatsList: [],
    auth: {
      authenticated: false,
      isGuest: false,
      user: null,
      guestRemaining: null,
      mode: "login", // "login" or "signup"
    },
  };

  // DOM References
  const el = {
    brandHomeBtn: document.getElementById("brandHomeBtn"),
    appTitle: document.getElementById("appTitle"),
    themeToggleBtn: document.getElementById("themeToggleBtn"),
    themeToggleIcon: document.getElementById("themeToggleIcon"),
    themeToggleLabel: document.getElementById("themeToggleLabel"),
    // Auth Screen & Sidebar Account elements
    authScreen: document.getElementById("authScreen"),
    appShell: document.getElementById("appShell"),
    authThemeToggleBtn: document.getElementById("authThemeToggleBtn"),
    authThemeToggleIcon: document.getElementById("authThemeToggleIcon"),
    authBackBtn: document.getElementById("authBackBtn"),
    authBackLabel: document.getElementById("authBackLabel"),
    authSubtitle: document.getElementById("authSubtitle"),
    authOrLabel2: document.getElementById("authOrLabel2"),
    authTabLogin: document.getElementById("authTabLogin"),
    authTabSignup: document.getElementById("authTabSignup"),
    authForm: document.getElementById("authForm"),
    authNameField: document.getElementById("authNameField"),
    authNameLabel: document.getElementById("authNameLabel"),
    authNameInput: document.getElementById("authNameInput"),
    authEmailLabel: document.getElementById("authEmailLabel"),
    authEmailInput: document.getElementById("authEmailInput"),
    authPasswordLabel: document.getElementById("authPasswordLabel"),
    authPasswordInput: document.getElementById("authPasswordInput"),
    authErrorBox: document.getElementById("authErrorBox"),
    authSubmitBtn: document.getElementById("authSubmitBtn"),
    authSubmitLabel: document.getElementById("authSubmitLabel"),
    continueGuestBtn: document.getElementById("continueGuestBtn"),
    continueGuestLabel: document.getElementById("continueGuestLabel"),
    authGuestNote: document.getElementById("authGuestNote"),
    sidebarAccountName: document.getElementById("sidebarAccountName"),
    sidebarAccountSub: document.getElementById("sidebarAccountSub"),
    sidebarLoginBtn: document.getElementById("sidebarLoginBtn"),
    sidebarLoginLabel: document.getElementById("sidebarLoginLabel"),
    sidebarLogoutBtn: document.getElementById("sidebarLogoutBtn"),
    sidebarLogoutLabel: document.getElementById("sidebarLogoutLabel"),
    menuBtn: document.getElementById("menuBtn"),
    menuBtnLabel: document.getElementById("menuBtnLabel"),
    // My Chats Slide-In Drawer
    chatsDrawerBackdrop: document.getElementById("chatsDrawerBackdrop"),
    chatsDrawerTitle: document.getElementById("chatsDrawerTitle"),
    closeChatsDrawerBtn: document.getElementById("closeChatsDrawerBtn"),
    closeChatsDrawerLabel: document.getElementById("closeChatsDrawerLabel"),
    drawerNewChatBtn: document.getElementById("drawerNewChatBtn"),
    drawerNewChatLabel: document.getElementById("drawerNewChatLabel"),
    chatsLoadingState: document.getElementById("chatsLoadingState"),
    chatsLoadingLabel: document.getElementById("chatsLoadingLabel"),
    chatsEmptyState: document.getElementById("chatsEmptyState"),
    chatsEmptyLabel: document.getElementById("chatsEmptyLabel"),
    chatsList: document.getElementById("chatsList"),
    drawerDeleteAllBtn: document.getElementById("drawerDeleteAllBtn"),
    drawerDeleteAllLabel: document.getElementById("drawerDeleteAllLabel"),
    langBtns: Array.from(document.querySelectorAll(".lang-btn")),
    voiceNoticeBanner: document.getElementById("voiceNoticeBanner"),
    voiceNoticeText: document.getElementById("voiceNoticeText"),
    closeVoiceNoticeBtn: document.getElementById("closeVoiceNoticeBtn"),
    closeVoiceNoticeLabel: document.getElementById("closeVoiceNoticeLabel"),
    homeView: document.getElementById("homeView"),
    welcomeTitle: document.getElementById("welcomeTitle"),
    welcomeSubtitle: document.getElementById("welcomeSubtitle"),
    chatView: document.getElementById("chatView"),
    messagesList: document.getElementById("messagesList"),
    thinkingCard: document.getElementById("thinkingCard"),
    thinkingLabel: document.getElementById("thinkingLabel"),
    stopAnswerBtn: document.getElementById("stopAnswerBtn"),
    stopAnswerLabel: document.getElementById("stopAnswerLabel"),
    errorCard: document.getElementById("errorCard"),
    errorMessage: document.getElementById("errorMessage"),
    retryBtn: document.getElementById("retryBtn"),
    retryLabel: document.getElementById("retryLabel"),
    listeningPanel: document.getElementById("listeningPanel"),
    listeningLabel: document.getElementById("listeningLabel"),
    stopListeningBtn: document.getElementById("stopListeningBtn"),
    stopListeningLabel: document.getElementById("stopListeningLabel"),
    voiceReviewBox: document.getElementById("voiceReviewBox"),
    voiceReviewLabel: document.getElementById("voiceReviewLabel"),
    voiceReviewText: document.getElementById("voiceReviewText"),
    cancelReviewBtn: document.getElementById("cancelReviewBtn"),
    cancelReviewLabel: document.getElementById("cancelReviewLabel"),
    sendReviewBtn: document.getElementById("sendReviewBtn"),
    sendReviewLabel: document.getElementById("sendReviewLabel"),
    micBtn: document.getElementById("micBtn"),
    micLabel: document.getElementById("micLabel"),
    chatForm: document.getElementById("chatForm"),
    questionInput: document.getElementById("questionInput"),
    questionInputAria: document.getElementById("questionInputAria"),
    sendBtn: document.getElementById("sendBtn"),
    sendLabel: document.getElementById("sendLabel"),
    confirmModal: document.getElementById("confirmModal"),
    confirmTitle: document.getElementById("confirmTitle"),
    confirmMessage: document.getElementById("confirmMessage"),
    cancelDeleteBtn: document.getElementById("cancelDeleteBtn"),
    cancelDeleteLabel: document.getElementById("cancelDeleteLabel"),
    confirmDeleteBtn: document.getElementById("confirmDeleteBtn"),
    confirmDeleteLabel: document.getElementById("confirmDeleteLabel"),
    // Tools Menu & Photo Question elements
    toolsBtn: document.getElementById("toolsBtn"),
    toolsBtnLabel: document.getElementById("toolsBtnLabel"),
    toolsSheetBackdrop: document.getElementById("toolsSheetBackdrop"),
    toolsSheetTitle: document.getElementById("toolsSheetTitle"),
    closeToolsSheetBtn: document.getElementById("closeToolsSheetBtn"),
    closeToolsSheetLabel: document.getElementById("closeToolsSheetLabel"),
    photoHelpHint: document.getElementById("photoHelpHint"),
    toolTakePhotoBtn: document.getElementById("toolTakePhotoBtn"),
    toolTakePhotoLabel: document.getElementById("toolTakePhotoLabel"),
    toolTakePhotoDesc: document.getElementById("toolTakePhotoDesc"),
    toolUploadPhotoBtn: document.getElementById("toolUploadPhotoBtn"),
    toolUploadPhotoLabel: document.getElementById("toolUploadPhotoLabel"),
    toolUploadPhotoDesc: document.getElementById("toolUploadPhotoDesc"),
    toolPdfBtn: document.getElementById("toolPdfBtn"),
    toolPdfLabel: document.getElementById("toolPdfLabel"),
    toolPdfDesc: document.getElementById("toolPdfDesc"),
    pdfUploadInput: document.getElementById("pdfUploadInput"),
    pdfPreviewCard: document.getElementById("pdfPreviewCard"),
    pdfPreviewName: document.getElementById("pdfPreviewName"),
    pdfPreviewSize: document.getElementById("pdfPreviewSize"),
    pdfPreviewHint: document.getElementById("pdfPreviewHint"),
    pdfSummaryBtn: document.getElementById("pdfSummaryBtn"),
    pdfSummaryLabel: document.getElementById("pdfSummaryLabel"),
    pdfQuestionsBtn: document.getElementById("pdfQuestionsBtn"),
    pdfQuestionsLabel: document.getElementById("pdfQuestionsLabel"),
    pdfSimpleBtn: document.getElementById("pdfSimpleBtn"),
    pdfSimpleLabel: document.getElementById("pdfSimpleLabel"),
    removePdfBtn: document.getElementById("removePdfBtn"),
    removePdfLabel: document.getElementById("removePdfLabel"),
    sendPdfBtn: document.getElementById("sendPdfBtn"),
    sendPdfLabel: document.getElementById("sendPdfLabel"),
    // Step-by-step Maths elements
    toolMathsBtn: document.getElementById("toolMathsBtn"),
    toolMathsLabel: document.getElementById("toolMathsLabel"),
    toolMathsDesc: document.getElementById("toolMathsDesc"),
    mathsModal: document.getElementById("mathsModal"),
    mathsModalTitle: document.getElementById("mathsModalTitle"),
    closeMathsBtn: document.getElementById("closeMathsBtn"),
    closeMathsLabel: document.getElementById("closeMathsLabel"),
    mathsPhotoInput: document.getElementById("mathsPhotoInput"),
    mathsInputView: document.getElementById("mathsInputView"),
    mathsInputLabel: document.getElementById("mathsInputLabel"),
    mathsProblemInput: document.getElementById("mathsProblemInput"),
    mathsMicBtn: document.getElementById("mathsMicBtn"),
    mathsMicLabel: document.getElementById("mathsMicLabel"),
    mathsCameraBtn: document.getElementById("mathsCameraBtn"),
    mathsCameraLabel: document.getElementById("mathsCameraLabel"),
    mathsUploadBtn: document.getElementById("mathsUploadBtn"),
    mathsUploadLabel: document.getElementById("mathsUploadLabel"),
    mathsPhotoPreview: document.getElementById("mathsPhotoPreview"),
    mathsPhotoImg: document.getElementById("mathsPhotoImg"),
    mathsPhotoReadyLabel: document.getElementById("mathsPhotoReadyLabel"),
    mathsPhotoSize: document.getElementById("mathsPhotoSize"),
    mathsRemovePhotoBtn: document.getElementById("mathsRemovePhotoBtn"),
    mathsRemovePhotoLabel: document.getElementById("mathsRemovePhotoLabel"),
    mathsInputError: document.getElementById("mathsInputError"),
    mathsSolveBtn: document.getElementById("mathsSolveBtn"),
    mathsSolveLabel: document.getElementById("mathsSolveLabel"),
    mathsLoadingView: document.getElementById("mathsLoadingView"),
    mathsLoadingLabel: document.getElementById("mathsLoadingLabel"),
    mathsCancelBtn: document.getElementById("mathsCancelBtn"),
    mathsCancelLabel: document.getElementById("mathsCancelLabel"),
    mathsErrorView: document.getElementById("mathsErrorView"),
    mathsErrorText: document.getElementById("mathsErrorText"),
    mathsErrorBackBtn: document.getElementById("mathsErrorBackBtn"),
    mathsErrorBackLabel: document.getElementById("mathsErrorBackLabel"),
    mathsRetryBtn: document.getElementById("mathsRetryBtn"),
    mathsRetryLabel: document.getElementById("mathsRetryLabel"),
    mathsStepView: document.getElementById("mathsStepView"),
    mathsStepCounter: document.getElementById("mathsStepCounter"),
    mathsVerifiedBadge: document.getElementById("mathsVerifiedBadge"),
    mathsProgressFill: document.getElementById("mathsProgressFill"),
    mathsProblemBox: document.getElementById("mathsProblemBox"),
    mathsWorkingText: document.getElementById("mathsWorkingText"),
    mathsExplanationText: document.getElementById("mathsExplanationText"),
    mathsListenBtn: document.getElementById("mathsListenBtn"),
    mathsListenLabel: document.getElementById("mathsListenLabel"),
    mathsStopListenBtn: document.getElementById("mathsStopListenBtn"),
    mathsStopListenLabel: document.getElementById("mathsStopListenLabel"),
    mathsBackBtn: document.getElementById("mathsBackBtn"),
    mathsBackLabel: document.getElementById("mathsBackLabel"),
    mathsNextBtn: document.getElementById("mathsNextBtn"),
    mathsNextLabel: document.getElementById("mathsNextLabel"),
    mathsFinalView: document.getElementById("mathsFinalView"),
    mathsFinalHeading: document.getElementById("mathsFinalHeading"),
    mathsFinalValue: document.getElementById("mathsFinalValue"),
    mathsFinalListenBtn: document.getElementById("mathsFinalListenBtn"),
    mathsFinalListenLabel: document.getElementById("mathsFinalListenLabel"),
    mathsFinalCopyBtn: document.getElementById("mathsFinalCopyBtn"),
    mathsFinalCopyLabel: document.getElementById("mathsFinalCopyLabel"),
    mathsPracticeHeading: document.getElementById("mathsPracticeHeading"),
    mathsPracticeText: document.getElementById("mathsPracticeText"),
    mathsPracticeBtn: document.getElementById("mathsPracticeBtn"),
    mathsPracticeBtnLabel: document.getElementById("mathsPracticeBtnLabel"),
    mathsReviewStepsBtn: document.getElementById("mathsReviewStepsBtn"),
    mathsReviewStepsLabel: document.getElementById("mathsReviewStepsLabel"),
    mathsNewSumBtn: document.getElementById("mathsNewSumBtn"),
    mathsNewSumLabel: document.getElementById("mathsNewSumLabel"),
    imageUploadInput: document.getElementById("imageUploadInput"),
    mobileCameraInput: document.getElementById("mobileCameraInput"),
    photoPreviewCard: document.getElementById("photoPreviewCard"),
    photoPreviewImg: document.getElementById("photoPreviewImg"),
    photoPreviewTitle: document.getElementById("photoPreviewTitle"),
    photoPreviewHint: document.getElementById("photoPreviewHint"),
    photoPreviewSize: document.getElementById("photoPreviewSize"),
    removePhotoBtn: document.getElementById("removePhotoBtn"),
    removePhotoLabel: document.getElementById("removePhotoLabel"),
    sendPhotoBtn: document.getElementById("sendPhotoBtn"),
    sendPhotoLabel: document.getElementById("sendPhotoLabel"),
    // Camera Modal elements
    cameraModal: document.getElementById("cameraModal"),
    cameraModalTitle: document.getElementById("cameraModalTitle"),
    closeCameraBtn: document.getElementById("closeCameraBtn"),
    closeCameraLabel: document.getElementById("closeCameraLabel"),
    cameraVideoWrap: document.getElementById("cameraVideoWrap"),
    cameraVideo: document.getElementById("cameraVideo"),
    cameraLoading: document.getElementById("cameraLoading"),
    cameraLoadingLabel: document.getElementById("cameraLoadingLabel"),
    cameraErrorBox: document.getElementById("cameraErrorBox"),
    cameraErrorText: document.getElementById("cameraErrorText"),
    cameraFallbackUploadBtn: document.getElementById("cameraFallbackUploadBtn"),
    cameraFallbackUploadLabel: document.getElementById("cameraFallbackUploadLabel"),
    cameraCanvas: document.getElementById("cameraCanvas"),
    cameraActions: document.getElementById("cameraActions"),
    switchCameraBtn: document.getElementById("switchCameraBtn"),
    switchCameraLabel: document.getElementById("switchCameraLabel"),
    capturePhotoBtn: document.getElementById("capturePhotoBtn"),
    capturePhotoLabel: document.getElementById("capturePhotoLabel"),
  };

  function t(key) {
    return (
      (window.UI_TEXT[state.lang] && window.UI_TEXT[state.lang][key]) ||
      window.UI_TEXT.en[key] ||
      key
    );
  }

  function applyLanguage() {
    document.documentElement.lang = state.lang === "ta" ? "ta" : "en";

    el.appTitle.textContent = t("appTitle");
    el.authSubtitle.textContent = t("authSubtitle");
    el.authBackLabel.textContent = t("authBackToChat");
    el.authOrLabel2.textContent = t("authOr");
    el.authTabLogin.textContent = t("authLogin");
    el.authTabSignup.textContent = t("authSignup");
    el.authNameLabel.textContent = t("authName");
    el.authNameInput.placeholder = t("authNamePlaceholder");
    el.authEmailLabel.textContent = t("authEmail");
    el.authPasswordLabel.textContent = t("authPassword");
    el.authPasswordInput.placeholder = t("authPasswordPlaceholder");
    el.authSubmitLabel.textContent = state.auth.mode === "signup" ? t("authSignup") : t("authLogin");
    el.continueGuestLabel.textContent = t("authContinueGuest");
    el.authGuestNote.textContent = t("authGuestNote");
    el.sidebarLoginLabel.textContent = t("authLogin");
    el.sidebarLogoutLabel.textContent = t("authLogout");
    updateSidebarAccount();
    applyTheme(state.theme, false);
    el.menuBtnLabel.textContent = t("menuLabel");
    el.menuBtn.setAttribute("aria-label", t("openMenu"));
    el.menuBtn.setAttribute("title", t("menuLabel"));
    el.chatsDrawerTitle.textContent = t("myChats");
    el.closeChatsDrawerLabel.textContent = t("close");
    el.drawerNewChatLabel.textContent = t("newChat");
    el.chatsLoadingLabel.textContent = t("chatsLoading");
    el.chatsEmptyLabel.textContent = t("chatsEmpty");
    el.drawerDeleteAllLabel.textContent = t("deleteHistory");
    el.welcomeTitle.textContent = t("welcomeTitle");
    el.welcomeSubtitle.textContent = t("welcomeSubtitle");
    el.thinkingLabel.textContent = t("thinking");
    el.stopAnswerLabel.textContent = t("stop");
    el.listeningLabel.textContent = t("listening");
    el.stopListeningLabel.textContent = t("stop");
    el.micLabel.textContent = state.isListening ? t("listeningBtn") : t("speakBtn");
    el.micBtn.setAttribute("aria-label", state.isListening ? t("listeningBtn") : t("speakBtn"));
    el.micBtn.setAttribute("title", state.isListening ? t("listeningBtn") : t("speakBtn"));
    el.micBtn.setAttribute("aria-pressed", String(state.isListening));
    el.questionInput.placeholder = t("inputPlaceholder");
    el.questionInputAria.textContent = t("inputAria");
    el.sendLabel.textContent = t("send");
    el.sendReviewLabel.textContent = t("send");
    el.cancelReviewLabel.textContent = t("clear");
    el.voiceReviewLabel.textContent = t("voiceReviewLabel");
    el.voiceNoticeText.textContent = t("voiceNotSupported");
    el.closeVoiceNoticeLabel.textContent = t("close");
    el.retryLabel.textContent = t("tryAgain");
    el.confirmTitle.textContent = t("confirmTitle");
    el.confirmMessage.textContent = t("confirmMessage");
    el.cancelDeleteLabel.textContent = t("cancel");
    el.confirmDeleteLabel.textContent = t("confirmDelete");
    el.toolsBtnLabel.textContent = t("toolsBtn");
    el.toolsBtn.setAttribute("aria-label", t("toolsBtn"));
    el.toolsSheetTitle.textContent = t("toolsTitle");
    el.closeToolsSheetLabel.textContent = t("close");
    el.photoHelpHint.textContent = t("photoHelpHint");
    el.toolTakePhotoLabel.textContent = t("takePhoto");
    el.toolTakePhotoDesc.textContent = t("takePhotoDesc");
    el.toolUploadPhotoLabel.textContent = t("uploadImage");
    el.toolUploadPhotoDesc.textContent = t("uploadImageDesc");
    el.toolPdfLabel.textContent = t("pdfNotes");
    el.toolPdfDesc.textContent = t("pdfNotesDesc");
    el.pdfPreviewHint.textContent = t("pdfHint");
    el.pdfSummaryLabel.textContent = t("pdfSummary");
    el.pdfQuestionsLabel.textContent = t("pdfImportantQuestions");
    el.pdfSimpleLabel.textContent = t("pdfExplainSimply");
    el.removePdfLabel.textContent = t("removePhoto");
    el.sendPdfLabel.textContent = t("send");
    el.toolMathsLabel.textContent = t("mathsTitle");
    el.toolMathsDesc.textContent = t("mathsDesc");
    el.mathsModalTitle.textContent = t("mathsTitle");
    el.closeMathsLabel.textContent = t("close");
    el.mathsInputLabel.textContent = t("mathsInputLabel");
    el.mathsProblemInput.placeholder = t("mathsPlaceholder");
    el.mathsMicLabel.textContent = state.maths.isListening ? t("mathsListening") : t("mathsSpeak");
    el.mathsCameraLabel.textContent = t("takePhoto");
    el.mathsUploadLabel.textContent = t("mathsUpload");
    el.mathsPhotoReadyLabel.textContent = t("photoReady");
    el.mathsRemovePhotoLabel.textContent = t("removePhoto");
    el.mathsSolveLabel.textContent = t("mathsSolve");
    el.mathsLoadingLabel.textContent = t("mathsLoading");
    el.mathsCancelLabel.textContent = t("stop");
    el.mathsErrorBackLabel.textContent = t("mathsEditSum");
    el.mathsRetryLabel.textContent = t("tryAgain");
    el.mathsVerifiedBadge.textContent = t("mathsVerified");
    el.mathsListenLabel.textContent = state.maths.speaking ? t("speaking") : t("listen");
    el.mathsStopListenLabel.textContent = t("stop");
    el.mathsBackLabel.textContent = t("mathsBack");
    el.mathsFinalHeading.textContent = t("mathsFinalHeading");
    el.mathsFinalListenLabel.textContent = t("listen");
    el.mathsFinalCopyLabel.textContent = t("copy");
    el.mathsPracticeHeading.textContent = t("mathsPracticeHeading");
    el.mathsPracticeBtnLabel.textContent = t("mathsPracticeBtn");
    el.mathsReviewStepsLabel.textContent = t("mathsBackToSteps");
    el.mathsNewSumLabel.textContent = t("mathsNewSum");
    el.photoPreviewTitle.textContent = t("photoReady");
    el.photoPreviewHint.textContent = t("photoOptionalHint");
    el.removePhotoLabel.textContent = t("removePhoto");
    el.sendPhotoLabel.textContent = t("sendPhoto");
    el.cameraModalTitle.textContent = t("cameraTitle");
    el.closeCameraLabel.textContent = t("close");
    el.cameraLoadingLabel.textContent = t("cameraLoading");
    el.cameraErrorText.textContent = t("cameraError");
    el.cameraFallbackUploadLabel.textContent = t("uploadImage");
    el.switchCameraLabel.textContent = t("switchCamera");
    el.capturePhotoLabel.textContent = t("capturePhoto");

    el.langBtns.forEach((btn) => {
      const active = btn.dataset.lang === state.lang;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    renderMessages();
  }

  function showHomeView() {
    el.homeView.classList.remove("hidden");
    el.chatView.classList.add("hidden");
    el.errorCard.classList.add("hidden");
  }

  function showChatView() {
    el.homeView.classList.add("hidden");
    el.chatView.classList.remove("hidden");
  }

  function scrollToBottom() {
    const pane = document.querySelector(".workspace-pane");
    if (pane && pane.scrollHeight > pane.clientHeight) {
      pane.scrollTo({ top: pane.scrollHeight, behavior: "smooth" });
    } else {
      window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
    }
  }

  function copyTextToClipboard(text, msgId) {
    const finish = () => {
      state.copiedMessageId = msgId;
      if (state.copiedTimer) clearTimeout(state.copiedTimer);
      renderMessages();
      state.copiedTimer = setTimeout(() => {
        if (state.copiedMessageId === msgId) {
          state.copiedMessageId = null;
          renderMessages();
        }
      }, 2000);
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(finish).catch(() => {
        fallbackCopy(text);
        finish();
      });
    } else {
      fallbackCopy(text);
      finish();
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
    } catch (_err) {
      // Ignore fallback copy failure
    }
    document.body.removeChild(ta);
  }

  function findLatestBotIndex() {
    for (let i = state.messages.length - 1; i >= 0; i--) {
      if (state.messages[i].role === "bot") return i;
    }
    return -1;
  }

  function escapeHtmlText(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function renderRichText(containerEl, rawText) {
    const content = String(rawText || "");
    if (
      typeof window.marked === "undefined" ||
      typeof window.DOMPurify === "undefined" ||
      typeof window.marked.parse !== "function"
    ) {
      containerEl.classList.remove("md-rendered");
      containerEl.textContent = content;
      return;
    }

    const tokenTag = `LCMATH${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const mathTokens = [];
    const codeTokens = [];

    function stashCode(match) {
      const idx = codeTokens.length;
      codeTokens.push(match);
      return `${tokenTag}C${idx}END`;
    }

    function stashMath(match) {
      const idx = mathTokens.length;
      mathTokens.push(match);
      return `${tokenTag}M${idx}END`;
    }

    // 1. Protect fenced code blocks and inline code so math regex never alters code
    let protectedText = content
      .replace(/```[\s\S]*?```/g, stashCode)
      .replace(/`[^`\n]+`/g, stashCode);

    // 2. Protect display and inline LaTeX formulas from Markdown emphasis/escaping
    protectedText = protectedText
      .replace(/\$\$[\s\S]+?\$\$/g, stashMath)
      .replace(/\\\[[\s\S]+?\\\]/g, stashMath)
      .replace(/\\\([\s\S]+?\\\)/g, stashMath)
      .replace(/(^|[^\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g, (full, prefix, inner) => {
        // Avoid treating plain currency ranges like "$5 to $10" as math
        if (/^\d[\d.,]*$/.test(inner.trim())) return full;
        return `${prefix}${stashMath(`$${inner}$`)}`;
      });

    // 3. Restore code blocks before Markdown parsing
    protectedText = protectedText.replace(
      new RegExp(`${tokenTag}C(\\d+)END`, "g"),
      (_, i) => codeTokens[Number(i)] || ""
    );

    // 4. Parse Markdown (GFM tables, lists, headings, code blocks) and sanitize HTML
    const rawHtml = window.marked.parse(protectedText, {
      gfm: true,
      breaks: true,
    });
    const cleanHtml = window.DOMPurify.sanitize(rawHtml, {
      USE_PROFILES: { html: true },
    });

    // 5. Restore math expressions as HTML-escaped text for KaTeX auto-render
    const finalHtml = cleanHtml.replace(
      new RegExp(`${tokenTag}M(\\d+)END`, "g"),
      (_, i) => escapeHtmlText(mathTokens[Number(i)] || "")
    );

    containerEl.classList.add("md-rendered");
    containerEl.innerHTML = finalHtml;

    // 6. Wrap tables for clean mobile horizontal scrolling
    containerEl.querySelectorAll("table").forEach((table) => {
      if (table.parentElement && table.parentElement.classList.contains("md-table-wrap")) {
        return;
      }
      const wrap = document.createElement("div");
      wrap.className = "md-table-wrap";
      table.parentNode.insertBefore(wrap, table);
      wrap.appendChild(table);
    });

    // 7. Open external links safely in a new tab
    containerEl.querySelectorAll("a").forEach((link) => {
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    });

    // 8. Render KaTeX formulas if loaded
    if (typeof window.renderMathInElement === "function") {
      try {
        window.renderMathInElement(containerEl, {
          delimiters: [
            { left: "$$", right: "$$", display: true },
            { left: "\\[", right: "\\]", display: true },
            { left: "\\(", right: "\\)", display: false },
            { left: "$", right: "$", display: false },
          ],
          ignoredTags: ["script", "noscript", "style", "textarea", "pre", "code"],
          throwOnError: false,
        });
      } catch (_err) {
        // Leave safe escaped text if KaTeX throws on a partial formula
      }
    }
  }

  function renderMessages() {
    el.messagesList.innerHTML = "";

    if (state.messages.length === 0 && !state.isThinking) {
      showHomeView();
      return;
    }

    showChatView();

    const latestBotIdx = findLatestBotIndex();

    state.messages.forEach((msg, idx) => {
      const row = document.createElement("div");
      row.className = `msg-row ${msg.role}`;

      const bubble = document.createElement("div");
      bubble.className = "msg-bubble";

      const sender = document.createElement("div");
      sender.className = "msg-sender";
      if (msg.role === "bot") {
        sender.innerHTML = `
          <span class="bot-avatar-badge" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polygon points="12 2 20 6.5 20 17.5 12 22 4 17.5 4 6.5 12 2"/>
              <circle cx="12" cy="12" r="3"/>
            </svg>
          </span>
          <span>${t("bot")}</span>
        `;
      } else {
        sender.classList.add("sr-only");
        sender.textContent = t("you");
      }

      bubble.appendChild(sender);

      if (msg.role === "user" && msg.imagePreviewUrl) {
        const thumb = document.createElement("img");
        thumb.src = msg.imagePreviewUrl;
        thumb.alt = t("photoLabel");
        thumb.className = "msg-photo-thumb";
        bubble.appendChild(thumb);
      }

      const text = document.createElement("div");
      text.className = "msg-text";
      if (msg.role === "bot") {
        renderRichText(text, msg.content);
      } else {
        text.textContent = msg.content;
      }

      bubble.appendChild(text);

      if (msg.role === "bot") {
        // Listen & Stop buttons
        const controls = document.createElement("div");
        controls.className = "msg-controls";

        const listenBtn = document.createElement("button");
        listenBtn.type = "button";
        listenBtn.className = "action-btn btn-listen";
        const isSpeakingThis = state.speakingMessageId === msg.id;
        listenBtn.innerHTML = `
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>
            <path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>
          </svg>
          <span>${isSpeakingThis ? t("speaking") : t("listen")}</span>
        `;
        listenBtn.addEventListener("click", () => {
          readAnswerAloud(msg);
        });

        const stopBtn = document.createElement("button");
        stopBtn.type = "button";
        stopBtn.className = "action-btn btn-stop";
        stopBtn.innerHTML = `
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
            <rect x="6" y="6" width="12" height="12" rx="2"/>
          </svg>
          <span>${t("stop")}</span>
        `;
        stopBtn.addEventListener("click", () => {
          window.VoiceHelper.stopSpeaking();
          state.speakingMessageId = null;
          renderMessages();
        });

        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        const isCopied = state.copiedMessageId === msg.id;
        copyBtn.className = `action-btn btn-copy${isCopied ? " copied" : ""}`;
        copyBtn.innerHTML = isCopied
          ? `
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="20 6 9 17 4 12"/>
          </svg>
          <span>${t("copied")}</span>
        `
          : `
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
          </svg>
          <span>${t("copy")}</span>
        `;
        copyBtn.addEventListener("click", () => {
          copyTextToClipboard(msg.content, msg.id);
        });

        controls.appendChild(listenBtn);
        controls.appendChild(stopBtn);
        controls.appendChild(copyBtn);
        bubble.appendChild(controls);

        // Follow-up buttons: Give an example, and Retry on latest answer
        const followups = document.createElement("div");
        followups.className = "msg-followups";

        const exampleBtn = document.createElement("button");
        exampleBtn.type = "button";
        exampleBtn.className = "action-btn btn-followup";
        exampleBtn.innerHTML = `
          <span aria-hidden="true">🧩</span>
          <span>${t("giveExample")}</span>
        `;
        exampleBtn.addEventListener("click", () => {
          askQuestion(t("giveExample"), "example", null, msg.content);
        });

        followups.appendChild(exampleBtn);

        if (idx === latestBotIdx && !state.isThinking) {
          const retryAnswerBtn = document.createElement("button");
          retryAnswerBtn.type = "button";
          retryAnswerBtn.className = "action-btn btn-retry";
          retryAnswerBtn.innerHTML = `
            <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="23 4 23 10 17 10"/>
              <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>
            </svg>
            <span>${t("retry")}</span>
          `;
          retryAnswerBtn.addEventListener("click", () => {
            retryLatestAnswer(idx);
          });
          followups.appendChild(retryAnswerBtn);
        }

        bubble.appendChild(followups);
      }

      row.appendChild(bubble);
      el.messagesList.appendChild(row);
    });
  }

  function setThinking(thinking) {
    state.isThinking = thinking;
    el.thinkingCard.classList.remove("thinking-streaming");
    el.thinkingCard.classList.toggle("hidden", !thinking);
    el.stopAnswerBtn.disabled = !thinking;
    el.sendBtn.disabled = thinking;
    el.questionInput.disabled = thinking;
    el.toolsBtn.disabled = thinking;
    el.sendPhotoBtn.disabled = thinking;
    el.removePhotoBtn.disabled = thinking;
    el.pdfSummaryBtn.disabled = thinking;
    el.pdfQuestionsBtn.disabled = thinking;
    el.pdfSimpleBtn.disabled = thinking;
    el.sendPdfBtn.disabled = thinking;
    el.removePdfBtn.disabled = thinking;
    if (thinking) {
      el.errorCard.classList.add("hidden");
      showChatView();
      scrollToBottom();
    }
  }

  function stopActiveRequest(silent = false) {
    if (!state.activeAbortController) return;
    const controller = state.activeAbortController;
    state.activeAbortController = null;
    if (silent) {
      state.requestSeq += 1;
      state.isThinking = false;
      el.thinkingCard.classList.add("hidden");
    }
    try {
      controller.abort();
    } catch (_err) {
      // Ignore abort errors
    }
  }

  function retryLatestAnswer(botIndex) {
    if (state.isThinking) return;
    const botMsg = state.messages[botIndex];
    if (!botMsg) return;

    // Find the user message right before this bot answer
    let userMsg = null;
    for (let i = botIndex - 1; i >= 0; i--) {
      if (state.messages[i].role === "user") {
        userMsg = state.messages[i];
        break;
      }
    }
    if (!userMsg) return;

    const replaceOpts = {
      replaceBotId: botMsg.id,
      replaceUserId: userMsg.id,
    };

    const isPdfMsg =
      Boolean(userMsg.pdfObj) || (userMsg.content || "").startsWith("📄");

    if (isPdfMsg) {
      const pdfObj = userMsg.pdfObj || state.pendingPdf;
      if (!pdfObj || !pdfObj.file) {
        showError(t("retryPdfMissing"), null);
        return;
      }
      askPdfQuestion(pdfObj, userMsg.pdfAction || "summary", userMsg.rawText || "", replaceOpts);
      return;
    }

    const isPhotoMsg =
      Boolean(userMsg.imageFile) ||
      Boolean(userMsg.imagePreviewUrl) ||
      (userMsg.content || "").startsWith("📷");

    if (isPhotoMsg) {
      const photoObj = userMsg.photoObj || (state.lastPhotoMeta && state.lastPhotoMeta.photoObj);
      if (!photoObj || !photoObj.file) {
        showError(t("retryPhotoMissing"), null);
        return;
      }
      const textOnly = (userMsg.rawText != null ? userMsg.rawText : (userMsg.content || "")
        .replace(/^📷\s*/, "")
        .replace(/^\[Photo question\]$/, "")
        .trim());
      askPhotoQuestion(photoObj, textOnly, replaceOpts);
    } else {
      const mode = userMsg.mode || "normal";
      askQuestion(userMsg.content, mode, replaceOpts, userMsg.targetText || null);
    }
  }

  function showError(message, failedReq) {
    el.errorMessage.textContent = message || t("errorGeneric");
    state.lastFailedRequest = failedReq || null;
    el.errorCard.classList.remove("hidden");
    showChatView();
    scrollToBottom();
  }

  function hideError() {
    el.errorCard.classList.add("hidden");
    state.lastFailedRequest = null;
  }

  function saveChatId(id) {
    state.chatId = id;
    if (id) {
      localStorage.setItem(CHAT_STORAGE_KEY, id);
    } else {
      localStorage.removeItem(CHAT_STORAGE_KEY);
    }
  }

  async function loadHistory() {
    if (!USE_BACKEND) return;
    try {
      const url = state.chatId
        ? `/api/history?chat_id=${encodeURIComponent(state.chatId)}`
        : "/api/history";
      const res = await fetch(url, { credentials: "same-origin" });
      if (res.status === 404 || res.status === 403) {
        saveChatId(null);
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      if (data.chat_id) {
        saveChatId(data.chat_id);
      }
      if (Array.isArray(data.messages) && data.messages.length > 0) {
        state.messages = data.messages;
        renderMessages();
        scrollToBottom();
      }
    } catch (_err) {
      // Silently stay on home screen if history cannot be fetched
    }
  }

  function removeStreamingBubble() {
    const existing = document.getElementById("streamingBotRow");
    if (existing) existing.remove();
  }

  function updateStreamingBubble(text) {
    let row = document.getElementById("streamingBotRow");
    let textEl = null;
    if (!row) {
      row = document.createElement("div");
      row.id = "streamingBotRow";
      row.className = "msg-row bot";

      const bubble = document.createElement("div");
      bubble.className = "msg-bubble streaming-bubble";

      const sender = document.createElement("div");
      sender.className = "msg-sender";
      sender.innerHTML = `
        <span class="bot-avatar-badge" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <polygon points="12 2 20 6.5 20 17.5 12 22 4 17.5 4 6.5 12 2"/>
            <circle cx="12" cy="12" r="3"/>
          </svg>
        </span>
        <span>${t("bot")}</span>
      `;

      textEl = document.createElement("div");
      textEl.className = "msg-text";
      textEl.id = "streamingBotText";

      const cursor = document.createElement("span");
      cursor.className = "streaming-cursor";
      cursor.setAttribute("aria-hidden", "true");

      bubble.appendChild(sender);
      bubble.appendChild(textEl);
      bubble.appendChild(cursor);
      row.appendChild(bubble);
      el.messagesList.appendChild(row);
    } else {
      textEl = document.getElementById("streamingBotText");
    }
    if (textEl) {
      renderRichText(textEl, text);
    }
  }

  function parseSseBuffer(rawBuffer) {
    const events = [];
    const normalized = rawBuffer.replace(/\r\n/g, "\n");
    const blocks = normalized.split("\n\n");
    const remainder = blocks.pop() || "";

    blocks.forEach((block) => {
      if (!block.trim()) return;
      let eventName = "message";
      const dataLines = [];
      block.split("\n").forEach((line) => {
        if (line.startsWith("event:")) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trim());
        }
      });
      if (dataLines.length > 0) {
        const rawData = dataLines.join("\n");
        try {
          events.push({ event: eventName, data: JSON.parse(rawData) });
        } catch (_err) {
          // Ignore malformed chunk
        }
      }
    });

    return { events, remainder };
  }

  async function askQuestion(questionText, mode = "normal", replaceOpts = null, targetText = null) {
    const trimmed = (questionText || "").trim();
    if (!trimmed || state.isThinking) return;

    window.VoiceHelper.stopSpeaking();
    state.speakingMessageId = null;
    hideError();
    removeStreamingBubble();
    el.voiceReviewBox.classList.add("hidden");
    el.questionInput.value = "";

    const isReplace = Boolean(replaceOpts && replaceOpts.replaceBotId);
    const tempUserId = isReplace ? null : `u_${Date.now()}`;
    if (!isReplace) {
      state.messages.push({
        id: tempUserId,
        role: "user",
        content: trimmed,
        mode,
        targetText,
      });
    }

    const controller = new AbortController();
    const mySeq = ++state.requestSeq;
    state.activeAbortController = controller;

    renderMessages();
    setThinking(true);

    try {
      if (USE_BACKEND) {
        const payload = {
          chat_id: state.chatId,
          message: trimmed,
          lang: state.lang,
          mode,
        };
        if (targetText) {
          payload.target_text = targetText;
        }
        if (isReplace) {
          payload.replace_bot_id = replaceOpts.replaceBotId;
          if (replaceOpts.replaceUserId) {
            payload.replace_user_id = replaceOpts.replaceUserId;
          }
        }

        const res = await fetch("/api/chat-stream", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        if (mySeq !== state.requestSeq || controller.signal.aborted) {
          return;
        }

        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          const msg = res.status === 429 ? t("errorApiLimit") : (data.detail || t("errorGeneric"));
          throw new Error(msg);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        let streamedText = "";
        let hasReceivedFirstDelta = false;
        let donePayload = null;

        while (true) {
          const { value, done } = await reader.read();
          if (mySeq !== state.requestSeq || controller.signal.aborted) {
            try { await reader.cancel(); } catch (_err) {}
            return;
          }
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const parsed = parseSseBuffer(buffer);
          buffer = parsed.remainder;

          for (const evt of parsed.events) {
            if (evt.event === "start" && evt.data && evt.data.chat_id) {
              saveChatId(evt.data.chat_id);
            } else if (evt.event === "delta" && evt.data && evt.data.text) {
              if (!hasReceivedFirstDelta) {
                hasReceivedFirstDelta = true;
                el.thinkingCard.classList.add("thinking-streaming");
              }
              streamedText += evt.data.text;
              updateStreamingBubble(streamedText);
              scrollToBottom();
            } else if (evt.event === "error") {
              const status = evt.data && evt.data.status;
              const msg = status === 429 ? t("errorApiLimit") : ((evt.data && evt.data.detail) || t("errorGeneric"));
              throw new Error(msg);
            } else if (evt.event === "done") {
              donePayload = evt.data;
            }
          }
        }

        if (!donePayload || !donePayload.bot_message) {
          throw new Error(t("errorGeneric"));
        }

        if (donePayload.chat_id) {
          saveChatId(donePayload.chat_id);
        }
        if (typeof donePayload.guest_remaining === "number") {
          state.auth.guestRemaining = donePayload.guest_remaining;
          updateSidebarAccount();
        }

        removeStreamingBubble();

        if (isReplace && donePayload.replaced && donePayload.bot_message) {
          const botIdx = state.messages.findIndex((m) => m.id === replaceOpts.replaceBotId);
          if (botIdx !== -1) {
            state.messages[botIdx] = donePayload.bot_message;
          }
        } else {
          if (tempUserId) {
            state.messages = state.messages.filter((m) => m.id !== tempUserId);
          }
          state.messages.push({ ...donePayload.user_message, mode, targetText });
          state.messages.push(donePayload.bot_message);
        }
        refreshChatsList();
      } else {
        await new Promise((resolve) => setTimeout(resolve, 650));
        if (mySeq !== state.requestSeq || controller.signal.aborted) return;
        state.messages.push({
          id: `b_${Date.now()}`,
          role: "bot",
          content: window.getDummyAnswer(trimmed, state.lang, mode),
        });
      }
    } catch (err) {
      removeStreamingBubble();
      if (mySeq !== state.requestSeq) {
        // Silently cancelled (e.g., New chat or superseded request)
        return;
      }
      if (err && err.name === "AbortError") {
        if (tempUserId) {
          state.messages = state.messages.filter((m) => m.id !== tempUserId);
        }
        showError(t("stoppedMessage"), {
          type: "text",
          text: trimmed,
          mode,
          targetText,
          replaceOpts: isReplace ? replaceOpts : null,
        });
        return;
      }

      if (tempUserId) {
        state.messages = state.messages.filter((m) => m.id !== tempUserId);
      }
      showError(err && err.message ? err.message : t("errorGeneric"), {
        type: "text",
        text: trimmed,
        mode,
        targetText,
        replaceOpts: isReplace ? replaceOpts : null,
      });
    } finally {
      if (state.activeAbortController === controller) {
        state.activeAbortController = null;
      }
      setThinking(false);
      renderMessages();
      scrollToBottom();
    }
  }

  function formatFileSize(bytes) {
    if (bytes < 1024 * 1024) {
      return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function clearPendingPdf() {
    state.pendingPdf = null;
    el.pdfPreviewCard.classList.add("hidden");
    el.pdfPreviewName.textContent = "";
    el.pdfPreviewSize.textContent = "";
    el.pdfUploadInput.value = "";
  }

  function attachPdfFile(file) {
    if (!file) return;
    const type = (file.type || "").toLowerCase();
    const isPdfExt = (file.name || "").toLowerCase().endsWith(".pdf");
    if (type !== "application/pdf" && type !== "application/x-pdf" && !(type === "" && isPdfExt)) {
      showError(t("errorPdfType"), null);
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      showError(t("errorPdfSize"), null);
      return;
    }

    // One clear attachment at a time
    clearPendingPhoto(true);
    clearPendingPdf();
    hideError();

    state.pendingPdf = {
      file,
      name: file.name || "notes.pdf",
      sizeLabel: formatFileSize(file.size),
    };
    el.pdfPreviewName.textContent = state.pendingPdf.name;
    el.pdfPreviewSize.textContent = state.pendingPdf.sizeLabel;
    el.pdfPreviewCard.classList.remove("hidden");
    el.pdfPreviewCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  async function askPdfQuestion(pdfObj, action = "summary", optionalText = "", replaceOpts = null) {
    if (!pdfObj || !pdfObj.file || state.isThinking) return;

    window.VoiceHelper.stopSpeaking();
    state.speakingMessageId = null;
    hideError();
    el.voiceReviewBox.classList.add("hidden");

    const trimmed = (optionalText || "").trim();
    const actionLabelMap = {
      summary: t("pdfSummary"),
      important_questions: t("pdfImportantQuestions"),
      simpler: t("pdfExplainSimply"),
    };
    const displayText =
      action === "question"
        ? `📄 ${pdfObj.name}\n${trimmed}`
        : `📄 ${pdfObj.name} — ${actionLabelMap[action] || t("pdfNotes")}`;

    const isReplace = Boolean(replaceOpts && replaceOpts.replaceBotId);
    if (action === "question") {
      el.questionInput.value = "";
    }

    const tempUserId = isReplace ? null : `u_${Date.now()}`;
    if (!isReplace) {
      state.messages.push({
        id: tempUserId,
        role: "user",
        content: displayText,
        rawText: trimmed,
        pdfAction: action,
        pdfObj,
      });
    }

    const controller = new AbortController();
    const mySeq = ++state.requestSeq;
    state.activeAbortController = controller;

    renderMessages();
    setThinking(true);

    try {
      const formData = new FormData();
      formData.append("pdf", pdfObj.file);
      formData.append("action", action);
      formData.append("message", trimmed);
      formData.append("lang", state.lang);
      if (state.chatId) {
        formData.append("chat_id", state.chatId);
      }
      if (isReplace) {
        formData.append("replace_bot_id", replaceOpts.replaceBotId);
        if (replaceOpts.replaceUserId) {
          formData.append("replace_user_id", replaceOpts.replaceUserId);
        }
      }

      const res = await fetch("/api/chat-pdf", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });

      if (mySeq !== state.requestSeq || controller.signal.aborted) {
        return;
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const detail = (data.detail || "").toLowerCase();
        let msg = data.detail || t("errorGeneric");
        if (res.status === 429) {
          msg = t("errorApiLimit");
        } else if (res.status === 413) {
          msg = t("errorPdfSize");
        } else if (detail.includes("password")) {
          msg = t("errorPdfPassword");
        } else if (detail.includes("not a valid pdf") || detail.includes("pdf file only")) {
          msg = t("errorPdfType");
        }
        throw new Error(msg);
      }

      if (data.chat_id) {
        saveChatId(data.chat_id);
      }

      if (isReplace && data.replaced && data.bot_message) {
        const botIdx = state.messages.findIndex((m) => m.id === replaceOpts.replaceBotId);
        if (botIdx !== -1) {
          state.messages[botIdx] = data.bot_message;
        }
      } else {
        if (tempUserId) {
          state.messages = state.messages.filter((m) => m.id !== tempUserId);
        }
        state.messages.push({
          ...data.user_message,
          rawText,
          pdfAction: action,
          pdfObj,
        });
        state.messages.push(data.bot_message);
      }
      refreshChatsList();
    } catch (err) {
      if (mySeq !== state.requestSeq) {
        return;
      }
      if (err && err.name === "AbortError") {
        if (tempUserId) {
          state.messages = state.messages.filter((m) => m.id !== tempUserId);
        }
        showError(t("stoppedMessage"), {
          type: "pdf",
          pdf: pdfObj,
          pdfAction: action,
          text: trimmed,
          replaceOpts: isReplace ? replaceOpts : null,
        });
        return;
      }

      if (tempUserId) {
        state.messages = state.messages.filter((m) => m.id !== tempUserId);
      }
      showError(err && err.message ? err.message : t("errorGeneric"), {
        type: "pdf",
        pdf: pdfObj,
        pdfAction: action,
        text: trimmed,
        replaceOpts: isReplace ? replaceOpts : null,
      });
    } finally {
      if (state.activeAbortController === controller) {
        state.activeAbortController = null;
      }
      setThinking(false);
      renderMessages();
      scrollToBottom();
    }
  }

  function clearPendingPhoto(revoke = true) {
    if (state.pendingPhoto && revoke && state.pendingPhoto.previewUrl) {
      URL.revokeObjectURL(state.pendingPhoto.previewUrl);
    }
    state.pendingPhoto = null;
    el.photoPreviewCard.classList.add("hidden");
    el.photoPreviewImg.removeAttribute("src");
    el.photoPreviewSize.textContent = "";
    el.imageUploadInput.value = "";
    el.mobileCameraInput.value = "";
  }

  function attachPhotoFile(file) {
    if (!file) return;
    const type = (file.type || "").toLowerCase() === "image/jpg"
      ? "image/jpeg"
      : (file.type || "").toLowerCase();

    if (!ALLOWED_IMAGE_TYPES.includes(type)) {
      showError(t("errorImageType"), null);
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      showError(t("errorImageSize"), null);
      return;
    }

    clearPendingPhoto(true);
    clearPendingPdf();
    hideError();

    const previewUrl = URL.createObjectURL(file);
    state.pendingPhoto = {
      file,
      previewUrl,
      sizeLabel: formatFileSize(file.size),
    };
    el.photoPreviewImg.src = previewUrl;
    el.photoPreviewSize.textContent = state.pendingPhoto.sizeLabel;
    el.photoPreviewCard.classList.remove("hidden");
    el.photoPreviewCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function resizeImageIfNeeded(file, maxDim = 1280, quality = 0.85) {
    return new Promise((resolve) => {
      if (!file || typeof document === "undefined") {
        resolve(file);
        return;
      }
      const img = new Image();
      const objUrl = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(objUrl);
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        const needsResize = w > maxDim || h > maxDim || file.size > 600 * 1024;
        if (!needsResize || !w || !h) {
          resolve(file);
          return;
        }
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const targetW = Math.max(1, Math.round(w * scale));
        const targetH = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(file);
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const outType = file.type === "image/webp" ? "image/webp" : "image/jpeg";
        const ext = outType === "image/webp" ? ".webp" : ".jpg";
        const baseName = (file.name || "photo").replace(/\.[^.]+$/, "");
        canvas.toBlob(
          (blob) => {
            if (!blob || blob.size >= file.size) {
              resolve(file);
              return;
            }
            resolve(new File([blob], `${baseName}${ext}`, { type: outType }));
          },
          outType,
          quality
        );
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        resolve(file);
      };
      img.src = objUrl;
    });
  }

  async function askPhotoQuestion(photoObj, optionalText, replaceOpts = null) {
    if (!photoObj || !photoObj.file || state.isThinking) return;

    window.VoiceHelper.stopSpeaking();
    state.speakingMessageId = null;
    hideError();
    el.voiceReviewBox.classList.add("hidden");

    const trimmed = (optionalText || "").trim();
    const displayText = trimmed || `📷 ${t("photoLabel")}`;
    const thumbUrl = photoObj.previewUrl;
    const isReplace = Boolean(replaceOpts && replaceOpts.replaceBotId);

    // Keep preview URL alive for the message bubble and Retry (do not revoke)
    clearPendingPhoto(false);
    el.questionInput.value = "";
    state.lastPhotoMeta = { photoObj, text: trimmed };

    const tempUserId = isReplace ? null : `u_${Date.now()}`;
    if (!isReplace) {
      state.messages.push({
        id: tempUserId,
        role: "user",
        content: displayText,
        rawText: trimmed,
        imagePreviewUrl: thumbUrl,
        imageFile: photoObj.file,
        photoObj,
      });
    }

    const controller = new AbortController();
    const mySeq = ++state.requestSeq;
    state.activeAbortController = controller;

    renderMessages();
    setThinking(true);

    try {
      const optimizedImage = await resizeImageIfNeeded(photoObj.file);
      if (mySeq !== state.requestSeq || controller.signal.aborted) return;
      const formData = new FormData();
      formData.append("image", optimizedImage);
      formData.append("message", trimmed);
      formData.append("lang", state.lang);
      if (state.chatId) {
        formData.append("chat_id", state.chatId);
      }
      if (isReplace) {
        formData.append("replace_bot_id", replaceOpts.replaceBotId);
        if (replaceOpts.replaceUserId) {
          formData.append("replace_user_id", replaceOpts.replaceUserId);
        }
      }

      const res = await fetch("/api/chat-image", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });

      // Ignore stale or cancelled responses
      if (mySeq !== state.requestSeq || controller.signal.aborted) {
        return;
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = res.status === 429 ? t("errorApiLimit") : (data.detail || t("errorGeneric"));
        throw new Error(msg);
      }

      if (data.chat_id) {
        saveChatId(data.chat_id);
      }

      if (isReplace && data.replaced && data.bot_message) {
        const botIdx = state.messages.findIndex((m) => m.id === replaceOpts.replaceBotId);
        if (botIdx !== -1) {
          state.messages[botIdx] = data.bot_message;
        }
      } else {
        if (tempUserId) {
          state.messages = state.messages.filter((m) => m.id !== tempUserId);
        }
        state.messages.push({
          ...data.user_message,
          rawText: trimmed,
          imagePreviewUrl: thumbUrl,
          imageFile: photoObj.file,
          photoObj,
        });
        state.messages.push(data.bot_message);
      }
      refreshChatsList();
    } catch (err) {
      if (mySeq !== state.requestSeq) {
        // Silently cancelled (e.g., New chat or superseded request)
        return;
      }
      if (err && err.name === "AbortError") {
        if (tempUserId) {
          state.messages = state.messages.filter((m) => m.id !== tempUserId);
        }
        if (!isReplace) {
          state.pendingPhoto = photoObj;
          el.photoPreviewImg.src = photoObj.previewUrl;
          el.photoPreviewSize.textContent = photoObj.sizeLabel;
          el.photoPreviewCard.classList.remove("hidden");
        }
        showError(t("stoppedMessage"), {
          type: "photo",
          photo: photoObj,
          text: trimmed,
          replaceOpts: isReplace ? replaceOpts : null,
        });
        return;
      }

      if (tempUserId) {
        state.messages = state.messages.filter((m) => m.id !== tempUserId);
      }
      if (!isReplace) {
        // Restore photo preview so user can retry easily
        state.pendingPhoto = photoObj;
        el.photoPreviewImg.src = photoObj.previewUrl;
        el.photoPreviewSize.textContent = photoObj.sizeLabel;
        el.photoPreviewCard.classList.remove("hidden");
      }
      showError(err && err.message ? err.message : t("errorGeneric"), {
        type: "photo",
        photo: photoObj,
        text: trimmed,
        replaceOpts: isReplace ? replaceOpts : null,
      });
    } finally {
      if (state.activeAbortController === controller) {
        state.activeAbortController = null;
      }
      setThinking(false);
      renderMessages();
      scrollToBottom();
    }
  }

  function showNotice(text) {
    el.voiceNoticeText.textContent = text;
    el.voiceNoticeBanner.classList.remove("hidden");
    el.voiceNoticeBanner.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function hideNotice() {
    el.voiceNoticeBanner.classList.add("hidden");
  }

  function readAnswerAloud(msg) {
    if (!msg || !msg.content) return;
    if (!window.VoiceHelper.supportsTTS()) {
      showNotice(t("ttsNotSupported"));
      return;
    }

    hideNotice();
    state.speakingMessageId = msg.id;
    renderMessages();

    const result = window.VoiceHelper.speakText(
      msg.content,
      state.lang,
      () => {
        if (state.speakingMessageId === msg.id) {
          state.speakingMessageId = null;
          renderMessages();
        }
      },
      (status) => {
        if (status === "no_tamil_voice") {
          showNotice(t("noTamilVoice"));
        } else if (status === "unsupported") {
          showNotice(t("ttsNotSupported"));
        }
      }
    );

    if (!result || !result.ok) {
      state.speakingMessageId = null;
      renderMessages();
    }
  }

  function openToolsSheet() {
    el.toolsSheetBackdrop.classList.remove("hidden");
    el.toolsBtn.setAttribute("aria-expanded", "true");
    el.closeToolsSheetBtn.focus();
  }

  function closeToolsSheet() {
    el.toolsSheetBackdrop.classList.add("hidden");
    el.toolsBtn.setAttribute("aria-expanded", "false");
  }

  function stopCameraStream() {
    if (state.cameraStream) {
      state.cameraStream.getTracks().forEach((track) => track.stop());
      state.cameraStream = null;
    }
    el.cameraVideo.srcObject = null;
  }

  function closeCameraModal() {
    stopCameraStream();
    el.cameraModal.classList.add("hidden");
    el.capturePhotoBtn.disabled = true;
  }

  async function startCameraStream(facingMode) {
    stopCameraStream();
    el.cameraErrorBox.classList.add("hidden");
    el.cameraVideoWrap.classList.remove("hidden");
    el.cameraActions.classList.remove("hidden");
    el.cameraLoading.classList.remove("hidden");
    el.capturePhotoBtn.disabled = true;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1280 },
          height: { ideal: 960 },
        },
        audio: false,
      });
      state.cameraStream = stream;
      el.cameraVideo.srcObject = stream;
      await el.cameraVideo.play().catch(() => {});
      el.cameraLoading.classList.add("hidden");
      el.capturePhotoBtn.disabled = false;

      // Show switch camera button if device has more than one video input
      if (navigator.mediaDevices.enumerateDevices) {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoInputs = devices.filter((d) => d.kind === "videoinput");
        el.switchCameraBtn.classList.toggle("hidden", videoInputs.length < 2);
      }
    } catch (_err) {
      el.cameraLoading.classList.add("hidden");
      el.cameraVideoWrap.classList.add("hidden");
      el.cameraActions.classList.add("hidden");
      el.cameraErrorBox.classList.remove("hidden");
    }
  }

  async function openTakePhoto(target = "chat") {
    state.cameraTarget = target;
    closeToolsSheet();
    window.VoiceHelper.stopSpeaking();
    window.VoiceHelper.stopListening();

    // Open live webcam modal whenever getUserMedia is available (works on laptop & mobile!)
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      el.cameraModal.classList.remove("hidden");
      await startCameraStream(state.cameraFacingMode);
      return;
    }

    // Fallback for browsers without getUserMedia (e.g., older/non-HTTPS mobile browsers)
    if (target === "maths") {
      el.mathsPhotoInput.click();
    } else {
      el.mobileCameraInput.click();
    }
  }

  function captureFromCamera() {
    const video = el.cameraVideo;
    if (!video || !video.videoWidth || !video.videoHeight) return;

    const canvas = el.cameraCanvas;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    canvas.toBlob(
      (blob) => {
        if (!blob) {
          showError(t("errorGeneric"), null);
          closeCameraModal();
          return;
        }
        const file = new File([blob], `photo_${Date.now()}.jpg`, {
          type: "image/jpeg",
        });
        const target = state.cameraTarget;
        closeCameraModal();
        if (target === "maths") {
          attachMathsPhoto(file);
        } else {
          attachPhotoFile(file);
        }
      },
      "image/jpeg",
      0.9
    );
  }

  function formatChatDate(isoString) {
    if (!isoString) return "";
    try {
      const dt = new Date(isoString);
      if (Number.isNaN(dt.getTime())) return "";
      const locale = state.lang === "ta" ? "ta-IN" : "en-IN";
      return dt.toLocaleString(locale, {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
    } catch (_err) {
      return "";
    }
  }

  function renderChatsList() {
    el.chatsList.innerHTML = "";
    const list = state.chatsList || [];
    el.chatsEmptyState.classList.toggle("hidden", list.length > 0);
    el.drawerDeleteAllBtn.disabled = list.length === 0;

    list.forEach((chat) => {
      const card = document.createElement("div");
      const isActive = chat.id === state.chatId;
      card.className = `chat-item${isActive ? " active" : ""}`;

      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "chat-item-open-btn";

      const titleRow = document.createElement("div");
      titleRow.className = "chat-item-title-row";

      const titleSpan = document.createElement("span");
      titleSpan.className = "chat-item-title";
      titleSpan.textContent = chat.title || t("newChat");
      titleRow.appendChild(titleSpan);

      if (isActive) {
        const badge = document.createElement("span");
        badge.className = "chat-item-badge";
        badge.textContent = t("activeChatBadge");
        titleRow.appendChild(badge);
      }

      const dateSpan = document.createElement("span");
      dateSpan.className = "chat-item-date";
      dateSpan.textContent = formatChatDate(chat.updated_at || chat.created_at);

      openBtn.appendChild(titleRow);
      openBtn.appendChild(dateSpan);
      openBtn.addEventListener("click", () => {
        openChatById(chat.id);
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "action-btn btn-danger-outline chat-item-delete-btn";
      delBtn.innerHTML = `
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="3 6 5 6 21 6"/>
          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
        </svg>
        <span>${t("deleteChat")}</span>
      `;
      delBtn.addEventListener("click", () => {
        openConfirmDeleteOne(chat.id);
      });

      card.appendChild(openBtn);
      card.appendChild(delBtn);
      el.chatsList.appendChild(card);
    });
  }

  async function refreshChatsList() {
    if (!USE_BACKEND) return;
    el.chatsLoadingState.classList.remove("hidden");
    el.chatsEmptyState.classList.add("hidden");
    el.chatsList.innerHTML = "";
    try {
      const res = await fetch("/api/chats", { credentials: "same-origin" });
      if (!res.ok) return;
      const data = await res.json();
      state.chatsList = Array.isArray(data.chats) ? data.chats : [];
    } catch (_err) {
      state.chatsList = [];
    } finally {
      el.chatsLoadingState.classList.add("hidden");
      renderChatsList();
    }
  }

  function openChatsDrawer() {
    closeToolsSheet();
    el.chatsDrawerBackdrop.classList.remove("hidden");
    el.menuBtn.setAttribute("aria-expanded", "true");
    el.closeChatsDrawerBtn.focus();
    refreshChatsList();
  }

  function closeChatsDrawer() {
    el.chatsDrawerBackdrop.classList.add("hidden");
    el.menuBtn.setAttribute("aria-expanded", "false");
  }

  async function openChatById(chatId) {
    if (!chatId) return;
    stopActiveRequest(true);
    closeChatsDrawer();
    closeCameraModal();
    clearPendingPhoto(true);
    clearPendingPdf();
    window.VoiceHelper.stopSpeaking();
    window.VoiceHelper.stopListening();
    state.speakingMessageId = null;
    state.lastPhotoMeta = null;
    hideError();

    try {
      const res = await fetch(`/api/history?chat_id=${encodeURIComponent(chatId)}`, {
        credentials: "same-origin",
      });
      if (!res.ok) {
        if (res.status === 404 || res.status === 403) {
          saveChatId(null);
          state.messages = [];
          renderMessages();
        }
        return;
      }
      const data = await res.json();
      saveChatId(data.chat_id || chatId);
      state.messages = Array.isArray(data.messages) ? data.messages : [];
      renderMessages();
      scrollToBottom();
    } catch (_err) {
      showError(t("errorGeneric"), null);
    }
  }

  function openConfirmDeleteOne(chatId) {
    state.pendingDeleteChatId = chatId;
    el.confirmTitle.textContent = t("confirmDeleteOneTitle");
    el.confirmMessage.textContent = t("confirmDeleteOneMessage");
    el.confirmModal.classList.remove("hidden");
  }

  function openConfirmDeleteAll() {
    state.pendingDeleteChatId = null;
    el.confirmTitle.textContent = t("confirmTitle");
    el.confirmMessage.textContent = t("confirmMessage");
    el.confirmModal.classList.remove("hidden");
  }

  async function deleteSingleChat(chatId) {
    if (!chatId) return;
    try {
      const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      if (!res.ok && res.status !== 404) {
        showError(t("errorGeneric"), null);
        return;
      }
    } catch (_err) {
      showError(t("errorGeneric"), null);
      return;
    }

    state.chatsList = (state.chatsList || []).filter((c) => c.id !== chatId);
    renderChatsList();

    if (state.chatId === chatId) {
      saveChatId(null);
      await startNewChat();
    }
  }

  function showMathsView(viewName) {
    el.mathsInputView.classList.toggle("hidden", viewName !== "input");
    el.mathsLoadingView.classList.toggle("hidden", viewName !== "loading");
    el.mathsErrorView.classList.toggle("hidden", viewName !== "error");
    el.mathsStepView.classList.toggle("hidden", viewName !== "step");
    el.mathsFinalView.classList.toggle("hidden", viewName !== "final");
  }

  function showMathsInputError(msg) {
    if (!msg) {
      el.mathsInputError.classList.add("hidden");
      el.mathsInputError.textContent = "";
      return;
    }
    el.mathsInputError.textContent = msg;
    el.mathsInputError.classList.remove("hidden");
  }

  function clearMathsPhoto() {
    if (state.maths.photoObj && state.maths.photoObj.previewUrl) {
      URL.revokeObjectURL(state.maths.photoObj.previewUrl);
    }
    state.maths.photoObj = null;
    el.mathsPhotoPreview.classList.add("hidden");
    el.mathsPhotoImg.removeAttribute("src");
    el.mathsPhotoSize.textContent = "";
    el.mathsPhotoInput.value = "";
  }

  function attachMathsPhoto(file) {
    if (!file) return;
    const type = (file.type || "").toLowerCase() === "image/jpg"
      ? "image/jpeg"
      : (file.type || "").toLowerCase();
    if (!ALLOWED_IMAGE_TYPES.includes(type)) {
      showMathsInputError(t("errorImageType"));
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      showMathsInputError(t("errorImageSize"));
      return;
    }
    clearMathsPhoto();
    showMathsInputError("");
    const previewUrl = URL.createObjectURL(file);
    state.maths.photoObj = {
      file,
      previewUrl,
      sizeLabel: formatFileSize(file.size),
    };
    el.mathsPhotoImg.src = previewUrl;
    el.mathsPhotoSize.textContent = state.maths.photoObj.sizeLabel;
    el.mathsPhotoPreview.classList.remove("hidden");
  }

  function stopMathsVoiceAndSpeech() {
    if (state.maths.isListening) {
      window.VoiceHelper.stopListening();
      state.maths.isListening = false;
      el.mathsMicBtn.classList.remove("listening");
      el.mathsMicLabel.textContent = t("mathsSpeak");
    }
    if (state.maths.speaking) {
      window.VoiceHelper.stopSpeaking();
      state.maths.speaking = false;
      el.mathsListenLabel.textContent = t("listen");
      el.mathsFinalListenLabel.textContent = t("listen");
    }
  }

  function cancelMathsRequest() {
    if (state.maths.abortController) {
      const ctrl = state.maths.abortController;
      state.maths.abortController = null;
      try {
        ctrl.abort();
      } catch (_err) {
        // Ignore abort errors
      }
    }
  }

  function openMathsModal() {
    closeToolsSheet();
    window.VoiceHelper.stopSpeaking();
    showMathsInputError("");
    el.mathsModal.classList.remove("hidden");
    if (state.maths.solution) {
      renderMathsStep();
    } else {
      showMathsView("input");
    }
  }

  function closeMathsModal() {
    cancelMathsRequest();
    stopMathsVoiceAndSpeech();
    el.mathsModal.classList.add("hidden");
  }

  function speakMathsText(text, btnLabelEl) {
    if (!text) return;
    if (!window.VoiceHelper.supportsTTS()) {
      showNotice(t("ttsNotSupported"));
      return;
    }
    window.VoiceHelper.stopSpeaking();
    state.maths.speaking = true;
    btnLabelEl.textContent = t("speaking");
    const res = window.VoiceHelper.speakText(
      text,
      state.lang,
      () => {
        state.maths.speaking = false;
        el.mathsListenLabel.textContent = t("listen");
        el.mathsFinalListenLabel.textContent = t("listen");
      },
      (status) => {
        if (status === "no_tamil_voice") {
          showNotice(t("noTamilVoice"));
        } else if (status === "unsupported") {
          showNotice(t("ttsNotSupported"));
        }
      }
    );
    if (!res || !res.ok) {
      state.maths.speaking = false;
      btnLabelEl.textContent = t("listen");
    }
  }

  function renderMathsStep() {
    const sol = state.maths.solution;
    if (!sol || !Array.isArray(sol.steps) || sol.steps.length === 0) return;

    const total = sol.steps.length;
    const idx = Math.min(Math.max(0, state.maths.stepIndex), total - 1);
    state.maths.stepIndex = idx;
    const step = sol.steps[idx];

    el.mathsStepCounter.textContent = t("mathsStepOf")
      .replace("{cur}", String(idx + 1))
      .replace("{total}", String(total));
    el.mathsProgressFill.style.width = `${Math.round(((idx + 1) / total) * 100)}%`;
    el.mathsVerifiedBadge.classList.toggle("hidden", !sol.verified_by_code);
    el.mathsProblemBox.textContent = sol.problem;
    el.mathsWorkingText.textContent = step.working;
    el.mathsExplanationText.textContent = step.explanation;
    el.mathsBackBtn.disabled = idx === 0;
    el.mathsNextLabel.textContent = idx + 1 >= total ? t("mathsSeeAnswer") : t("mathsNext");
    el.mathsListenLabel.textContent = t("listen");
    showMathsView("step");
  }

  function renderMathsFinal() {
    const sol = state.maths.solution;
    if (!sol) return;
    stopMathsVoiceAndSpeech();
    el.mathsFinalValue.textContent = sol.final_answer;
    el.mathsPracticeText.textContent = sol.similar_sum || "";
    el.mathsFinalCopyLabel.textContent = t("copy");
    showMathsView("final");
  }

  async function solveMathsProblem() {
    const problemText = el.mathsProblemInput.value.trim();
    const photoObj = state.maths.photoObj;
    if (!problemText && (!photoObj || !photoObj.file)) {
      showMathsInputError(t("mathsEmptyError"));
      return;
    }

    showMathsInputError("");
    stopMathsVoiceAndSpeech();
    cancelMathsRequest();

    const controller = new AbortController();
    state.maths.abortController = controller;
    showMathsView("loading");

    try {
      const formData = new FormData();
      formData.append("problem", problemText);
      formData.append("lang", state.lang);
      if (state.chatId) {
        formData.append("chat_id", state.chatId);
      }
      if (photoObj && photoObj.file) {
        const optimizedMathsImage = await resizeImageIfNeeded(photoObj.file);
        if (controller.signal.aborted) return;
        formData.append("image", optimizedMathsImage);
      }

      const res = await fetch("/api/maths-steps", {
        method: "POST",
        credentials: "same-origin",
        body: formData,
        signal: controller.signal,
      });

      if (controller.signal.aborted) return;

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = res.status === 429 ? t("errorApiLimit") : (data.detail || t("mathsSolveError"));
        throw new Error(msg);
      }

      if (!Array.isArray(data.steps) || data.steps.length === 0) {
        throw new Error(t("mathsSolveError"));
      }

      state.maths.solution = data;
      state.maths.stepIndex = 0;
      renderMathsStep();
    } catch (err) {
      if (err && err.name === "AbortError") {
        showMathsView("input");
        return;
      }
      el.mathsErrorText.textContent = (err && err.message) || t("mathsSolveError");
      showMathsView("error");
    } finally {
      if (state.maths.abortController === controller) {
        state.maths.abortController = null;
      }
    }
  }

  function toggleMathsMic() {
    if (!window.VoiceHelper.supportsSTT()) {
      showMathsInputError(t("voiceNotSupported"));
      return;
    }
    if (state.maths.isListening) {
      window.VoiceHelper.stopListening();
      return;
    }
    showMathsInputError("");
    state.maths.isListening = true;
    el.mathsMicBtn.classList.add("listening");
    el.mathsMicLabel.textContent = t("mathsListening");

    window.VoiceHelper.startListening({
      lang: state.lang,
      onResult: (text) => {
        el.mathsProblemInput.value = text;
      },
      onError: (err) => {
        state.maths.isListening = false;
        el.mathsMicBtn.classList.remove("listening");
        el.mathsMicLabel.textContent = t("mathsSpeak");
        if (err === "unsupported") {
          showMathsInputError(t("voiceNotSupported"));
        } else {
          showMathsInputError(t("voiceError"));
        }
      },
      onEnd: () => {
        state.maths.isListening = false;
        el.mathsMicBtn.classList.remove("listening");
        el.mathsMicLabel.textContent = t("mathsSpeak");
      },
    });
  }

  async function startNewChat() {
    stopActiveRequest(true);
    closeMathsModal();
    closeChatsDrawer();
    window.VoiceHelper.stopSpeaking();
    window.VoiceHelper.stopListening();
    closeCameraModal();
    closeToolsSheet();
    clearPendingPhoto(true);
    clearPendingPdf();
    state.lastPhotoMeta = null;
    state.speakingMessageId = null;
    state.isListening = false;
    state.messages = [];
    hideError();
    el.listeningPanel.classList.add("hidden");
    el.voiceReviewBox.classList.add("hidden");
    el.micBtn.classList.remove("listening");
    el.micBtn.setAttribute("aria-pressed", "false");
    el.micBtn.setAttribute("aria-label", t("speakBtn"));
    el.micBtn.setAttribute("title", t("speakBtn"));
    el.micLabel.textContent = t("speakBtn");

    // Keep old chats saved; clear active chatId so the next message starts a brand new chat
    // without cluttering "My chats" with empty unused conversations.
    saveChatId(null);

    showHomeView();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function deleteAllHistory() {
    if (USE_BACKEND) {
      try {
        await fetch("/api/history", { method: "DELETE" });
      } catch (_err) {
        showError(t("errorGeneric"), null);
        return;
      }
    }
    saveChatId(null);
    await startNewChat();
  }

  function handleVoiceToggle() {
    if (!window.VoiceHelper.supportsSTT()) {
      el.voiceNoticeBanner.classList.remove("hidden");
      return;
    }

    if (state.isListening) {
      window.VoiceHelper.stopListening();
      return;
    }

    state.isListening = true;
    el.micBtn.classList.add("listening");
    el.micBtn.setAttribute("aria-pressed", "true");
    el.micBtn.setAttribute("aria-label", t("listeningBtn"));
    el.micBtn.setAttribute("title", t("listeningBtn"));
    el.micLabel.textContent = t("listeningBtn");
    el.listeningPanel.classList.remove("hidden");
    el.voiceReviewBox.classList.add("hidden");
    el.voiceReviewText.value = "";
    hideError();

    window.VoiceHelper.startListening({
      lang: state.lang,
      onResult: (text) => {
        el.voiceReviewText.value = text;
        if (text) {
          el.voiceReviewBox.classList.remove("hidden");
        }
      },
      onError: (err) => {
        state.isListening = false;
        el.micBtn.classList.remove("listening");
        el.micBtn.setAttribute("aria-pressed", "false");
        el.micBtn.setAttribute("aria-label", t("speakBtn"));
        el.micBtn.setAttribute("title", t("speakBtn"));
        el.micLabel.textContent = t("speakBtn");
        el.listeningPanel.classList.add("hidden");
        if (err === "unsupported") {
          el.voiceNoticeBanner.classList.remove("hidden");
        } else {
          showError(t("voiceError"), null);
        }
      },
      onEnd: () => {
        state.isListening = false;
        el.micBtn.classList.remove("listening");
        el.micBtn.setAttribute("aria-pressed", "false");
        el.micBtn.setAttribute("aria-label", t("speakBtn"));
        el.micBtn.setAttribute("title", t("speakBtn"));
        el.micLabel.textContent = t("speakBtn");
        el.listeningPanel.classList.add("hidden");
        if (el.voiceReviewText.value.trim()) {
          el.voiceReviewBox.classList.remove("hidden");
          el.voiceReviewText.focus();
        }
      },
    });
  }

  // Event Listeners
  el.brandHomeBtn.addEventListener("click", () => {
    startNewChat();
  });
  el.brandHomeBtn.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      startNewChat();
    }
  });

  const SUN_SVG = `
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="12" cy="12" r="5"/>
      <line x1="12" y1="1" x2="12" y2="3"/>
      <line x1="12" y1="21" x2="12" y2="23"/>
      <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/>
      <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>
      <line x1="1" y1="12" x2="3" y2="12"/>
      <line x1="21" y1="12" x2="23" y2="12"/>
      <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/>
      <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>
    </svg>`;

  const MOON_SVG = `
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
    </svg>`;

  function applyTheme(theme, persist = false) {
    const next = theme === "dark" ? "dark" : "light";
    state.theme = next;
    document.documentElement.setAttribute("data-theme", next);
    if (persist) {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    }
    const isDark = next === "dark";
    el.themeToggleIcon.innerHTML = isDark ? SUN_SVG : MOON_SVG;
    if (el.authThemeToggleIcon) {
      el.authThemeToggleIcon.innerHTML = isDark ? SUN_SVG : MOON_SVG;
    }
    el.themeToggleLabel.textContent = isDark ? t("themeLight") : t("themeDark");
    el.themeToggleBtn.setAttribute("aria-pressed", String(isDark));
    el.themeToggleBtn.setAttribute("aria-label", isDark ? t("themeToLight") : t("themeToDark"));
    el.themeToggleBtn.setAttribute("title", isDark ? t("themeToLight") : t("themeToDark"));
  }

  el.themeToggleBtn.addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark", true);
  });

  // Follow device setting changes only if the user hasn't picked a manual choice yet
  if (window.matchMedia) {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onSystemChange = (e) => {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved !== "dark" && saved !== "light") {
        applyTheme(e.matches ? "dark" : "light", false);
      }
    };
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onSystemChange);
    } else if (typeof mq.addListener === "function") {
      mq.addListener(onSystemChange);
    }
  }

  el.menuBtn.addEventListener("click", openChatsDrawer);
  el.closeChatsDrawerBtn.addEventListener("click", closeChatsDrawer);
  el.drawerNewChatBtn.addEventListener("click", startNewChat);
  el.drawerDeleteAllBtn.addEventListener("click", () => {
    closeChatsDrawer();
    openConfirmDeleteAll();
  });
  el.chatsDrawerBackdrop.addEventListener("click", (e) => {
    if (e.target === el.chatsDrawerBackdrop) {
      closeChatsDrawer();
    }
  });

  el.cancelDeleteBtn.addEventListener("click", () => {
    state.pendingDeleteChatId = null;
    el.confirmModal.classList.add("hidden");
  });

  el.confirmDeleteBtn.addEventListener("click", () => {
    const targetId = state.pendingDeleteChatId;
    state.pendingDeleteChatId = null;
    el.confirmModal.classList.add("hidden");
    if (targetId) {
      deleteSingleChat(targetId);
    } else {
      deleteAllHistory();
    }
  });

  el.confirmModal.addEventListener("click", (e) => {
    if (e.target === el.confirmModal) {
      el.confirmModal.classList.add("hidden");
    }
  });

  el.langBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.lang = btn.dataset.lang === "ta" ? "ta" : "en";
      localStorage.setItem(LANG_STORAGE_KEY, state.lang);
      applyLanguage();
    });
  });

  el.chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (state.pendingPdf) {
      const q = el.questionInput.value.trim();
      if (q) {
        askPdfQuestion(state.pendingPdf, "question", q);
      } else {
        askPdfQuestion(state.pendingPdf, "summary", "");
      }
    } else if (state.pendingPhoto) {
      askPhotoQuestion(state.pendingPhoto, el.questionInput.value);
    } else {
      askQuestion(el.questionInput.value, "normal");
    }
  });

  // Tools Menu & Photo Question listeners
  el.toolsBtn.addEventListener("click", () => {
    if (el.toolsSheetBackdrop.classList.contains("hidden")) {
      openToolsSheet();
    } else {
      closeToolsSheet();
    }
  });

  el.closeToolsSheetBtn.addEventListener("click", closeToolsSheet);
  el.toolsSheetBackdrop.addEventListener("click", (e) => {
    if (e.target === el.toolsSheetBackdrop) {
      closeToolsSheet();
    }
  });

  el.toolTakePhotoBtn.addEventListener("click", () => openTakePhoto("chat"));
  el.toolUploadPhotoBtn.addEventListener("click", () => {
    closeToolsSheet();
    el.imageUploadInput.click();
  });

  el.toolPdfBtn.addEventListener("click", () => {
    closeToolsSheet();
    el.pdfUploadInput.click();
  });
  el.pdfUploadInput.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) attachPdfFile(file);
  });
  el.removePdfBtn.addEventListener("click", clearPendingPdf);
  el.pdfSummaryBtn.addEventListener("click", () => {
    if (state.pendingPdf) askPdfQuestion(state.pendingPdf, "summary", "");
  });
  el.pdfQuestionsBtn.addEventListener("click", () => {
    if (state.pendingPdf) askPdfQuestion(state.pendingPdf, "important_questions", "");
  });
  el.pdfSimpleBtn.addEventListener("click", () => {
    if (state.pendingPdf) askPdfQuestion(state.pendingPdf, "simpler", "");
  });
  el.sendPdfBtn.addEventListener("click", () => {
    if (!state.pendingPdf) return;
    const q = el.questionInput.value.trim();
    if (q) {
      askPdfQuestion(state.pendingPdf, "question", q);
    } else {
      askPdfQuestion(state.pendingPdf, "summary", "");
    }
  });

  // Step-by-step Maths listeners
  el.toolMathsBtn.addEventListener("click", openMathsModal);
  el.closeMathsBtn.addEventListener("click", closeMathsModal);
  el.mathsModal.addEventListener("click", (e) => {
    if (e.target === el.mathsModal) closeMathsModal();
  });
  el.mathsMicBtn.addEventListener("click", toggleMathsMic);
  el.mathsCameraBtn.addEventListener("click", () => openTakePhoto("maths"));
  el.mathsUploadBtn.addEventListener("click", () => el.mathsPhotoInput.click());
  el.mathsPhotoInput.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) attachMathsPhoto(file);
  });
  el.mathsRemovePhotoBtn.addEventListener("click", clearMathsPhoto);
  el.mathsSolveBtn.addEventListener("click", solveMathsProblem);
  el.mathsCancelBtn.addEventListener("click", () => {
    cancelMathsRequest();
    showMathsView("input");
  });
  el.mathsErrorBackBtn.addEventListener("click", () => showMathsView("input"));
  el.mathsRetryBtn.addEventListener("click", solveMathsProblem);
  el.mathsBackBtn.addEventListener("click", () => {
    stopMathsVoiceAndSpeech();
    if (state.maths.stepIndex > 0) {
      state.maths.stepIndex -= 1;
      renderMathsStep();
    }
  });
  el.mathsNextBtn.addEventListener("click", () => {
    stopMathsVoiceAndSpeech();
    const total = state.maths.solution ? state.maths.solution.steps.length : 0;
    if (state.maths.stepIndex + 1 >= total) {
      renderMathsFinal();
    } else {
      state.maths.stepIndex += 1;
      renderMathsStep();
    }
  });
  el.mathsListenBtn.addEventListener("click", () => {
    const sol = state.maths.solution;
    if (!sol) return;
    const step = sol.steps[state.maths.stepIndex];
    if (!step) return;
    speakMathsText(`${step.working}. ${step.explanation}`, el.mathsListenLabel);
  });
  el.mathsStopListenBtn.addEventListener("click", stopMathsVoiceAndSpeech);
  el.mathsFinalListenBtn.addEventListener("click", () => {
    const sol = state.maths.solution;
    if (!sol) return;
    speakMathsText(`${t("mathsFinalHeading")}: ${sol.final_answer}`, el.mathsFinalListenLabel);
  });
  el.mathsFinalCopyBtn.addEventListener("click", () => {
    const sol = state.maths.solution;
    if (!sol) return;
    const txt = `${sol.problem}\n\n${sol.steps.map((s, i) => `${i + 1}. ${s.working} — ${s.explanation}`).join("\n")}\n\n${t("mathsFinalHeading")}: ${sol.final_answer}`;
    const done = () => {
      el.mathsFinalCopyLabel.textContent = t("copied");
      setTimeout(() => {
        el.mathsFinalCopyLabel.textContent = t("copy");
      }, 2000);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(done).catch(() => {
        fallbackCopy(txt);
        done();
      });
    } else {
      fallbackCopy(txt);
      done();
    }
  });
  el.mathsReviewStepsBtn.addEventListener("click", () => {
    stopMathsVoiceAndSpeech();
    renderMathsStep();
  });
  el.mathsNewSumBtn.addEventListener("click", () => {
    stopMathsVoiceAndSpeech();
    state.maths.solution = null;
    state.maths.stepIndex = 0;
    clearMathsPhoto();
    el.mathsProblemInput.value = "";
    showMathsInputError("");
    showMathsView("input");
    el.mathsProblemInput.focus();
  });
  el.mathsPracticeBtn.addEventListener("click", () => {
    const sol = state.maths.solution;
    const similar = sol && sol.similar_sum ? sol.similar_sum : "";
    stopMathsVoiceAndSpeech();
    state.maths.solution = null;
    state.maths.stepIndex = 0;
    clearMathsPhoto();
    el.mathsProblemInput.value = similar;
    showMathsInputError("");
    showMathsView("input");
    el.mathsProblemInput.focus();
  });

  el.closeVoiceNoticeBtn.addEventListener("click", hideNotice);

  el.imageUploadInput.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) attachPhotoFile(file);
  });

  el.mobileCameraInput.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) attachPhotoFile(file);
  });

  el.removePhotoBtn.addEventListener("click", () => {
    clearPendingPhoto(true);
  });

  el.sendPhotoBtn.addEventListener("click", () => {
    if (state.pendingPhoto) {
      askPhotoQuestion(state.pendingPhoto, el.questionInput.value);
    }
  });

  // Webcam modal listeners
  el.closeCameraBtn.addEventListener("click", closeCameraModal);
  el.cameraModal.addEventListener("click", (e) => {
    if (e.target === el.cameraModal) {
      closeCameraModal();
    }
  });
  el.switchCameraBtn.addEventListener("click", () => {
    state.cameraFacingMode =
      state.cameraFacingMode === "environment" ? "user" : "environment";
    startCameraStream(state.cameraFacingMode);
  });
  el.capturePhotoBtn.addEventListener("click", captureFromCamera);
  el.cameraFallbackUploadBtn.addEventListener("click", () => {
    closeCameraModal();
    el.imageUploadInput.click();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!el.confirmModal.classList.contains("hidden")) {
        state.pendingDeleteChatId = null;
        el.confirmModal.classList.add("hidden");
      } else if (!el.chatsDrawerBackdrop.classList.contains("hidden")) {
        closeChatsDrawer();
      } else if (!el.cameraModal.classList.contains("hidden")) {
        closeCameraModal();
      } else if (!el.mathsModal.classList.contains("hidden")) {
        closeMathsModal();
      } else if (!el.toolsSheetBackdrop.classList.contains("hidden")) {
        closeToolsSheet();
      }
    }
  });

  el.micBtn.addEventListener("click", handleVoiceToggle);
  el.stopListeningBtn.addEventListener("click", () => {
    window.VoiceHelper.stopListening();
  });

  el.sendReviewBtn.addEventListener("click", () => {
    const text = el.voiceReviewText.value.trim();
    if (!text) return;
    if (state.pendingPdf) {
      askPdfQuestion(state.pendingPdf, "question", text);
    } else if (state.pendingPhoto) {
      askPhotoQuestion(state.pendingPhoto, text);
    } else {
      askQuestion(text, "normal");
    }
  });

  el.cancelReviewBtn.addEventListener("click", () => {
    el.voiceReviewText.value = "";
    el.voiceReviewBox.classList.add("hidden");
  });

  el.stopAnswerBtn.addEventListener("click", stopActiveRequest);

  el.retryBtn.addEventListener("click", () => {
    if (state.lastFailedRequest) {
      const req = state.lastFailedRequest;
      hideError();
      if (req.type === "pdf" && req.pdf) {
        askPdfQuestion(req.pdf, req.pdfAction || "summary", req.text || "", req.replaceOpts || null);
      } else if (req.type === "photo" && req.photo) {
        askPhotoQuestion(req.photo, req.text, req.replaceOpts || null);
      } else {
        askQuestion(req.text, req.mode || "normal", req.replaceOpts || null, req.targetText || null);
      }
    } else {
      hideError();
    }
  });

  // =====================================================================
  // Auth & Guest UI Helpers
  // =====================================================================

  function showAuthError(msg) {
    if (!msg) {
      el.authErrorBox.classList.add("hidden");
      el.authErrorBox.textContent = "";
      return;
    }
    el.authErrorBox.textContent = msg;
    el.authErrorBox.classList.remove("hidden");
  }

  function setAuthMode(mode) {
    state.auth.mode = mode === "signup" ? "signup" : "login";
    const isSignup = state.auth.mode === "signup";
    el.authTabLogin.classList.toggle("active", !isSignup);
    el.authTabLogin.setAttribute("aria-selected", String(!isSignup));
    el.authTabSignup.classList.toggle("active", isSignup);
    el.authTabSignup.setAttribute("aria-selected", String(isSignup));
    el.authNameField.classList.toggle("hidden", !isSignup);
    el.authPasswordInput.setAttribute("autocomplete", isSignup ? "new-password" : "current-password");
    el.authSubmitLabel.textContent = isSignup ? t("authSignup") : t("authLogin");
    showAuthError("");
  }

  function updateSidebarAccount() {
    if (!el.sidebarAccountName) return;
    if (state.auth.isGuest) {
      el.sidebarAccountName.textContent = t("guestLabel");
      const left = typeof state.auth.guestRemaining === "number" ? state.auth.guestRemaining : "";
      el.sidebarAccountSub.textContent = left !== ""
        ? t("guestRemaining").replace("{left}", String(left))
        : "";
      el.sidebarLoginBtn.classList.remove("hidden");
      el.sidebarLogoutBtn.classList.add("hidden");
    } else if (state.auth.user) {
      el.sidebarAccountName.textContent = state.auth.user.name || state.auth.user.email || "";
      el.sidebarAccountSub.textContent = state.auth.user.email || "";
      el.sidebarLoginBtn.classList.add("hidden");
      el.sidebarLogoutBtn.classList.remove("hidden");
    }
  }

  function showAuthScreen(allowBack = false) {
    el.authScreen.classList.remove("hidden");
    el.appShell.classList.add("hidden");
    el.authBackBtn.classList.toggle("hidden", !allowBack);
    showAuthError("");
  }

  function enterAppFromAuth(data, refreshData = true) {
    state.auth.authenticated = true;
    state.auth.isGuest = Boolean(data.is_guest);
    state.auth.user = data.user || null;
    state.auth.guestRemaining = typeof data.guest_remaining === "number" ? data.guest_remaining : null;

    el.authScreen.classList.add("hidden");
    el.appShell.classList.remove("hidden");
    updateSidebarAccount();

    if (data.moved_chats && data.moved_chats > 0) {
      showNotice(t("movedChatsNotice"));
    }

    if (refreshData) {
      saveChatId(null);
      state.messages = [];
      renderMessages();
      loadHistory().then(() => refreshChatsList());
    }
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    const email = el.authEmailInput.value.trim();
    const password = el.authPasswordInput.value;
    const name = el.authNameInput.value.trim();
    const isSignup = state.auth.mode === "signup";

    if (!email || !email.includes("@")) {
      showAuthError(t("authErrInvalidEmail"));
      return;
    }
    if (isSignup && password.length < 8) {
      showAuthError(t("authErrShortPassword"));
      return;
    }
    if (!password) {
      showAuthError(t("authErrGeneric"));
      return;
    }

    showAuthError("");
    el.authSubmitBtn.disabled = true;

    try {
      const endpoint = isSignup ? "/api/auth/signup" : "/api/auth/login";
      const body = isSignup ? { email, password, name } : { email, password };
      const res = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showAuthError(data.detail || t("authErrGeneric"));
        return;
      }
      el.authPasswordInput.value = "";
      enterAppFromAuth(data, true);
    } catch (_err) {
      showAuthError(t("authErrGeneric"));
    } finally {
      el.authSubmitBtn.disabled = false;
    }
  }

  async function handleContinueGuest() {
    showAuthError("");
    el.continueGuestBtn.disabled = true;
    try {
      const res = await fetch("/api/auth/guest", {
        method: "POST",
        credentials: "same-origin",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showAuthError(data.detail || t("authErrGeneric"));
        return;
      }
      enterAppFromAuth(data, true);
    } catch (_err) {
      showAuthError(t("authErrGeneric"));
    } finally {
      el.continueGuestBtn.disabled = false;
    }
  }

  async function handleLogout() {
    stopActiveRequest(true);
    closeChatsDrawer();
    closeMathsModal();
    closeCameraModal();
    window.VoiceHelper.stopSpeaking();
    try {
      await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
    } catch (_err) {}
    saveChatId(null);
    state.messages = [];
    state.chatsList = [];
    state.auth.authenticated = false;
    state.auth.isGuest = false;
    state.auth.user = null;
    state.auth.guestRemaining = null;
    renderChatsList();
    renderMessages();
    setAuthMode("login");
    showAuthScreen(false);
  }

  async function bootstrapAuth() {
    try {
      const res = await fetch("/api/auth/me", { credentials: "same-origin" });
      if (!res.ok) {
        showAuthScreen(false);
        return;
      }
      const data = await res.json();
      if (!data.authenticated) {
        showAuthScreen(false);
        return;
      }
      enterAppFromAuth(data, false);
      await loadHistory();
      await refreshChatsList();
    } catch (_err) {
      showAuthScreen(false);
    }
  }

  el.authThemeToggleBtn.addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark", true);
  });
  el.authTabLogin.addEventListener("click", () => setAuthMode("login"));
  el.authTabSignup.addEventListener("click", () => setAuthMode("signup"));
  el.authForm.addEventListener("submit", handleAuthSubmit);
  el.continueGuestBtn.addEventListener("click", handleContinueGuest);
  el.authBackBtn.addEventListener("click", () => {
    el.authScreen.classList.add("hidden");
    el.appShell.classList.remove("hidden");
  });
  el.sidebarLoginBtn.addEventListener("click", () => {
    closeChatsDrawer();
    setAuthMode("login");
    showAuthScreen(true);
  });
  el.sidebarLogoutBtn.addEventListener("click", handleLogout);

  // Detect STT availability at startup
  if (!window.VoiceHelper.supportsSTT()) {
    el.voiceNoticeBanner.classList.remove("hidden");
  }

  // Initial Render + Check Auth / Guest Session
  applyLanguage();
  bootstrapAuth();
})();

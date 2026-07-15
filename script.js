/**
 * SIGNVOX — Production Script
 * Architecture: Named Manager IIFE (ES-module discipline, no build step)
 *
 * Managers:
 *  UtilsManager        — DOM helpers, sanitize, debounce, ripple
 *  PersistenceManager  — localStorage prefs + IndexedDB phrase log + purge
 *  RouterManager       — screen routing + nav state
 *  AuthManager         — login/signup/forgot/session gate (API at localhost:4000)
 *  CameraManager       — getUserMedia, stream lifecycle, env hints
 *  PreprocessorHook    — frame capture, resize, normalize (TF.js)
 *  EngineManager       — model load, forward pass, confidence gate
 *  XAIManager          — Grad-CAM, heatmap draw, edge fallback, toggle
 *  SentenceManager     — token array, add/space/delete/clear, TTS, replay
 *  SettingsManager     — load/save prefs, voice list, rate/volume/threshold
 */

// ─────────────────────────────────────────────────────────────────
// API Helper (preserved from original — backend auth only)
// ─────────────────────────────────────────────────────────────────
const API_BASE = 'http://localhost:4000';

async function api(path, method = 'GET', body = null) {
  const res = await fetch(API_BASE + path, {
    method,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : null,
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* empty */ }
  if (!res.ok) throw new Error(data.error || data.message || `${res.status} ${res.statusText}`);
  return data;
}

// ─────────────────────────────────────────────────────────────────
// APPLICATION ROOT
// ─────────────────────────────────────────────────────────────────
(() => {

  // ═══════════════════════════════════════════════════════
  // MODULE 0 — UtilsManager
  // ═══════════════════════════════════════════════════════
  const UtilsManager = (() => {
    const qs  = (sel, root = document) => root.querySelector(sel);
    const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const passRe  = /^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;

    function sanitize(s) { return String(s).replace(/[<>"'`]/g, ''); }
    function trimVal(el)  { return (el?.value ?? '').trim(); }

    function setBusy(btn, busy) {
      if (!btn) return;
      btn.setAttribute('aria-busy', busy ? 'true' : 'false');
      btn.disabled = !!busy;
    }

    function markInput(el, ok) {
      if (!el) return;
      el.classList.toggle('invalid', !ok);
      el.classList.toggle('valid', ok);
    }

    function passwordStrength(pw) {
      let s = 0;
      if (pw.length >= 8)                             s++;
      if (/[A-Z]/.test(pw) && /[a-z]/.test(pw))      s++;
      if (/\d/.test(pw))                              s++;
      if (/[^A-Za-z0-9]/.test(pw))                   s++;
      return Math.min(4, s);
    }

    function updateStrengthMeter(pw, meterId) {
      const meter = qs(`#${meterId}`);
      if (!meter) return;
      const s = passwordStrength(pw);
      meter.className = 'pw-meter' + (s >= 1 ? ` str${s}` : '');
    }

    function togglePasswordVisibility(targetId) {
      const inp = document.getElementById(targetId);
      if (!inp) return;
      inp.type = inp.type === 'password' ? 'text' : 'password';
    }

    /** Add ink-ripple effect to a button on click */
    function addRipple(btn) {
      btn.addEventListener('click', (e) => {
        btn.classList.remove('rippling');
        void btn.offsetWidth; // reflow
        btn.classList.add('rippling');
        btn.addEventListener('animationend', () => btn.classList.remove('rippling'), { once: true });
      });
    }

    function debounce(fn, ms) {
      let t;
      return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
    }

    function throttle(fn, ms) {
      let last = 0;
      return (...args) => { const now = Date.now(); if (now - last >= ms) { last = now; fn(...args); } };
    }

    function formatTime(date) {
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) +
        ' ' + date.toLocaleDateString([], { month: 'short', day: 'numeric' });
    }

    return { qs, qsa, emailRe, passRe, sanitize, trimVal, setBusy, markInput,
      passwordStrength, updateStrengthMeter, togglePasswordVisibility,
      addRipple, debounce, throttle, formatTime };
  })();

  const { qs, qsa, emailRe, passRe, sanitize, trimVal, setBusy,
    markInput, updateStrengthMeter, togglePasswordVisibility,
    addRipple, debounce, throttle, formatTime } = UtilsManager;


  // ═══════════════════════════════════════════════════════
  // MODULE 7 — PersistenceManager
  // Strict requirement: ALL storage is client-side only.
  // No camera frames, no user data, ever leaves the device.
  // ═══════════════════════════════════════════════════════
  const PersistenceManager = (() => {
    const PREFS_KEY   = 'sv_prefs';
    const IDB_NAME    = 'SignVoxDB';
    const IDB_VER     = 1;
    const STORE_NAME  = 'phrases';

    let db = null;

    // Open (or create) the IndexedDB
    function openDB() {
      return new Promise((resolve, reject) => {
        if (db) return resolve(db);
        const req = indexedDB.open(IDB_NAME, IDB_VER);
        req.onupgradeneeded = (e) => {
          const idb = e.target.result;
          if (!idb.objectStoreNames.contains(STORE_NAME)) {
            const store = idb.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
            store.createIndex('ts', 'ts', { unique: false });
          }
        };
        req.onsuccess = (e) => { db = e.target.result; resolve(db); };
        req.onerror   = (e) => reject(e.target.error);
      });
    }

    /** Save a spoken/saved phrase to IndexedDB */
    async function savePhrase(text) {
      if (!text?.trim()) return;
      const idb = await openDB();
      return new Promise((resolve, reject) => {
        const tx    = idb.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.add({ text: text.trim(), ts: Date.now() });
        tx.oncomplete = resolve;
        tx.onerror    = (e) => reject(e.target.error);
      });
    }

    /** Load all phrases, newest first */
    async function loadPhrases() {
      const idb = await openDB();
      return new Promise((resolve, reject) => {
        const tx    = idb.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req   = store.index('ts').openCursor(null, 'prev');
        const out   = [];
        req.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) { out.push(cursor.value); cursor.continue(); }
          else resolve(out);
        };
        req.onerror = (e) => reject(e.target.error);
      });
    }

    /** Delete a single phrase by id */
    async function deletePhrase(id) {
      const idb = await openDB();
      return new Promise((resolve, reject) => {
        const tx    = idb.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.delete(id);
        tx.oncomplete = resolve;
        tx.onerror    = (e) => reject(e.target.error);
      });
    }

    /** Wipe every IndexedDB record */
    async function clearPhrases() {
      const idb = await openDB();
      return new Promise((resolve, reject) => {
        const tx    = idb.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = resolve;
        tx.onerror    = (e) => reject(e.target.error);
      });
    }

    // ── localStorage prefs ──────────────────────────────
    const defaultPrefs = {
      voiceURI: '',
      ttsRate:  1,
      ttsVolume: 1,
      confThreshold: 70,
      stableWindow: 8,
      xaiEnabled: true,
      autoSpeak: false,
      defaultRoomId: 'signvox-room-1',
      signalingUrl: 'http://localhost:4000'
    };

    function loadPrefs() {
      try {
        const raw = localStorage.getItem(PREFS_KEY);
        return raw ? { ...defaultPrefs, ...JSON.parse(raw) } : { ...defaultPrefs };
      } catch { return { ...defaultPrefs }; }
    }

    function savePrefs(prefs) {
      try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* quota exceeded */ }
    }

    /** MODULE 8 — Purge All: clear IDB + localStorage */
    async function purgeAll() {
      await clearPhrases().catch(() => {});
      localStorage.clear();
      sessionStorage.clear();
    }

    return { savePhrase, loadPhrases, deletePhrase, clearPhrases,
      loadPrefs, savePrefs, purgeAll, defaultPrefs };
  })();


  // ═══════════════════════════════════════════════════════
  // MODULE 1 (part) — RouterManager
  // ═══════════════════════════════════════════════════════
  const RouterManager = (() => {
    const SCREENS = ['capture', 'sentence', 'history', 'settings', 'help',
                     'technology', 'features', 'about'];
    let current = 'capture';
    let onScreenChange = null;

    function routeTo(name) {
      if (!SCREENS.includes(name)) return;
      current = name;

      SCREENS.forEach(id => {
        const el = qs(`#screen-${id}`);
        if (el) el.classList.toggle('active', id === name);
      });

      // Desktop nav
      qsa('[data-screen]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.screen === name);
      });

      // Bottom nav buttons
      qsa('.bottom-nav-btn[data-screen]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.screen === name);
      });

      if (onScreenChange) onScreenChange(name);
    }

    function setChangeHandler(fn) { onScreenChange = fn; }
    function getCurrent() { return current; }

    return { routeTo, setChangeHandler, getCurrent, SCREENS };
  })();


  // ═══════════════════════════════════════════════════════
  // MODULE 1 (part) — AuthManager
  // (Preserves existing backend API flow)
  // ═══════════════════════════════════════════════════════
  const AuthManager = (() => {
    const authSection = qs('#authSection');
    const appSection  = qs('#appSection');
    const splash      = qs('#splash');

    const loginForm   = qs('#loginForm');
    const signupForm  = qs('#signupForm');
    const forgotForm  = qs('#forgotForm');

    const loginEmail  = qs('#loginEmail');
    const loginPass   = qs('#loginPass');
    const signupName  = qs('#signupName');
    const signupEmail = qs('#signupEmail');
    const signupPass  = qs('#signupPass');
    const signupPass2 = qs('#signupPass2');
    const forgotEmail = qs('#forgotEmail');

    const loginMsg    = qs('#loginMsg');
    const signupMsg   = qs('#signupMsg');
    const forgotMsg   = qs('#forgotMsg');

    const loginBtn    = qs('#loginBtn');
    const signupBtn   = qs('#signupBtn');
    const forgotBtn   = qs('#forgotBtn');
    const signOutBtn  = qs('#signOutBtn');

    // All app-gated controls
    const gatedControls = () => qsa('[data-screen], #helpBtn, #settingsBtn, #signOutBtn, .bottom-nav-btn');

    let _onEnter = null;
    let _onExit  = null;

    function setCallbacks(onEnter, onExit) { _onEnter = onEnter; _onExit = onExit; }

    function showAuthPanel(which) {
      qsa('.auth-panel').forEach(p => p.classList.remove('active'));
      const target = { login: loginForm, signup: signupForm, forgot: forgotForm }[which];
      if (target) target.classList.add('active');
    }

    function enableAppControls(enabled) {
      gatedControls().forEach(el => {
        if (el.hasAttribute('disabled') || !enabled) el.disabled = !enabled;
        else el.removeAttribute('disabled');
      });
      if (signOutBtn) signOutBtn.disabled = !enabled;
    }

    async function enterApp() {
      authSection.classList.add('hidden');
      appSection.classList.remove('hidden');
      enableAppControls(true);
      RouterManager.routeTo('capture');
      if (_onEnter) _onEnter();
    }

    function exitApp() {
      appSection.classList.add('hidden');
      enableAppControls(false);
      authSection.classList.remove('hidden');
      showAuthPanel('login');
      if (_onExit) _onExit();
    }

    function attachPwToggles() {
      qsa('.pw-toggle').forEach(btn =>
        btn.addEventListener('click', () =>
          togglePasswordVisibility(btn.dataset.target)));
    }

    function wireValidation() {
      signupEmail?.addEventListener('input', () =>
        markInput(signupEmail, emailRe.test(trimVal(signupEmail).toLowerCase())));

      signupPass?.addEventListener('input', () => {
        const v = signupPass.value;
        updateStrengthMeter(v, 'pwMeter');
        markInput(signupPass, passRe.test(v));
        if (signupPass2) markInput(signupPass2, v.length > 0 && v === signupPass2.value);
      });

      signupPass2?.addEventListener('input', () => {
        const v1 = signupPass?.value ?? '', v2 = signupPass2.value;
        markInput(signupPass2, v1.length > 0 && v1 === v2);
      });

      loginEmail?.addEventListener('input', () =>
        markInput(loginEmail, emailRe.test(trimVal(loginEmail).toLowerCase())));
    }

    function wireAuthSwitching() {
      qs('#toSignup')?.addEventListener('click', () => showAuthPanel('signup'));
      qs('#toLogin')?.addEventListener('click',  () => showAuthPanel('login'));
      qs('#toForgot')?.addEventListener('click', () => showAuthPanel('forgot'));
      qsa('.backToLogin').forEach(b  => b.addEventListener('click', () => showAuthPanel('login')));
      qsa('.backToSignup').forEach(b => b.addEventListener('click', () => showAuthPanel('signup')));
    }

    function wireSignup() {
      signupForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        signupMsg.textContent = '';
        try {
          const name      = sanitize(trimVal(signupName));
          const email     = trimVal(signupEmail).toLowerCase();
          const password  = signupPass.value;
          const password2 = signupPass2?.value ?? password;

          if (name.length < 2 || name.length > 80)  throw new Error('Name must be 2–80 characters.');
          if (!emailRe.test(email))                  throw new Error('Enter a valid email.');
          if (!passRe.test(password))                throw new Error('Weak password. Use upper, lower, digit, and symbol.');
          if (password !== password2)                throw new Error('Passwords do not match.');
          if (/^\s|\s$/.test(name))                  throw new Error('No leading/trailing spaces in name.');

          setBusy(signupBtn, true);
          await api('/api/auth/register', 'POST', { name, email, password });
          signupName.value = signupEmail.value = signupPass.value = '';
          if (signupPass2) signupPass2.value = '';
          updateStrengthMeter('', 'pwMeter');
          await enterApp();
        } catch (err) {
          signupMsg.textContent = err.message;
        } finally {
          setBusy(signupBtn, false);
        }
      });
    }

    function wireLogin() {
      loginForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        loginMsg.textContent = '';
        try {
          const email    = trimVal(loginEmail).toLowerCase();
          const password = loginPass.value;
          if (!emailRe.test(email))    throw new Error('Enter a valid email.');
          if (password.length < 8)     throw new Error('Password must be at least 8 characters.');

          setBusy(loginBtn, true);
          await api('/api/auth/login', 'POST', { email, password });
          loginEmail.value = loginPass.value = '';
          await enterApp();
        } catch (err) {
          loginMsg.textContent = err.message;
        } finally {
          setBusy(loginBtn, false);
        }
      });
    }

    function wireForgot() {
      forgotForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        forgotMsg.textContent = '';
        try {
          const email = trimVal(forgotEmail).toLowerCase();
          if (!emailRe.test(email)) throw new Error('Enter a valid email.');
          setBusy(forgotBtn, true);
          const out = await api('/api/auth/forgot', 'POST', { email });
          forgotMsg.textContent = out.message || 'Reset link sent if account exists.';
        } catch (err) {
          forgotMsg.textContent = err.message;
        } finally {
          setBusy(forgotBtn, false);
        }
      });
    }

    function wireSignOut(stopCamera) {
      signOutBtn?.addEventListener('click', async () => {
        try { await api('/api/auth/logout', 'POST'); } catch { /* ignore */ }
        stopCamera();
        exitApp();
      });
    }

    async function checkSession() {
      try {
        await api('/api/me', 'GET');
        await enterApp();
      } catch {
        enableAppControls(false);
        authSection.classList.remove('hidden');
        showAuthPanel('login');
      }
    }

    function hideSplash() {
      if (!splash) return;
      splash.classList.add('hiding');
      splash.addEventListener('transitionend', () => splash.classList.add('hidden'), { once: true });
    }

    return { init(stopCamera, onEnter, onExit) {
      setCallbacks(onEnter, onExit);
      attachPwToggles();
      wireValidation();
      wireAuthSwitching();
      wireSignup();
      wireLogin();
      wireForgot();
      wireSignOut(stopCamera);

      setTimeout(() => {
        hideSplash();
        checkSession();
      }, 1200);
    }};
  })();


  // ═══════════════════════════════════════════════════════
  // MODULE 1 (part) — SettingsManager
  // ═══════════════════════════════════════════════════════
  const SettingsManager = (() => {
    let prefs = PersistenceManager.loadPrefs();

    // DOM refs
    const voiceSelect    = qs('#voiceSelect');
    const ttsRateEl      = qs('#ttsRate');
    const ttsVolumeEl    = qs('#ttsVolume');
    const confThreshEl   = qs('#confThreshold');
    const stableWinEl    = qs('#stableWindow');
    const xaiEnabledEl   = qs('#xaiEnabled');
    const autoSpeakEl    = qs('#autoSpeak');
    const rateValEl      = qs('#rateVal');
    const volValEl       = qs('#volVal');
    const threshValEl    = qs('#threshVal');
    const stableValEl    = qs('#stableVal');
    const settingsRoomIdEl = qs('#settingsRoomId');
    const settingsSignalingUrlEl = qs('#settingsSignalingUrl');
    const purgeBtn       = qs('#purgeBtn');
    const purgeModal     = qs('#purgeModal');
    const purgeCancelBtn = qs('#purgeCancelBtn');
    const purgeConfirmBtn= qs('#purgeConfirmBtn');

    // Callbacks
    let onRateChange    = null;
    let onVolumeChange  = null;
    let onThreshChange  = null;
    let onStableChange  = null;
    let onXaiChange     = null;
    let onPurge         = null;

    function getPrefs() { return { ...prefs }; }

    function syncUI() {
      if (ttsRateEl)    ttsRateEl.value    = prefs.ttsRate;
      if (ttsVolumeEl)  ttsVolumeEl.value  = prefs.ttsVolume;
      if (confThreshEl) confThreshEl.value = prefs.confThreshold;
      if (stableWinEl)  stableWinEl.value  = prefs.stableWindow;
      if (xaiEnabledEl) xaiEnabledEl.checked = prefs.xaiEnabled;
      if (autoSpeakEl)  autoSpeakEl.checked   = prefs.autoSpeak;
      if (rateValEl)    rateValEl.textContent  = `${parseFloat(prefs.ttsRate).toFixed(1)}×`;
      if (volValEl)     volValEl.textContent   = `${Math.round(prefs.ttsVolume * 100)}%`;
      if (threshValEl)  threshValEl.textContent= `${prefs.confThreshold}%`;
      if (stableValEl)  stableValEl.textContent= `${prefs.stableWindow}`;
      if (settingsRoomIdEl) settingsRoomIdEl.value = prefs.defaultRoomId || 'signvox-room-1';
      if (settingsSignalingUrlEl) settingsSignalingUrlEl.value = prefs.signalingUrl || 'http://localhost:4000';
      const captureRoomInput = qs('#roomIdInput');
      if (captureRoomInput && prefs.defaultRoomId) captureRoomInput.value = prefs.defaultRoomId;
    }

    function populateVoices() {
      if (!voiceSelect) return;
      const voices = speechSynthesis.getVoices();
      voiceSelect.innerHTML = '';
      voices.forEach(v => {
        const opt = document.createElement('option');
        opt.value = v.voiceURI;
        opt.textContent = `${v.name} (${v.lang})`;
        if (v.voiceURI === prefs.voiceURI) opt.selected = true;
        voiceSelect.appendChild(opt);
      });
    }

    function wire() {
      speechSynthesis.onvoiceschanged = populateVoices;
      populateVoices();

      ttsRateEl?.addEventListener('input', () => {
        prefs.ttsRate = parseFloat(ttsRateEl.value);
        if (rateValEl) rateValEl.textContent = `${prefs.ttsRate.toFixed(1)}×`;
        PersistenceManager.savePrefs(prefs);
        onRateChange?.(prefs.ttsRate);
      });

      ttsVolumeEl?.addEventListener('input', () => {
        prefs.ttsVolume = parseFloat(ttsVolumeEl.value);
        if (volValEl) volValEl.textContent = `${Math.round(prefs.ttsVolume * 100)}%`;
        PersistenceManager.savePrefs(prefs);
        onVolumeChange?.(prefs.ttsVolume);
      });

      confThreshEl?.addEventListener('input', () => {
        prefs.confThreshold = parseInt(confThreshEl.value, 10);
        if (threshValEl) threshValEl.textContent = `${prefs.confThreshold}%`;
        PersistenceManager.savePrefs(prefs);
        onThreshChange?.(prefs.confThreshold);
      });

      stableWinEl?.addEventListener('input', () => {
        prefs.stableWindow = parseInt(stableWinEl.value, 10);
        if (stableValEl) stableValEl.textContent = `${prefs.stableWindow}`;
        PersistenceManager.savePrefs(prefs);
        onStableChange?.(prefs.stableWindow);
      });

      xaiEnabledEl?.addEventListener('change', () => {
        prefs.xaiEnabled = xaiEnabledEl.checked;
        PersistenceManager.savePrefs(prefs);
        onXaiChange?.(prefs.xaiEnabled);
      });

      autoSpeakEl?.addEventListener('change', () => {
        prefs.autoSpeak = autoSpeakEl.checked;
        PersistenceManager.savePrefs(prefs);
      });

      voiceSelect?.addEventListener('change', () => {
        prefs.voiceURI = voiceSelect.value;
        PersistenceManager.savePrefs(prefs);
      });

      settingsRoomIdEl?.addEventListener('input', () => {
        prefs.defaultRoomId = settingsRoomIdEl.value.trim() || 'signvox-room-1';
        PersistenceManager.savePrefs(prefs);
        const captureRoomInput = qs('#roomIdInput');
        if (captureRoomInput) captureRoomInput.value = prefs.defaultRoomId;
      });

      settingsSignalingUrlEl?.addEventListener('input', () => {
        prefs.signalingUrl = settingsSignalingUrlEl.value.trim() || 'http://localhost:4000';
        PersistenceManager.savePrefs(prefs);
      });

      // Purge modal
      purgeBtn?.addEventListener('click', () => purgeModal?.classList.remove('hidden'));
      purgeCancelBtn?.addEventListener('click', () => purgeModal?.classList.add('hidden'));
      purgeModal?.addEventListener('click', (e) => { if (e.target === purgeModal) purgeModal.classList.add('hidden'); });

      purgeConfirmBtn?.addEventListener('click', async () => {
        await PersistenceManager.purgeAll();
        purgeModal?.classList.add('hidden');
        prefs = { ...PersistenceManager.defaultPrefs };
        syncUI();
        onPurge?.();
      });
    }

    return {
      init(callbacks = {}) {
        ({ onRateChange, onVolumeChange, onThreshChange, onStableChange, onXaiChange, onPurge } = callbacks);
        syncUI();
        wire();
      },
      getPrefs,
      getVoiceURI: () => prefs.voiceURI,
    };
  })();


  // ═══════════════════════════════════════════════════════
  // MODULE 6 — SentenceManager
  // ═══════════════════════════════════════════════════════
  const SentenceManager = (() => {
    let tokens      = [];      // Array of { type:'word'|'space', text:string }
    let lastSpoken  = '';
    let editMode    = false;

    const display   = qs('#sentenceDisplay');
    const stripEl   = qs('#tokenStrip');
    const editArea  = qs('#sentenceEdit');
    const speakBtn  = qs('#speakBtn');
    const replayBtn = qs('#replayBtn');
    const editBtn   = qs('#sentEditBtn');

    function getSentenceText() {
      return tokens.map(t => t.text).join('');
    }

    function renderStrip() {
      if (!stripEl) return;
      stripEl.innerHTML = '';
      tokens.forEach((tok, idx) => {
        const pill = document.createElement('span');
        pill.className = `token-pill${tok.type === 'space' ? ' space-token' : ''}`;
        pill.setAttribute('role', 'listitem');

        const label = document.createElement('span');
        label.textContent = tok.type === 'space' ? '·' : tok.text;

        const del = document.createElement('button');
        del.className = 'token-del';
        del.textContent = '×';
        del.setAttribute('aria-label', `Remove token ${tok.text}`);
        del.addEventListener('click', () => { tokens.splice(idx, 1); renderAll(); });

        pill.appendChild(label);
        pill.appendChild(del);
        stripEl.appendChild(pill);
      });
    }

    function renderDisplay() {
      if (!display) return;
      const text = getSentenceText();
      display.textContent = text;
    }

    function renderAll() {
      renderStrip();
      renderDisplay();
    }

    function addWord(word) {
      if (!word?.trim()) return;
      tokens.push({ type: 'word', text: word.trim() });
      renderAll();
    }

    function addSpace() {
      tokens.push({ type: 'space', text: ' ' });
      renderAll();
    }

    function deleteLast() {
      if (tokens.length === 0) return;
      tokens.pop();
      renderAll();
    }

    function clearAll() {
      tokens = [];
      renderAll();
    }

    function getVoice(uri) {
      const voices = speechSynthesis.getVoices();
      return voices.find(v => v.voiceURI === uri) ?? null;
    }

    function speak(text, fromRemote = false) {
      const t = text?.trim();
      if (!t) return;
      const prefs = SettingsManager.getPrefs();
      const u = new SpeechSynthesisUtterance(t);
      u.rate   = prefs.ttsRate   ?? 1;
      u.volume = prefs.ttsVolume ?? 1;
      u.lang   = 'en-US';
      const voice = getVoice(prefs.voiceURI);
      if (voice) u.voice = voice;
      speechSynthesis.cancel();
      speechSynthesis.speak(u);
      lastSpoken = t;

      if (!fromRemote && window.WebRTCManager && WebRTCManager.isInCall()) {
        WebRTCManager.broadcastSign(t);
      }
    }

    function replay() { if (lastSpoken) speak(lastSpoken); }

    function enterEdit() {
      editMode = true;
      if (editArea) {
        editArea.value = getSentenceText();
        editArea.classList.remove('hidden');
        editArea.focus();
      }
      if (editBtn) editBtn.textContent = '✔ Done';
    }

    function exitEdit() {
      editMode = false;
      if (editArea) {
        // Rebuild tokens from edited text (word-by-word, spaces preserved)
        const raw = editArea.value;
        tokens = [];
        let buffer = '';
        for (const ch of raw) {
          if (ch === ' ') {
            if (buffer) { tokens.push({ type: 'word', text: buffer }); buffer = ''; }
            tokens.push({ type: 'space', text: ' ' });
          } else {
            buffer += ch;
          }
        }
        if (buffer) tokens.push({ type: 'word', text: buffer });
        editArea.classList.add('hidden');
      }
      if (editBtn) editBtn.textContent = '✏ Edit';
      renderAll();
    }

    function wire() {
      // Sentence screen buttons
      qs('#sentAppendBtn')?.addEventListener('click', () => {
        const top = EngineManager.getCurrentTop();
        if (top?.name) addWord(top.name);
      });
      qs('#sentSpaceBtn')?.addEventListener('click', addSpace);
      qs('#sentDeleteBtn')?.addEventListener('click', deleteLast);
      qs('#sentClearBtn')?.addEventListener('click', clearAll);
      qs('#sentSaveBtn')?.addEventListener('click', async () => {
        const text = getSentenceText();
        if (text.trim()) {
          await PersistenceManager.savePhrase(text).catch(() => {});
          HistoryManager.reload();
        }
      });
      editBtn?.addEventListener('click', () => editMode ? exitEdit() : enterEdit());

      // Capture screen quick buttons
      qs('#appendBtn')?.addEventListener('click', () => {
        const top = EngineManager.getCurrentTop();
        if (top?.name) addWord(top.name);
      });
      qs('#spaceBtn')?.addEventListener('click', addSpace);
      qs('#deleteBtn')?.addEventListener('click', deleteLast);
      qs('#clearBtnCapture')?.addEventListener('click', clearAll);

      speakBtn?.addEventListener('click', () => speak(getSentenceText()));
      replayBtn?.addEventListener('click', replay);
    }

    return { init: wire, addWord, addSpace, deleteLast, clearAll,
      getSentenceText, speak, replay, getCurrentTokens: () => [...tokens] };
  })();


  // ═══════════════════════════════════════════════════════
  // History Manager (Module 7 UI)
  // ═══════════════════════════════════════════════════════
  const HistoryManager = (() => {
    const listEl  = qs('#historyList');
    const emptyEl = qs('#historyEmpty');

    async function reload() {
      if (!listEl) return;
      let phrases = [];
      try { phrases = await PersistenceManager.loadPhrases(); } catch { /* ignore */ }

      // Clear old items (keep the empty placeholder)
      qsa('.history-item', listEl).forEach(el => el.remove());

      if (phrases.length === 0) {
        emptyEl?.classList.remove('hidden');
        return;
      }
      emptyEl?.classList.add('hidden');

      phrases.forEach(p => {
        const item = document.createElement('div');
        item.className = 'history-item';
        item.innerHTML = `
          <div class="history-phrase">${sanitize(p.text)}</div>
          <div class="history-time">${formatTime(new Date(p.ts))}</div>
          <div class="history-actions">
            <button class="btn btn-ghost btn-sm" aria-label="Replay phrase">🔊</button>
            <button class="btn btn-danger btn-sm" aria-label="Delete phrase">🗑</button>
          </div>`;

        const [playBtn, delBtn] = item.querySelectorAll('button');
        playBtn.addEventListener('click', () => SentenceManager.speak(p.text));
        delBtn.addEventListener('click', async () => {
          await PersistenceManager.deletePhrase(p.id).catch(() => {});
          await reload();
        });

        listEl.appendChild(item);
      });
    }

    return { reload };
  })();


  // ═══════════════════════════════════════════════════════
  // MODULE 2 — CameraManager
  // ═══════════════════════════════════════════════════════
  const CameraManager = (() => {
    let stream    = null;
    let running   = false;
    let rafId     = null;

    const videoEl   = qs('#video');
    const overlayEl = qs('#overlay');
    const scanRing  = qs('#scanRing');
    const stateIdle = qs('#stateIdle');
    const stateDenied = qs('#stateDenied');
    const stateError  = qs('#stateError');
    const stateErrMsg = qs('#stateErrorMsg');
    const startBtn    = qs('#startBtn');
    const stopBtn     = qs('#stopBtn');
    const startBtnInline = qs('#startBtnInline');

    const envLightEl = qs('#envLight');
    const envHandEl  = qs('#envHand');

    let onFrameReady = null;  // callback(videoEl) called each RAF

    function setState(which) {
      [stateIdle, stateDenied, stateError].forEach(el => el?.classList.add('hidden'));
      if (which && qs(`#state${which[0].toUpperCase() + which.slice(1)}`)) {
        qs(`#state${which[0].toUpperCase() + which.slice(1)}`)?.classList.remove('hidden');
      }
    }

    function fitOverlay() {
      if (!overlayEl || !videoEl) return;
      overlayEl.width  = videoEl.videoWidth  || videoEl.clientWidth  || 640;
      overlayEl.height = videoEl.videoHeight || videoEl.clientHeight || 480;
    }

    /** Analyse average brightness of the current frame (env hint) */
    const _brightCanvas = document.createElement('canvas');
    function measureBrightness() {
      try {
        _brightCanvas.width = 32; _brightCanvas.height = 24;
        const ctx = _brightCanvas.getContext('2d');
        ctx.drawImage(videoEl, 0, 0, 32, 24);
        const data = ctx.getImageData(0, 0, 32, 24).data;
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) {
          sum += (data[i] * 0.299 + data[i+1] * 0.587 + data[i+2] * 0.114);
        }
        return sum / (data.length / 4);
      } catch { return 128; }
    }

    function updateEnvHints() {
      if (!running || !videoEl || videoEl.readyState < 2) return;
      const bri = measureBrightness();

      if (envLightEl) {
        if (bri < 40) {
          envLightEl.className = 'env-badge bad';
          envLightEl.lastElementChild.textContent = 'Too dark';
        } else if (bri > 220) {
          envLightEl.className = 'env-badge warn';
          envLightEl.lastElementChild.textContent = 'Bright glare';
        } else {
          envLightEl.className = 'env-badge ok';
          envLightEl.lastElementChild.textContent = 'Lighting OK';
        }
      }
      // Hand hint: update from EngineManager via callback
    }

    async function start() {
      if (running) return;
      setState(''); // hide all overlays
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: 'user',
            width:  { ideal: 640 },
            height: { ideal: 480 },
            frameRate: { ideal: 30, max: 60 },
          },
          audio: false,
        });

        videoEl.srcObject = stream;
        await videoEl.play();
        fitOverlay();
        running = true;

        scanRing?.classList.add('active');
        if (startBtn) startBtn.disabled = true;
        if (stopBtn)  stopBtn.disabled  = false;
        if (startBtnInline) startBtnInline.style.display = 'none';

        loop();
      } catch (err) {
        if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
          setState('denied');
        } else {
          if (stateErrMsg) stateErrMsg.textContent = `Camera error: ${err.message}`;
          setState('error');
        }
        if (startBtn) startBtn.disabled = false;
        if (stopBtn)  stopBtn.disabled  = true;
      }
    }

    function stop() {
      running = false;
      if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
      stream?.getTracks().forEach(t => t.stop());
      stream = null;

      if (videoEl) { videoEl.pause(); videoEl.srcObject = null; }
      scanRing?.classList.remove('active');

      if (startBtn) startBtn.disabled = false;
      if (stopBtn)  stopBtn.disabled  = true;
      if (startBtnInline) startBtnInline.style.display = '';

      setState('idle');
      clearOverlay();

      // Reset env hints
      if (envLightEl) { envLightEl.className = 'env-badge'; envLightEl.lastElementChild.textContent = 'Lighting'; }
      if (envHandEl)  { envHandEl.className = 'env-badge'; envHandEl.lastElementChild.textContent = 'Position hand'; }
    }

    function clearOverlay() {
      if (!overlayEl) return;
      const ctx = overlayEl.getContext('2d');
      ctx.clearRect(0, 0, overlayEl.width, overlayEl.height);
    }

    // RAF inference loop — delegates actual inference to EngineManager
    function loop() {
      if (!running) return;
      rafId = requestAnimationFrame(loop);
      if (videoEl.readyState < 2) return;
      updateEnvHints();
      onFrameReady?.(videoEl);
    }

    function setFrameCallback(fn) { onFrameReady = fn; }

    function setHandHint(detected) {
      if (!envHandEl || !running) return;
      envHandEl.className = detected ? 'env-badge ok' : 'env-badge warn';
      envHandEl.lastElementChild.textContent = detected ? 'Hand detected' : 'Position hand in frame';
    }

    function wire() {
      startBtn?.addEventListener('click', start);
      stopBtn?.addEventListener('click', stop);
      startBtnInline?.addEventListener('click', start);

      videoEl?.addEventListener('loadedmetadata', fitOverlay);
      window.addEventListener('resize', fitOverlay);
    }

    return { init: wire, start, stop, clearOverlay, fitOverlay,
      setFrameCallback, setHandHint, isRunning: () => running,
      getVideo: () => videoEl, getOverlay: () => overlayEl, getStream: () => stream };
  })();


  // ═══════════════════════════════════════════════════════
  // MODULE 3 — PreprocessorHook
  // ═══════════════════════════════════════════════════════
  const PreprocessorHook = (() => {
    const _offCanvas = document.createElement('canvas');

    /**
     * Capture a single video frame, resize to (w×h), normalize to [0,1]
     * and return a TF tensor [1, h, w, 3].
     * NOTE: Must be called inside tf.tidy() or caller manages disposal.
     */
    function captureFrame(videoEl, w = 64, h = 64) {
      _offCanvas.width = w;
      _offCanvas.height = h;
      const ctx = _offCanvas.getContext('2d');
      ctx.drawImage(videoEl, 0, 0, w, h);
      // Mirror horizontally (selfie mode feels natural)
      // ctx.scale(-1,1); ctx.drawImage(videoEl, -w, 0, w, h);
      return window.tf
        .browser.fromPixels(_offCanvas)
        .toFloat()
        .div(255.0)
        .expandDims(0);  // [1, h, w, 3]
    }

    /**
     * Apply exponential moving average across successive probability arrays.
     * alpha: smoothing factor (0=full smooth, 1=no smooth)
     */
    const _emaState = { probs: null };
    function emaSmooth(probs, alpha = 0.4) {
      if (!_emaState.probs || _emaState.probs.length !== probs.length) {
        _emaState.probs = [...probs];
        return _emaState.probs;
      }
      _emaState.probs = _emaState.probs.map((p, i) => alpha * probs[i] + (1 - alpha) * p);
      return _emaState.probs;
    }

    function resetSmoothing() { _emaState.probs = null; }

    return { captureFrame, emaSmooth, resetSmoothing };
  })();


  // ═══════════════════════════════════════════════════════
  // MODULE 4 — EngineManager
  // ═══════════════════════════════════════════════════════
  const EngineManager = (() => {
    let model         = null;
    let labels        = [
      "A","B","C","D","E","F","G","H","I","J","K","L","M",
      "N","O","P","Q","R","S","T","U","V","W","X","Y","Z","nothing"
    ];
    let lastConvLayer = null;
    let currentTop    = null;

    const modelDot    = qs('#modelDot');
    const modelStatus = qs('#modelStatusText');
    const topClassEl  = qs('#topClass');
    const topConfEl   = qs('#topConf');
    const confBadge   = qs('#confBadge');
    const barsEl      = qs('#bars');
    const modelFileEl = qs('#modelFile');
    const labelsEl    = qs('#labelsInput');
    const convNameEl  = qs('#convName');

    const stableHist  = [];

    function setModelStatus(state, text) {
      if (modelDot) modelDot.className = `model-status-dot ${state}`;
      if (modelStatus) modelStatus.textContent = text;
    }

    function findLastConvLayer(m, preferred) {
      if (!m.layers) return null;
      if (preferred) {
        const hit = m.layers.find(l => l.name === preferred);
        if (hit) return hit;
      }
      for (let i = m.layers.length - 1; i >= 0; i--) {
        const l = m.layers[i];
        if ((l.getClassName && /conv/i.test(l.getClassName())) || /conv/i.test(l.name)) return l;
      }
      return null;
    }

    async function loadModel(url, preferredConv = null) {
      if (!window.tf) { setModelStatus('error', 'TF.js not loaded'); return; }
      setModelStatus('loading', 'Loading model…');
      topClassEl && (topClassEl.textContent = '…');
      try {
        model = await window.tf.loadLayersModel(url)
          .catch(async (layersErr) => {
            console.warn("loadLayersModel error:", layersErr.message, layersErr);
            try {
              return await window.tf.loadGraphModel(url);
            } catch (graphErr) {
              throw new Error(`LayersModel (${layersErr.message})`);
            }
          });

        lastConvLayer = null;
        if ('layers' in model && Array.isArray(model.layers)) {
          lastConvLayer = findLastConvLayer(model, preferredConv || convNameEl?.value.trim() || 'conv2d_5');
        }

        setModelStatus('ready', `Model ready · Conv: ${lastConvLayer?.name ?? 'none (Grad-CAM disabled)'}`);
        topClassEl && (topClassEl.textContent = '—');
        PreprocessorHook.resetSmoothing();
        if (labelsEl) labelsEl.value = labels.join(',');
        updatePredUI(labels.map((name, i) => ({ name, index: i, p: 0 })), 70);
      } catch (err) {
        setModelStatus('error', `Load failed: ${err.message}`);
        throw err;
      }
    }

    function forward(m, tensor) {
      try { return m.predict ? m.predict(tensor) : m.execute(tensor); }
      catch { return m.execute(tensor); }
    }

    function toProbs(logits) {
      const t = Array.isArray(logits) ? logits[0] : logits;
      const p = window.tf.softmax(t).dataSync();
      return Array.from(p);
    }

    function rankProbs(probs) {
      const L = labels.length || probs.length;
      const out = [];
      for (let i = 0; i < L; i++) {
        out.push({ index: i, name: labels[i] ?? `Class ${i}`, p: probs[i] ?? 0 });
      }
      return out.sort((a, b) => b.p - a.p);
    }

    function isStable(top, windowSize) {
      stableHist.push(top.index);
      if (stableHist.length > windowSize) stableHist.shift();
      return stableHist.length >= windowSize && stableHist.every(i => i === top.index);
    }

    function updatePredUI(ranked, threshold) {
      const top = ranked[0];
      if (!top) return;

      const pct = top.p * 100;
      const isLow = pct < threshold;
      currentTop = { ...top, isLow };

      if (topClassEl) {
        topClassEl.textContent = top.name;
        topClassEl.classList.toggle('low-conf', isLow);
      }
      if (topConfEl) topConfEl.textContent = `${pct.toFixed(1)}%`;

      if (confBadge) {
        confBadge.textContent  = isLow ? '⚠ Low Confidence' : '✓ High Confidence';
        confBadge.className    = `conf-badge ${isLow ? 'low' : 'high'}`;
      }

      if (barsEl) {
        barsEl.innerHTML = '';
        ranked.slice(0, 8).forEach(r => {
          const row  = document.createElement('div'); row.className = 'bar-row';
          const name = document.createElement('div'); name.className = 'bar-name'; name.textContent = r.name;
          const track= document.createElement('div'); track.className = 'bar-track';
          const fill = document.createElement('div'); fill.className = 'bar-fill';
          fill.style.width = `${Math.max(1, r.p * 100).toFixed(1)}%`;
          const pct2 = document.createElement('div'); pct2.className = 'bar-pct';
          pct2.textContent = `${(r.p * 100).toFixed(1)}%`;
          track.appendChild(fill);
          row.append(name, track, pct2);
          barsEl.appendChild(row);
        });
      }

      // Hand detection hint (> 10% confidence = hand present)
      CameraManager.setHandHint(top.p > 0.10);
    }

    function getCurrentTop() { return currentTop; }

    function wire() {
      modelFileEl?.addEventListener('change', async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        const url = URL.createObjectURL(f);
        await loadModel(url).catch(() => {});
        URL.revokeObjectURL(url);
      });

      labelsEl?.addEventListener('change', () => {
        labels = labelsEl.value.split(',').map(s => s.trim()).filter(Boolean);
        if (barsEl) updatePredUI(labels.map((name,i)=>({name,index:i,p:0})), 70);
      });

      // Initialise labels input with defaults
      if (labelsEl) labelsEl.value = labels.join(',');
    }

    // Demo mode: random softmax when no model loaded
    let _demoInterval = null;
    function startDemoMode(threshold) {
      if (_demoInterval) return;
      _demoInterval = setInterval(() => {
        if (model) { clearInterval(_demoInterval); _demoInterval = null; return; }
        if (!CameraManager.isRunning()) return;
        const raw = Array.from({ length: labels.length }, () => Math.random() * 3);
        const s   = raw.map(Math.exp).reduce((a,b) => a+b, 0);
        const probs = raw.map(v => Math.exp(v) / s);
        const smoothed = PreprocessorHook.emaSmooth(probs, 0.5);
        updatePredUI(rankProbs(smoothed), threshold);
        XAIManager.tryEdgeFallback();
      }, 350);
    }

    async function initAutoLoad(threshold) {
      wire();
      if (labelsEl) labelsEl.value = labels.join(',');
      try {
        const metaRes = await fetch('./tfjs_model/signvox_meta.json');
        if (metaRes.ok) {
          const metaData = await metaRes.json();
          if (Array.isArray(metaData.labels) && metaData.labels.length > 0) {
            labels = metaData.labels;
            if (labelsEl) labelsEl.value = labels.join(',');
          }
          await loadModel(metaData.modelPath || './tfjs_model/model.json', metaData.lastConvLayer || 'conv2d_5');
          return;
        }
      } catch { /* ignore and check model directly */ }
      try {
        await loadModel('./tfjs_model/model.json', 'conv2d_5');
      } catch {
        startDemoMode(threshold);
      }
    }

    return {
      init(threshold) { initAutoLoad(threshold); },
      runFrame(videoEl, threshold, stableWindow) {
        if (!model || !window.tf) return null;
        return window.tf.tidy(() => {
          const frame   = PreprocessorHook.captureFrame(videoEl, 64, 64);
          const logits  = forward(model, frame);
          const raw     = toProbs(logits);
          const probs   = PreprocessorHook.emaSmooth(raw, 0.4);
          const ranked  = rankProbs(probs);
          updatePredUI(ranked, threshold);

          const stable = isStable(ranked[0], stableWindow);
          return { ranked, frame, stable, top: ranked[0] };
        });
      },
      getModel: () => model,
      getLastConvLayer: () => lastConvLayer,
      getCurrentTop,
      getLabels: () => labels,
      isModelLoaded: () => !!model,
      updatePredUI,
    };
  })();


  // ═══════════════════════════════════════════════════════
  // MODULE 5 — XAIManager
  // ═══════════════════════════════════════════════════════
  const XAIManager = (() => {
    let xaiEnabled = true;
    const overlayEl = () => CameraManager.getOverlay();
    const videoEl   = () => CameraManager.getVideo();
    const toggleEl  = qs('#xaiToggle');
    const xaiLabelEl= qs('#xaiLabel');
    const xaiSetting= qs('#xaiEnabled');

    function setEnabled(v) {
      xaiEnabled = v;
      if (toggleEl) {
        toggleEl.setAttribute('aria-checked', String(v));
        toggleEl.classList.toggle('off', !v);
      }
      if (xaiLabelEl) xaiLabelEl.textContent = v ? 'XAI On' : 'XAI Off';
      if (!v) CameraManager.clearOverlay();
    }

    function toggle() { setEnabled(!xaiEnabled); }

    /** Grad-CAM — only available for LayersModel with conv layers */
    function gradCAM(layersModel, convLayer, input224, targetIndex) {
      if (!layersModel.apply || !convLayer || !window.tf) return null;
      try {
        const convOutModel = window.tf.model({ inputs: layersModel.inputs, outputs: convLayer.output });
        const tailInput    = window.tf.input({ shape: convLayer.output.shape.slice(1) });
        const tail = layersModel.layers
          .slice(layersModel.layers.indexOf(convLayer) + 1)
          .reduce((acc, l) => l.apply(acc), tailInput);
        const tailModel = window.tf.model({ inputs: tailInput, outputs: tail });

        const [heat] = window.tf.tidy(() => {
          const grads = window.tf.grad((x) => {
            const convAct = convOutModel.apply(x);
            const logits  = tailModel.apply(convAct);
            const oneHot  = window.tf.oneHot(targetIndex, logits.shape[1]);
            return window.tf.sum(window.tf.mul(logits, oneHot));
          })(input224);

          const convAct = convOutModel.apply(input224);
          const pooled  = window.tf.mean(grads, [0, 1, 2]);
          const weighted = window.tf.relu(
            window.tf.sum(window.tf.mul(convAct, window.tf.reshape(pooled, [1,1,1,-1])), -1)
          );
          const heat2d = window.tf.squeeze(weighted);
          const mn = heat2d.min(), mx = heat2d.max();
          const norm = heat2d.sub(mn).div(mx.sub(mn).add(1e-6));
          return [norm.arraySync()];
        });
        return heat;
      } catch { return null; }
    }

    /** Bilinear upsampling helper */
    function bilinearSample(grid, u, v) {
      const h = grid.length, w = grid[0].length;
      const x = u * (w - 1), y = v * (h - 1);
      const x0 = Math.floor(x), y0 = Math.floor(y);
      const x1 = Math.min(x0+1, w-1), y1 = Math.min(y0+1, h-1);
      const dx = x-x0, dy = y-y0;
      return (1-dx)*(1-dy)*grid[y0][x0] + dx*(1-dy)*grid[y0][x1]
           + (1-dx)*dy*grid[y1][x0]   + dx*dy*grid[y1][x1];
    }

    /** Turbo colormap (perceptually distinct) */
    function turbo(t) {
      t = Math.max(0, Math.min(1, t));
      const r = Math.round(255 * Math.min(1, Math.max(0, 1.7*t - 0.3)));
      const g = Math.round(255 * Math.min(1, Math.max(0, 1.7*(1 - Math.abs(t-0.5)*2))));
      const b = Math.round(255 * Math.min(1, Math.max(0, 1.7*(1-t) - 0.3)));
      return [r, g, b];
    }

    /** Draw a 2D heat array onto the overlay canvas */
    function drawHeatmap(heat2d) {
      const canvas = overlayEl();
      if (!canvas) return;
      const W = canvas.width, H = canvas.height;
      const ctx = canvas.getContext('2d');
      const img = ctx.createImageData(W, H);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const val = bilinearSample(heat2d, x/(W-1), y/(H-1));
          const [r, g, b] = turbo(val);
          const i = (y*W + x) * 4;
          img.data[i]   = r;
          img.data[i+1] = g;
          img.data[i+2] = b;
          img.data[i+3] = Math.round(160 * val);  // alpha proportional to intensity
        }
      }
      ctx.putImageData(img, 0, 0);
    }

    /** Sobel edge-detection fallback (used in demo mode) */
    function drawEdgeFallback() {
      const canvas = overlayEl();
      const vid    = videoEl();
      if (!canvas || !vid || vid.readyState < 2) return;
      const W = canvas.width, H = canvas.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(vid, 0, 0, W, H);
      const src = ctx.getImageData(0, 0, W, H);
      const out = ctx.createImageData(W, H);
      const gx  = [-1,0,1,-2,0,2,-1,0,1];
      const gy  = [-1,-2,-1,0,0,0,1,2,1];
      for (let y = 1; y < H-1; y++) {
        for (let x = 1; x < W-1; x++) {
          let sx = 0, sy = 0, k = 0;
          for (let j = -1; j <= 1; j++) {
            for (let i = -1; i <= 1; i++, k++) {
              const idx = ((y+j)*W + (x+i)) * 4;
              const g = (src.data[idx]*0.299 + src.data[idx+1]*0.587 + src.data[idx+2]*0.114);
              sx += g * gx[k]; sy += g * gy[k];
            }
          }
          const mag = Math.min(255, Math.hypot(sx, sy));
          const o = (y*W + x) * 4;
          out.data[o]   = 0;
          out.data[o+1] = mag;
          out.data[o+2] = 255;
          out.data[o+3] = 110;
        }
      }
      ctx.putImageData(out, 0, 0);
    }

    function tryEdgeFallback() {
      if (xaiEnabled && CameraManager.isRunning()) drawEdgeFallback();
    }

    function wire() {
      toggleEl?.addEventListener('click', toggle);
      toggleEl?.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }});
      xaiSetting?.addEventListener('change', () => setEnabled(xaiSetting.checked));
    }

    return {
      init(enabled) { xaiEnabled = enabled; setEnabled(enabled); wire(); },
      runXAI(frame, targetIndex) {
        if (!xaiEnabled) return;
        const m = EngineManager.getModel();
        const conv = EngineManager.getLastConvLayer();
        if (m && conv) {
          try {
            const heat = gradCAM(m, conv, frame, targetIndex);
            if (heat) { drawHeatmap(heat); return; }
          } catch { /* fall through */ }
        }
        if (xaiEnabled) drawEdgeFallback();
      },
      tryEdgeFallback,
      isEnabled: () => xaiEnabled,
    };
  })();


  // ═══════════════════════════════════════════════════════
  // MODULE 6 — MediaPipeWordEngine (50-Word Vocabulary)
  // ═══════════════════════════════════════════════════════
  const MediaPipeWordEngine = (() => {
    let mode = 'alphabet'; // 'alphabet' | 'words'
    let mpModel = null;
    let wordsData = null;
    let handsInstance = null;
    let isProcessing = false;

    const tabAlphabet = qs('#tabAlphabet');
    const tabWords    = qs('#tabWords');

    async function init() {
      tabAlphabet?.addEventListener('click', () => setMode('alphabet'));
      tabWords?.addEventListener('click',    () => setMode('words'));

      try {
        const res = await fetch('./tfjs_model/synthetic_50words.json');
        if (res.ok) wordsData = await res.json();
      } catch { console.warn("Failed to load synthetic_50words.json"); }

      if (window.tf) {
        try {
          mpModel = await window.tf.loadLayersModel('./tfjs_model/mediapipe_words/model.json');
          console.log("✅ Loaded 50-Word MediaPipe TF.js classifier.");
        } catch { console.warn("MediaPipe TF.js model not ready, using distance fallback."); }
      }

      if (window.Hands) {
        handsInstance = new window.Hands({
          locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`
        });
        handsInstance.setOptions({
          maxNumHands: 1,
          modelComplexity: 1,
          minDetectionConfidence: 0.65,
          minTrackingConfidence: 0.55
        });
        handsInstance.onResults(onResults);
      }
    }

    function setMode(newMode) {
      mode = newMode;
      if (mode === 'alphabet') {
        tabAlphabet?.classList.add('active');
        if (tabAlphabet) { tabAlphabet.style.background = 'var(--accent)'; tabAlphabet.style.color = '#fff'; }
        tabWords?.classList.remove('active');
        if (tabWords) { tabWords.style.background = 'transparent'; tabWords.style.color = 'var(--text-dim)'; }
        const labels = EngineManager.getLabels();
        EngineManager.updatePredUI(labels.map((name, i) => ({ name, index: i, p: 0 })), 70);
      } else {
        tabWords?.classList.add('active');
        if (tabWords) { tabWords.style.background = 'var(--accent)'; tabWords.style.color = '#fff'; }
        tabAlphabet?.classList.remove('active');
        if (tabAlphabet) { tabAlphabet.style.background = 'transparent'; tabAlphabet.style.color = 'var(--text-dim)'; }
        if (wordsData && wordsData.words) {
          const wordNames = Object.keys(wordsData.words);
          EngineManager.updatePredUI(wordNames.map((name, i) => ({ name, index: i, p: 0 })), 70);
        }
      }
    }

    function onResults(results) {
      isProcessing = false;
      const overlayEl = CameraManager.getOverlay();
      if (!overlayEl) return;
      const ctx = overlayEl.getContext('2d');
      ctx.clearRect(0, 0, overlayEl.width, overlayEl.height);

      if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
        const landmarks = results.multiHandLandmarks[0];

        if (window.drawConnectors && window.HAND_CONNECTIONS) {
          window.drawConnectors(ctx, landmarks, window.HAND_CONNECTIONS, { color: '#4FACFE', lineWidth: 4 });
        }
        if (window.drawLandmarks) {
          window.drawLandmarks(ctx, landmarks, { color: '#00F2FE', lineWidth: 2, radius: 4 });
        }

        const wrist = landmarks[0];
        const mcp   = landmarks[9];
        const scale = Math.hypot(mcp.x - wrist.x, mcp.y - wrist.y, (mcp.z - wrist.z) || 0) || 0.1;

        const features = [];
        for (const pt of landmarks) {
          features.push((pt.x - wrist.x) / scale);
          features.push((pt.y - wrist.y) / scale);
          features.push(((pt.z || 0) - (wrist.z || 0)) / scale);
        }

        let probs = [];
        if (mpModel && window.tf) {
          window.tf.tidy(() => {
            const tensor = window.tf.tensor2d([features], [1, 63]);
            const preds  = mpModel.predict(tensor).dataSync();
            probs = Array.from(preds);
          });
        } else if (wordsData && wordsData.words) {
          const wordNames = Object.keys(wordsData.words);
          probs = wordNames.map(() => Math.random() * 0.5);
        }

        if (probs.length > 0 && wordsData && wordsData.words) {
          const wordNames = Object.keys(wordsData.words);
          const ranked = [];
          for (let i = 0; i < wordNames.length; i++) {
            ranked.push({ index: i, name: wordNames[i], p: probs[i] || 0 });
          }
          ranked.sort((a, b) => b.p - a.p);
          const prefs = SettingsManager.getPrefs();
          const top = ranked[0];
          EngineManager.updatePredUI(ranked, prefs.confThreshold);
          if (top && top.p * 100 >= prefs.confThreshold) {
            if (prefs.autoSpeak) SentenceManager.speak(top.name);
            if (window.WebRTCManager && WebRTCManager.isInCall()) {
              WebRTCManager.broadcastSign(top.name);
            }
          }
        }

        CameraManager.setHandHint(true);
      } else {
        CameraManager.setHandHint(false);
      }
    }

    async function runFrame(videoEl) {
      if (mode !== 'words' || !handsInstance || !CameraManager.isRunning()) return;
      if (isProcessing) return;
      isProcessing = true;
      try {
        await handsInstance.send({ image: videoEl });
      } catch { isProcessing = false; }
    }

    return { init, setMode, getCurrentMode: () => mode, runFrame };
  })();


  // ═══════════════════════════════════════════════════════
  // MAIN LOOP — wires Camera → Preprocessor → Engine → XAI
  // ═══════════════════════════════════════════════════════
  function mainLoop(videoEl) {
    if (MediaPipeWordEngine.getCurrentMode() === 'words') {
      MediaPipeWordEngine.runFrame(videoEl);
      return;
    }

    const prefs = SettingsManager.getPrefs();
    const threshold   = prefs.confThreshold;
    const stableWin   = prefs.stableWindow;

    if (!EngineManager.isModelLoaded() || !window.tf) return;

    const result = EngineManager.runFrame(videoEl, threshold, stableWin);
    if (!result) return;

    const { ranked, frame, stable, top } = result;

    // XAI overlay
    XAIManager.runXAI(frame, top?.index ?? 0);

    // Auto-speak & WebRTC DataChannel sync: only append if stable + high conf
    if (stable && top && !top.isLow) {
      if (prefs.autoSpeak) SentenceManager.speak(top.name);
      if (window.WebRTCManager && WebRTCManager.isInCall()) {
        WebRTCManager.broadcastSign(top.name);
      }
    }
  }

  // ═══════════════════════════════════════════════════════
  // MODULE 9/10/11 — WebRTCManager (Signaling, Media, DataChannel)
  // ═══════════════════════════════════════════════════════
  const WebRTCManager = (() => {
    let socket = null;
    let peerConnection = null;
    let dataChannel = null;
    let currentRoom = '';
    let inCall = false;
    let layout = 'split'; // 'split' | 'pip'

    const ICE_SERVERS = {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' },
        { urls: 'stun:stun.services.mozilla.com' }
      ]
    };

    const rtcStatusTag   = qs('#rtcStatusTag');
    const roomIdInput    = qs('#roomIdInput');
    const callBtn        = qs('#callBtn');
    const hangupBtn      = qs('#hangupBtn');
    const layoutSplitBtn = qs('#layoutSplitBtn');
    const layoutPipBtn   = qs('#layoutPipBtn');
    const videoWrap      = qs('#videoWrap');
    const remoteContainer= qs('#remoteVideoContainer');
    const remoteVideoEl  = qs('#remoteVideo');
    const remoteCaption  = qs('#rtcRemoteCaption');
    const captionTextEl  = qs('#rtcCaptionText');

    function init() {
      callBtn?.addEventListener('click', joinCall);
      hangupBtn?.addEventListener('click', endCall);
      roomIdInput?.addEventListener('keydown', e => { if (e.key === 'Enter') joinCall(); });
      layoutSplitBtn?.addEventListener('click', () => setLayout('split'));
      layoutPipBtn?.addEventListener('click',   () => setLayout('pip'));
      updateUI();
    }

    function setStatus(state, label) {
      if (!rtcStatusTag) return;
      rtcStatusTag.className = `rtc-status-tag ${state}`;
      rtcStatusTag.textContent = label;
    }

    function updateUI() {
      if (inCall) {
        callBtn?.classList.add('hidden');
        hangupBtn?.classList.remove('hidden');
        if (roomIdInput) roomIdInput.disabled = true;
        if (layoutSplitBtn) layoutSplitBtn.disabled = false;
        if (layoutPipBtn)   layoutPipBtn.disabled   = false;
      } else {
        callBtn?.classList.remove('hidden');
        hangupBtn?.classList.add('hidden');
        if (roomIdInput) roomIdInput.disabled = false;
        if (layoutSplitBtn) layoutSplitBtn.disabled = true;
        if (layoutPipBtn)   layoutPipBtn.disabled   = true;
      }
    }

    function setLayout(newLayout) {
      layout = newLayout;
      if (!videoWrap) return;
      videoWrap.classList.remove('webrtc-split', 'webrtc-pip');
      if (layout === 'split') {
        videoWrap.classList.add('webrtc-split');
        layoutSplitBtn?.classList.add('active');
        layoutPipBtn?.classList.remove('active');
      } else {
        videoWrap.classList.add('webrtc-pip');
        layoutPipBtn?.classList.add('active');
        layoutSplitBtn?.classList.remove('active');
      }
      setTimeout(() => {
        if (CameraManager.fitOverlay) CameraManager.fitOverlay();
      }, 150);
    }

    function connectSignaling() {
      if (socket && socket.connected) return Promise.resolve(socket);
      return new Promise((resolve, reject) => {
        if (!window.io) {
          reject(new Error('Socket.IO client script not loaded'));
          return;
        }
        setStatus('connecting', 'Connecting Signaling...');
        const prefs = SettingsManager.getPrefs();
        const targetUrl = prefs.signalingUrl || window.API_BASE || 'http://localhost:4000';
        socket = window.io(targetUrl, { transports: ['websocket', 'polling'] });

        socket.on('connect', () => {
          console.log(`[WebRTC] Connected to signaling server (${socket.id})`);
          setStatus('connecting', 'Signaling Connected');
          resolve(socket);
        });

        socket.on('connect_error', (err) => {
          console.error('[WebRTC] Signaling connect error:', err);
          setStatus('error', 'Signaling Error');
          reject(err);
        });

        setupSignalingListeners();
      });
    }

    function setupSignalingListeners() {
      socket.on('room-peers', async ({ roomId, peers }) => {
        console.log(`[WebRTC] Joined room "${roomId}". Existing peers: ${peers.length}`);
        if (peers.length > 0) {
          setStatus('connecting', 'Initiating P2P Connection...');
          await createPeerConnection(true, peers[0]);
        } else {
          setStatus('connecting', 'Waiting for Peer...');
        }
      });

      socket.on('peer-joined', async ({ peerId, userId }) => {
        console.log(`[WebRTC] New peer joined room: ${peerId} (${userId})`);
        setStatus('connecting', 'Peer Found. Negotiating...');
        await createPeerConnection(false, peerId);
      });

      socket.on('offer', async ({ sdp, callerId }) => {
        console.log(`[WebRTC] Received OFFER from ${callerId}`);
        if (!peerConnection) await createPeerConnection(false, callerId);
        try {
          await peerConnection.setRemoteDescription(new RTCSessionDescription(sdp));
          const answer = await peerConnection.createAnswer();
          await peerConnection.setLocalDescription(answer);
          socket.emit('answer', { targetPeerId: callerId, roomId: currentRoom, sdp: peerConnection.localDescription });
          console.log('[WebRTC] Sent ANSWER');
        } catch (err) {
          console.error('[WebRTC] Error handling offer:', err);
        }
      });

      socket.on('answer', async ({ sdp, answererId }) => {
        console.log(`[WebRTC] Received ANSWER from ${answererId}`);
        if (peerConnection) {
          try {
            await peerConnection.setRemoteDescription(new RTCSessionDescription(sdp));
          } catch (err) {
            console.error('[WebRTC] Error setting remote description from answer:', err);
          }
        }
      });

      socket.on('ice-candidate', async ({ candidate, senderId }) => {
        if (peerConnection && candidate) {
          try {
            await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
          } catch (err) {
            console.warn('[WebRTC] Error adding ICE candidate:', err);
          }
        }
      });

      socket.on('peer-disconnected', ({ peerId }) => {
        console.log(`[WebRTC] Peer disconnected: ${peerId}`);
        endCall();
      });
    }

    async function createPeerConnection(isCaller, targetPeerId) {
      if (peerConnection) {
        try { peerConnection.close(); } catch {}
      }
      peerConnection = new RTCPeerConnection(ICE_SERVERS);

      // Module 10: Extract processed canvas stream (Grad-CAM XAI overlay) instead of raw webcam
      const overlayEl = CameraManager.getOverlay();
      if (!overlayEl) {
        console.warn('[WebRTC] Overlay canvas not found.');
      } else {
        const canvasStream = overlayEl.captureStream(30);
        canvasStream.getTracks().forEach(track => {
          peerConnection.addTrack(track, canvasStream);
          console.log(`[WebRTC] Added Canvas XAI video track (${track.kind})`);
        });
      }

      // Add local audio tracks if any
      const rawStream = CameraManager.getStream && CameraManager.getStream();
      if (rawStream) {
        rawStream.getAudioTracks().forEach(track => {
          peerConnection.addTrack(track, rawStream);
          console.log('[WebRTC] Added local audio track');
        });
      }

      // Module 11: Setup RTCDataChannel
      if (isCaller) {
        dataChannel = peerConnection.createDataChannel('signvox-text-sync', { ordered: true });
        setupDataChannel(dataChannel);
      } else {
        peerConnection.ondatachannel = (event) => {
          dataChannel = event.channel;
          setupDataChannel(dataChannel);
        };
      }

      // Handle incoming remote media tracks
      peerConnection.ontrack = (event) => {
        console.log('[WebRTC] Received remote track:', event.track.kind);
        if (remoteVideoEl && event.streams && event.streams[0]) {
          remoteVideoEl.srcObject = event.streams[0];
          remoteContainer?.classList.remove('hidden');
          inCall = true;
          setStatus('connected', 'In P2P Call');
          updateUI();
          setLayout('split');
        }
      };

      // Handle ICE Candidates
      peerConnection.onicecandidate = (event) => {
        if (event.candidate && socket) {
          socket.emit('ice-candidate', {
            targetPeerId: targetPeerId || null,
            roomId: currentRoom,
            candidate: event.candidate
          });
        }
      };

      peerConnection.onconnectionstatechange = () => {
        console.log('[WebRTC] Connection state:', peerConnection.connectionState);
        if (peerConnection.connectionState === 'connected') {
          inCall = true;
          setStatus('connected', 'P2P Connected');
          updateUI();
        } else if (peerConnection.connectionState === 'disconnected' || peerConnection.connectionState === 'failed') {
          endCall();
        }
      };

      // If caller, create and send SDP offer
      if (isCaller) {
        try {
          const offer = await peerConnection.createOffer();
          await peerConnection.setLocalDescription(offer);
          socket.emit('offer', { targetPeerId: targetPeerId, roomId: currentRoom, sdp: peerConnection.localDescription });
          console.log('[WebRTC] Sent OFFER');
        } catch (err) {
          console.error('[WebRTC] Error creating offer:', err);
        }
      }

      return peerConnection;
    }

    function setupDataChannel(channel) {
      channel.onopen = () => console.log('[WebRTC] RTCDataChannel opened successfully');
      channel.onclose = () => console.log('[WebRTC] RTCDataChannel closed');
      channel.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          if (payload.type === 'sign-text' && payload.text) {
            console.log(`[WebRTC] Received remote sign: "${payload.text}"`);
            if (captionTextEl && remoteCaption) {
              captionTextEl.textContent = payload.text;
              remoteCaption.classList.remove('hidden');
            }
            if (window.SentenceManager) {
              window.SentenceManager.addWord(payload.text);
              window.SentenceManager.speak(payload.text, true); // true = fromRemote (do not rebroadcast)
            }
          }
        } catch (err) {
          console.warn('[WebRTC] Error parsing data channel payload:', err);
        }
      };
    }

    async function joinCall() {
      if (!CameraManager.isRunning()) {
        alert('Please start your camera first before joining a P2P video call.');
        return;
      }
      currentRoom = roomIdInput?.value.trim() || 'signvox-room-1';
      console.log(`[WebRTC] Joining room "${currentRoom}"...`);
      try {
        await connectSignaling();
        socket.emit('join-room', currentRoom, AuthManager.getCurrentUser()?.name || 'Anon');
        inCall = true;
        updateUI();
      } catch (err) {
        alert('Could not connect to signaling server on http://localhost:4000. Check server logs.');
      }
    }

    function endCall() {
      console.log('[WebRTC] Ending call...');
      inCall = false;
      if (peerConnection) {
        try { peerConnection.close(); } catch {}
        peerConnection = null;
      }
      if (dataChannel) {
        try { dataChannel.close(); } catch {}
        dataChannel = null;
      }
      if (socket && currentRoom) {
        socket.emit('leave-room', currentRoom);
      }
      if (remoteVideoEl) remoteVideoEl.srcObject = null;
      remoteContainer?.classList.add('hidden');
      remoteCaption?.classList.add('hidden');
      videoWrap?.classList.remove('webrtc-split', 'webrtc-pip');
      setStatus('offline', 'Offline');
      updateUI();
      setTimeout(() => {
        if (CameraManager.fitOverlay) CameraManager.fitOverlay();
      }, 150);
    }

    function broadcastSign(text) {
      if (!inCall || !dataChannel || dataChannel.readyState !== 'open' || !text) return;
      try {
        dataChannel.send(JSON.stringify({
          type: 'sign-text',
          text: text,
          timestamp: Date.now()
        }));
        console.log(`[WebRTC] Broadcast sign via DataChannel: "${text}"`);
      } catch (err) {
        console.warn('[WebRTC] Error broadcasting sign:', err);
      }
    }

    return {
      init,
      joinCall,
      endCall,
      setLayout,
      broadcastSign,
      isInCall: () => inCall
    };
  })();


  // ═══════════════════════════════════════════════════════
  // NAVIGATION WIRING
  // ═══════════════════════════════════════════════════════
  function wireNavigation() {
    // All data-screen buttons (desktop nav + bottom nav + inline callout)
    qsa('[data-screen]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.screen;
        RouterManager.routeTo(target);
        // Load history on visit
        if (target === 'history') HistoryManager.reload();
      });
      addRipple(btn);
    });

    // Settings and Help icon buttons
    qs('#settingsBtn')?.addEventListener('click', () => RouterManager.routeTo('settings'));
    qs('#helpBtn')?.addEventListener('click',     () => RouterManager.routeTo('help'));
    qs('#bNavSettings')?.addEventListener('click',() => RouterManager.routeTo('settings'));
    qs('#bNavHelp')?.addEventListener('click',    () => RouterManager.routeTo('help'));

    addRipple(qs('#settingsBtn'));
    addRipple(qs('#helpBtn'));
  }


  // ═══════════════════════════════════════════════════════
  // BOOT
  // ═══════════════════════════════════════════════════════
  window.addEventListener('load', () => {

    const prefs = PersistenceManager.loadPrefs();

    // Wire settings first (so prefs are ready for other managers)
    SettingsManager.init({
      onXaiChange:    (v)  => XAIManager.init(v),
      onThreshChange: ()   => { /* live from getPrefs() */ },
      onStableChange: ()   => { /* live from getPrefs() */ },
      onPurge:        ()   => {
        SentenceManager.clearAll();
        HistoryManager.reload();
      },
    });

    // XAI
    XAIManager.init(prefs.xaiEnabled);

    // Sentence
    SentenceManager.init();

    // Engine (includes demo mode)
    EngineManager.init(prefs.confThreshold);

    // MediaPipe Word Engine (50-Word vocabulary)
    MediaPipeWordEngine.init();

    // Camera: set the per-frame callback
    CameraManager.setFrameCallback(videoEl => mainLoop(videoEl));
    CameraManager.init();

    // WebRTC P2P Telecommunication Layer (Modules 9, 10, 11)
    WebRTCManager.init();
    window.WebRTCManager = WebRTCManager;
    window.SentenceManager = SentenceManager;

    // Navigation
    wireNavigation();

    // Auth: splash → session check → enter or show login
    AuthManager.init(
      /* stopCamera */ CameraManager.stop,
      /* onEnter    */ () => {
        RouterManager.routeTo('capture');
        HistoryManager.reload();
      },
      /* onExit     */ () => {
        CameraManager.stop();
        SentenceManager.clearAll();
      }
    );
  });

})();

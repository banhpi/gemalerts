// shim.js — Capacitor / Android bridge for GEM Alerts.
//
// Loaded ONLY by the Android apk (www/index.html). The Electron .exe loads the
// ROOT index.html, which never includes this file, so this shim CANNOT affect
// the Windows build. It emulates `window.gemApi` (normally injected by
// Electron's preload.js via contextBridge) using web APIs, so the same pure-web
// UI runs fully offline on Android.
//
// Responsibilities:
//   * gemApi.loadData / saveData  -> localStorage (same { settings, timers } shape)
//   * gemApi.loadBossData         -> fetch('gem_boss_timers.json') bundled in www/
//   * gemApi.showNotification     -> @capacitor/local-notifications (REAL system
//                                    lock-screen + status-bar notification), with a
//                                    Web Notification + in-app toast fallback.
//   * gemApi.pickImage            -> @capacitor/file-picker if present (optional)
(function () {
  'use strict';

  var CAP = window.Capacitor || null;
  var LN = CAP && CAP.Plugins && CAP.Plugins.LocalNotifications || null;
  var FP = CAP && CAP.Plugins && CAP.Plugins.FilePicker || null;

  document.documentElement.classList.add('android-build');

  // ---- Preferences store (localStorage) -----------------------------------
  var PREFS_KEY = 'gemAlerts.data'; // { settings: {...}, timers: [...] }

  function loadPrefs() {
    try {
      var p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      return p || {};
    } catch (e) { return {}; }
  }

  function savePrefs(obj) {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(obj)); }
    catch (e) { console.warn('[shim] saveData: storage write failed', e); }
  }

  // ---- Notifications ------------------------------------------------------
  // Route EVERY app alert through here so Android fires a real system
  // notification when a timer expires. This is the single chokepoint: both
  // renderer.js fireAlert() and fieldBosses.js announceSpawnsBatched() call
  // window.gemApi.showNotification(title, body).
  function ensurePermission() {
    if (LN && LN.requestPermissions) {
      return LN.requestPermissions().catch(function () { /* best-effort */ });
    }
    return Promise.resolve();
  }

  function webNotify(title, body) {
    // In-app fallback (works even when notifications are denied).
    if (typeof window.toast === 'function') {
      try { window.toast('\uD83D\uDD14 ' + (title || 'Alert'), body || ''); } catch (e) { /* ignore */ }
    }
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification(title || 'Gem Alerts', { body: body || '' });
      }
    } catch (e) { /* non-critical */ }
  }

  function notify(title, body) {
    // Real Android path: alarmScheduler.js (loaded after this shim) wraps
    // gemApi.showNotification with LocalNotifications v8 (LN.schedule +
    // foreground). Defer to its immediate-foreground helper when present.
    if (typeof window.__gemImmediateNotify === 'function') {
      window.__gemImmediateNotify(title, body);
      return;
    }
    webNotify(title, body);
  }

  // ---- Image picker (optional) -------------------------------------------
  function pickImage() {
    if (FP && FP.pickImages) {
      return FP.pickImages({ quality: 100 }).then(function (res) {
        if (res && res.files && res.files[0]) {
          return res.files[0].path || res.files[0].webPath || null;
        }
        return null;
      }).catch(function (e) {
        console.warn('[shim] FilePicker failed:', e && e.message);
        return null;
      });
    }
    return Promise.resolve(null);
  }

  function openExternal(url) {
    try {
      var parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') return Promise.resolve(false);
      window.open(parsed.toString(), '_system');
      return Promise.resolve(true);
    } catch (e) {
      return Promise.resolve(false);
    }
  }

  // ---- gemApi emulation ---------------------------------------------------
  var gemApi = {
    // Matches Electron loadData(): { settings: {...}, timers: [...] }
    loadData: function () {
      var p = loadPrefs();
      p.timers = Array.isArray(p.timers) ? p.timers : [];
      p.settings = p.settings || {};
      return Promise.resolve(p);
    },
    // Matches Electron save-data IPC (persists the same object shape).
    saveData: function (data) {
      savePrefs(data || {});
      return Promise.resolve(true);
    },
    // Real system notification on Android; Web Notification/toast fallback.
    showNotification: function (title, body) {
      ensurePermission().then(function () { notify(title, body); });
      return Promise.resolve();
    },
    // Field-boss data: read the bundled JSON (offline). Returns { bosses: [...] }.
    loadBossData: function () {
      return fetch('gem_boss_timers.json').then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status + ' fetching gem_boss_timers.json');
        return r.json();
      });
    },
    pickImage: pickImage,
    openExternal: openExternal
  };

  // On Android window.gemApi is undefined until this runs, so this is safe.
  // On Electron this file is never loaded, so this line never runs there.
  window.gemApi = window.gemApi || gemApi;

  // Pre-request notification permission so the first alert isn't delayed.
  ensurePermission();

  // Tappable-notification handling is wired up natively in MainActivity
  // (opens the app) once @capacitor/android is added.
})();

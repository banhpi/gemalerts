// alarmScheduler.js — Android background alarm + notification pipeline for GEM Alerts.
//
// Loaded by the Android apk (www/index.html) AFTER web/shim.js. Electron never
// loads it (root index.html has no reference), and every code path is guarded
// by Capacitor.isNativePlatform() so it is inert anywhere else.
(function () {
  'use strict';

  var C = window.Capacitor || null;
  if (!C || !C.isNativePlatform || !C.isNativePlatform()) return;
  var LN = C.Plugins && C.Plugins.LocalNotifications;
  if (!LN || !LN.schedule) return;

  // ---- Constants -----------------------------------------------------------
  var MIN_LEAD_MS = 10 * 1000;                     // >= 10 s out
  var ALERT_LEAD_KEY = 'gem-alert-lead-minutes';
  var MAX_HORIZON_MS = 48 * 3600 * 1000;           // <= 48 h
  var MAX_ALARMS = 45;                       // stay under Samsung One UI's ~50 per-app exact-alarm cap
  var MAX_ID = 2147483647;                          // < 2^31
  var RECORD_KEY = 'gemAlerts.scheduledAlarms';    // { [id]: { key, kind, refId, atMs } }
  var HEARTBEAT_MS = 60 * 1000;                    // pick up cross-file target edits
  var IMMEDIATE_ID = 1000000001;                    // fixed id for in-app alerts

  var CHANNELS = [
    { id: 'gemalerts_both', name: 'GEM Alerts — sound + vibrate', importance: 5, sound: 'gemalert', vibration: true, visibility: 1 },
    { id: 'gemalerts_sound', name: 'GEM Alerts — sound only', importance: 5, sound: 'gemalert', vibration: false, visibility: 1 },
    { id: 'gemalerts_vibrate', name: 'GEM Alerts — vibrate only', importance: 5, sound: 'silent', vibration: true, visibility: 1 }
  ];

  var ready = false;
  var syncing = null;

  // ---- Deterministic id (< 2^31) from a stable string key ------------------
  function hashId(key) {
    var h = 2166136261; // FNV-1a
    for (var i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = (h * 16777619) >>> 0;
    }
    return (h % (MAX_ID - 1)) + 1;
  }

  // ---- Storage helpers ------------------------------------------------------
  function readJSON(key, fallback) {
    try {
      var v = JSON.parse(localStorage.getItem(key) || 'null');
      return v == null ? fallback : v;
    } catch (e) { return fallback; }
  }
  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* non-fatal */ }
  }

  // Channel choice follows the persisted chime prefs (gemAlerts.chimePrefs).
  function pickChannel() {
    var prefs = readJSON('gemAlerts.chimePrefs', {});
    var muted = (prefs && prefs.preset === 'muted') || (prefs && Number(prefs.volume) === 0);
    return muted ? 'gemalerts_vibrate' : 'gemalerts_both';
  }
  // ---- Boss roster ----------------------------------------------------------
  var bossCache = null; // { [id]: bossObject }
  function loadBossRoster() {
    if (bossCache) return Promise.resolve(bossCache);
    var dataPromise = (window.gemApi && window.gemApi.loadBossData)
      ? window.gemApi.loadBossData().catch(function () { return null; })
      : Promise.resolve(null);
    return dataPromise.then(function (data) {
      var map = {};
      var list = (data && data.bosses) || [];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].id != null) map[String(list[i].id)] = list[i];
      }
      var custom = readJSON('gem_custom_bosses', []);
      if (Array.isArray(custom)) {
        for (var j = 0; j < custom.length; j++) {
          if (custom[j] && custom[j].id != null) map[String(custom[j].id)] = custom[j];
        }
      }
      bossCache = map;
      return map;
    });
  }

  function bossMinutes(b) {
    if (!b) return 0;
    var m = Number(b.respawnMaxMinutes);
    if (m > 0) return m;
    var h = Number(b.respawnMaxHours);
    return h > 0 ? h * 60 : 0;
  }

  function notifyEnabled(id) {
    var prefs = readJSON('gem_boss_notify_prefs', {});
    var v = prefs && prefs.bosses && prefs.bosses[String(id)];
    if (v != null) return !!v;
    // Default matches fieldBosses.defaultNotifyOn: on for >= 60 min tiers.
    return bossMinutes(bossCache ? bossCache[String(id)] : null) >= 60;
  }

  function alertLeadMs() {
    var minutes = Number(localStorage.getItem(ALERT_LEAD_KEY));
    if (!isFinite(minutes) || minutes < 1 || minutes > 60) minutes = 1;
    return Math.floor(minutes) * 60 * 1000;
  }

  function fixedSlotOccurrences(boss, now, horizonMs) {
    var cfg = boss && boss.clockSlots;
    if (!cfg || !Array.isArray(cfg.times) || !cfg.times.length) return null;
    var offsetHours = Number(cfg.utcOffsetHours);
    if (!isFinite(offsetHours) || Math.abs(offsetHours) > 14) return null;
    var offsetMs = offsetHours * 3600000;
    var shifted = new Date(now + offsetMs);
    var result = [];
    for (var day = 0; day <= 2; day++) {
      var date = new Date(Date.UTC(
        shifted.getUTCFullYear(),
        shifted.getUTCMonth(),
        shifted.getUTCDate() + day
      ));
      for (var i = 0; i < cfg.times.length; i++) {
        var match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(cfg.times[i]));
        if (!match) continue;
        var due = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(),
          Number(match[1]), Number(match[2])) - offsetMs;
        if (due > now && due < now + horizonMs) result.push(due);
      }
    }
    return result.sort(function (a, b) { return a - b; });
  }

  // ---- Projection -----------------------------------------------------------
  // Next local-time occurrence of hour:minute on one of the JS days (0=Sun..6=Sat),
  // strictly in the future (up to 7 days ahead).
  function nextWeeklyOccurrence(hour, minute, jsDays, now) {
    var days = (jsDays && jsDays.length) ? jsDays : [0, 1, 2, 3, 4, 5, 6];
    for (var add = 0; add < 8; add++) {
      var d = new Date(now.getTime() + add * 86400000);
      d.setHours(hour, minute, 0, 0);
      if (days.indexOf(d.getDay()) !== -1 && d.getTime() > now) return d.getTime();
    }
    return null;
  }

  function visibleSyncGroups() {
    var hiddenList = readJSON('gem.dashboard.hiddenBosses', []);
    var hidden = {};
    if (Array.isArray(hiddenList)) {
      for (var i = 0; i < hiddenList.length; i++) hidden[String(hiddenList[i])] = true;
    }
    var visible = {};
    Object.keys(bossCache || {}).forEach(function (id) {
      var boss = bossCache[id];
      if (boss && boss.syncGroup != null && !hidden[id]) visible[String(boss.syncGroup)] = true;
    });
    return visible;
  }

  // ---- Desired alarm set ----------------------------------------------------
  function desiredFromTimers() {
    var out = [];
    var now = Date.now();
    var data = readJSON('gemAlerts.data', {});
    var timers = (data && Array.isArray(data.timers)) ? data.timers : [];
    for (var i = 0; i < timers.length; i++) {
      var t = timers[i] || {};
      var name = String(t.name || 'Timer');
      var hour = t.hour != null ? Number(t.hour) : null;
      var minute = t.minute != null ? Number(t.minute) : null;
      var hasTime = hour != null && minute != null && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;

      if (hasTime) {
        // Weekly / daily: one recurring anchor per selected day.
        var jsDays = [];
        if (Array.isArray(t.days)) { for (var d = 0; d < t.days.length; d++) jsDays.push(Number(t.days[d])); }
        else if (t.day != null) jsDays.push(Number(t.day));
        for (var di = 0; di < jsDays.length; di++) {
          var at = nextWeeklyOccurrence(hour, minute, [jsDays[di]], now);
          if (at == null || at - now > MAX_HORIZON_MS) continue;
          at = Math.max(at, now + MIN_LEAD_MS);
          out.push({
            id: hashId('t:' + t.id + ':' + jsDays[di]),
            kind: 'timer', refId: String(t.id), atMs: at, periodSec: 0,
            title: name, body: 'Time ' + ('0' + hour).slice(-2) + ':' + ('0' + minute).slice(-2),
            channel: pickChannel()
          });
        }
      } else if (Number(t.interval) > 0) {
        // Interval: pre-schedule a 36h window of individual EXACT one-shots. `repeats`/`every`
        // are NOT used (this Capacitor/Android combo fires only the first one); re-syncing
        // after each fire keeps the window rolling forward.
        var intervalMs = Number(t.interval);
        var base = (Number(t.targetTime) > now) ? Number(t.targetTime) : now;
        var due = base;
        while (due < now + MIN_LEAD_MS) due += intervalMs;
        var guard = 0;
        while (due < now + 36 * 3600 * 1000 && guard < 100) {
          if (due > now) {
            out.push({
              id: hashId('t:' + t.id + ':' + due),
              kind: 'timer', refId: String(t.id), atMs: due, periodSec: 0,
              title: name, body: 'Interval elapsed',
              channel: pickChannel()
            });
          }
          due += intervalMs;
          guard++;
        }
      } else if (Number(t.targetTime) > now + MIN_LEAD_MS) {
        // One-shot target in the future.
        var one = Math.max(Number(t.targetTime), now + MIN_LEAD_MS);
        if (one - now > MAX_HORIZON_MS) continue;
        out.push({
          id: hashId('t:' + t.id),
          kind: 'timer', refId: String(t.id), atMs: one, periodSec: 0,
          title: name, body: 'Timer expired',
          channel: pickChannel()
        });
      }
    }
    return out;
  }

  function desiredFromBosses() {
    var out = [];
    var now = Date.now();
    var targets = readJSON('gem-field-boss-targets', {}) || {};
    var HORIZON_MS = 20 * 3600 * 1000;  // 20h projection window
    var leadMs = alertLeadMs();
    var visibleGroups = visibleSyncGroups();

    // 1) Project every enabled boss occurrence within the horizon and bucket
    //    by the 5s-rounded alert timestamp.  Bosses sharing a bucket form ONE
    //    wave notification — this collapses ~25 individual alarms into a
    //    handful of wave alarms, staying well under Samsung's ~50-alarm cap.
    var byBucket = {};
    for (var key in bossCache) {
      if (!Object.prototype.hasOwnProperty.call(bossCache, key)) continue;
      if (!notifyEnabled(key)) continue;
      var b = bossCache[key];
      if (b && b.syncGroup != null && !visibleGroups[String(b.syncGroup)]) continue;
      var minutes = bossMinutes(b);
      if (!(minutes > 0)) continue;
      var slotDue = fixedSlotOccurrences(b, now, HORIZON_MS);
      var dueTimes = [];
      if (slotDue) {
        dueTimes = slotDue;
      } else {
        var target = Number(targets[key]);
        if (!Number.isFinite(target)) continue;
        var periodMs = Math.round(minutes * 60 * 1000);
        var due = target;
        while (due <= now) due += periodMs;
        var guard = 0;
        while (due < now + HORIZON_MS && guard < 100) {
          dueTimes.push(due);
          due += periodMs;
          guard++;
        }
      }
      for (var d = 0; d < dueTimes.length; d++) {
        var atMs = dueTimes[d] - leadMs;
        if (atMs > now) {
          var bucketMs = Math.round(atMs / 5000) * 5000;
          if (!byBucket[bucketMs]) byBucket[bucketMs] = [];
          byBucket[bucketMs].push({ name: (b && b.name) || 'Field boss', icon: (b && b.icon) || '' });
        }
      }
    }

    // 2) Emit one wave alarm per bucket, earliest first, capped at MAX_ALARMS.
    var buckets = Object.keys(byBucket).map(Number).sort(function (a, b2) { return a - b2; });
    var chosen = buckets.slice(0, MAX_ALARMS);

    chosen.forEach(function (bucketMs) {
      var wave = byBucket[bucketMs].sort(function (a, b2) { return a.name.localeCompare(b2.name); });
      var title, body;
      var leadMinutes = Math.round(leadMs / 60000);
      var leadLabel = leadMinutes === 1 ? '1 minute' : leadMinutes + ' minutes';
      if (wave.length === 1) {
        title = wave[0].name + ' spawning in ' + leadLabel;
        body = 'Get ready — the spawn is in about ' + leadLabel;
      } else {
        var shown = wave.slice(0, 3).map(function (w) { return w.name; }).join(', ');
        var extra = wave.length - 3;
        title = wave[0].name + ' +' + (wave.length - 1) + ' more spawning in ' + leadLabel;
        body = extra > 0
          ? shown + ' (+' + extra + ' more) are spawning in ' + leadLabel
          : shown + ' are spawning in ' + leadLabel;
      }
      out.push({
        id: hashId('bwave:' + bucketMs),
        kind: 'boss', refId: 'bwave:' + bucketMs, atMs: bucketMs, periodSec: 0,
        title: title,
        body: body,
        icon: wave.length === 1 && wave[0].icon ? wave[0].icon : 'tray-icon.png',
        channel: pickChannel()
      });
    });
    return out;
  }

  function desiredFromDashboard() {
    if (!window.gemDashboard || typeof window.gemDashboard.getUpcomingScheduledAlerts !== 'function') return [];
    return window.gemDashboard.getUpcomingScheduledAlerts(Date.now()).map(function (alert) {
      return {
        id: hashId('dashboard:' + alert.id + ':' + alert.eventAtMs),
        kind: 'schedule',
        refId: String(alert.id),
        atMs: alert.atMs,
        periodSec: 0,
        title: alert.title,
        body: 'Scheduled event is coming up.',
        channel: pickChannel()
      };
    });
  }
  // ---- Channels -------------------------------------------------------------
  function ensureChannels() {
    var p = Promise.resolve();
    for (var i = 0; i < CHANNELS.length; i++) {
      (function (ch) {
        p = p.then(function () {
          if (LN.getChannel && typeof LN.getChannel === 'function') {
            return LN.getChannel(ch.id).then(function (exists) {
              if (exists) return null;
              return LN.createChannel(ch).catch(function (e) {
                console.warn('[alarms] createChannel failed:', e && e.message);
              });
            }).catch(function () {
              return LN.createChannel(ch).catch(function (e) {
                console.warn('[alarms] createChannel fallback failed:', e && e.message);
              });
            });
          }
          return LN.createChannel(ch).catch(function (e) {
            console.warn('[alarms] createChannel failed:', e && e.message);
          });
        });
      })(CHANNELS[i]);
    }
    return p;
  }

  // ---- Permissions (best-effort, non-blocking) ------------------------------
  function ensurePermissions() {
    var p = Promise.resolve();
    if (LN.requestPermissions) {
      p = p.then(function () { return LN.requestPermissions().catch(function () { }); });
    }
    if (LN.changeExactNotificationSetting) {
      p = p.then(function () { return LN.changeExactNotificationSetting().catch(function () { }); });
    }
    return p;
  }

  // ---- Diff + sync ----------------------------------------------------------
  function toSchema(a) {
    // Single EXACT one-shot: `repeats`/`every` are deliberately omitted because this
    // Capacitor/Android combo fires only the first scheduled alarm and never repeats it
    // while the app is minimized. Recurring behaviour is emulated by pre-scheduling a
    // 36h window of one-shots (see desiredFromBosses / desiredFromTimers) and re-syncing
    // as each one fires.
    var schedule = {
      at: new Date(a.atMs).toISOString(),
      allowWhileIdle: true
    };
    var n = {
      id: a.id,
      title: a.title,
      body: a.body,
      channelId: a.channel,
      schedule: schedule,
      isExactNotification: true,
      data: { app: 'gem-alerts', kind: a.kind, refId: a.refId, atMs: a.atMs }
    };
    if (a.icon) n.icon = a.icon;
    return n;
  }

  function resync() {
    if (!ready) return Promise.resolve(false);
    if (syncing) return syncing;
    syncing = (async function () {
      try {
        var now = Date.now();
        var desired = desiredFromTimers().concat(desiredFromBosses(), desiredFromDashboard());
        desired.sort(function (a, b) { return a.atMs - b.atMs; }); // nearest first
        desired = desired.slice(0, MAX_ALARMS);                   // <= 45 cap

        // Build desired map: id -> {key, kind, refId, atMs, channel, title, body}
        var desiredMap = {};
        for (var i = 0; i < desired.length; i++) {
          var a = desired[i];
          desiredMap[a.id] = {
            key: [a.channel, a.title, a.body].join('|'),
            kind: a.kind, refId: a.refId, atMs: a.atMs,
            channel: a.channel, title: a.title, body: a.body
          };
        }

        // SOURCE OF TRUTH: ask Android AlarmManager which alarms are actually armed.
        // This guarantees a fresh reinstall/update re-arms everything even if
        // localStorage (RECORD_KEY) is stale or empty.
        var pendingResult = await LN.getPending().catch(function () { return { value: [] }; });
        var pendingList = (pendingResult && pendingResult.value) || [];
        var pendingIds = {};
        for (var p = 0; p < pendingList.length; p++) {
          if (pendingList[p] && pendingList[p].id != null) pendingIds[Number(pendingList[p].id)] = true;
        }

        // RECORD_KEY: used ONLY to detect content drift (title/body/channel) for
        // alarms that are armed under an id we still want.
        var record = readJSON(RECORD_KEY, {}) || {};

        // 1) CANCEL: armed alarms no longer in the desired set, or whose content
        //    has drifted (RECORD_KEY key mismatch).
        var toCancel = [];
        for (var pid in pendingIds) {
          var idN = Number(pid);
          if (!desiredMap[idN]) {
            toCancel.push(idN);
          } else {
            var old = record[idN];
            if (old && old.key !== desiredMap[idN].key) toCancel.push(idN);
          }
        }
        if (toCancel.length) {
          await LN.cancel({ notifications: toCancel.map(function (id) { return { id: id }; }) })
            .catch(function (e) { console.warn('[alarms] cancel failed:', e && e.message); });
        }

        // 2) SCHEDULE: desired alarms not currently armed, or just cancelled for drift.
        var toAdd = desired.filter(function (a) {
          if (!pendingIds[a.id]) return true;
          var old = record[a.id];
          return !!(old && old.key !== desiredMap[a.id].key);
        });
        if (toAdd.length) {
          await LN.schedule({ notifications: toAdd.map(toSchema) })
            .catch(function (e) { console.warn('[alarms] schedule failed:', e && e.message); });
        }

        // Persist the current desired set for next resync's drift comparison.
        writeJSON(RECORD_KEY, desiredMap);
        console.log('[alarms] resync: ' + desired.length + ' desired, ' + toAdd.length + ' added, ' + toCancel.length + ' cancelled');
        return true;
      } finally {
        syncing = null; // reset so the next resync actually runs
      }
    })();
    syncing.catch(function (e) { console.warn('[alarms] resync error:', e && e.message); });
    return syncing;
  }
  // ---- Immediate foreground alert -------------------------------------------
  // LN.notify() does not exist in v8: fire through LN.schedule() at +100 ms
  // with foreground: true, after cancelling any stale pending alarm at that id.
  function immediateNotify(title, body) {
    var schema = {
      id: IMMEDIATE_ID,
      title: title || 'Gem Alerts',
      body: body || '',
      icon: 'tray-icon.png',
      channelId: pickChannel(),
      schedule: { at: new Date(Date.now() + 100).toISOString() },
      foreground: true,
      isExactNotification: true,
      data: { app: 'gem-alerts', kind: 'immediate' }
    };
    LN.cancel({ notifications: [{ id: IMMEDIATE_ID }] })
      .then(function () { return LN.schedule({ notifications: [schema] }); })
      .then(function () { console.log('[alarms] immediate notification fired:', title); })
      .catch(function (err) { console.warn('[alarms] immediate notify failed:', err && err.message); });
  }
  window.__gemImmediateNotify = immediateNotify;

  // ---- Roll targets forward when an alarm fires (app in foreground) --------
  // Boss alarms intentionally fire 1 minute BEFORE the actual spawn: do NOT
  // roll the boss target here (rolling at T-60s would drift every cycle 1
  // minute early). The next resync (heartbeat / visibility change) rolls past
  // the real spawn time, and the foreground countdown in fieldBosses.js still
  // hits 00:00.
  function rollFired(data) {
    var now = Date.now();
    try {
      if (data && data.kind === 'timer' && data.refId != null) {
        var rec = readJSON('gemAlerts.data', {}) || {};
        if (Array.isArray(rec.timers)) {
          for (var i = 0; i < rec.timers.length; i++) {
            var t = rec.timers[i];
            if (t && String(t.id) === String(data.refId)) {
              if (Number(t.interval) > 0) {
                t.targetTime = now + Number(t.interval);
              } else if (t.hour != null && t.minute != null) {
                var days = Array.isArray(t.days) ? t.days.map(Number)
                  : (t.day != null ? [Number(t.day)] : [0, 1, 2, 3, 4, 5, 6]);
                t.targetTime = nextWeeklyOccurrence(Number(t.hour), Number(t.minute), days, now) || now;
              }
              break;
            }
          }
          writeJSON('gemAlerts.data', rec);
        }
      }
    } catch (e) { console.warn('[alarms] rollFired failed:', e && e.message); }
  }

  // Roster-aware resync (roster may still be loading on first pass).
  function resyncAll() {
    return loadBossRoster().then(function () { return resync(); })
      .catch(function (e) { console.warn('[alarms] resyncAll failed:', e && e.message); return false; });
  }

  // ---- Hook into gemApi (shim.js already set window.gemApi) ------------------
  var api = window.gemApi;
  if (api) {
    var origShow = api.showNotification;
    api.showNotification = function (title, body) {
      try { immediateNotify(title, body); } catch (e) { /* non-fatal */ }
      return origShow ? origShow.call(this, title, body) : Promise.resolve();
    };
    var origSave = api.saveData;
    api.saveData = function (data) {
      var p = origSave ? origSave.call(this, data) : Promise.resolve(true);
      p.then(function () { resyncAll(); }).catch(function () { });
      return p;
    };
  }

  // ---- Event wiring + boot ---------------------------------------------------
  function onReceived(args) {
    try {
      rollFired(args && args.data);
      resyncAll();
    } catch (e) { /* non-fatal */ }
  }
  try { LN.addListener && LN.addListener('localNotificationReceived', onReceived); } catch (e) { /* optional */ }

  function boot() {
    if (ready) return;
    ready = true;
    ensureChannels()
      .then(function () { return ensurePermissions(); })
      .then(function () { return resyncAll(); })
      .catch(function (e) { console.warn('[alarms] boot failed:', e && e.message); });
    window.addEventListener('visibilitychange', function () {
      // Resync on BOTH hidden and visible so alarms stay current when the
      // app is minimised and when it returns to the foreground.
      if (document.visibilityState === 'visible' || document.visibilityState === 'hidden') resyncAll();
    });
    // Capacitor App lifecycle: resync on pause / resume (covers cases where
    // visibilitychange alone is not enough, e.g. hardware-home-button wake).
    try {
      var App = C.Plugins && C.Plugins.App;
      if (App && App.addListener) {
        App.addListener('appStateChange', function () { resyncAll(); });
      }
    } catch (e) { /* App plugin is optional */ }
    window.addEventListener('storage', function (ev) {
      if (ev.key === 'gemAlerts.data' || ev.key === 'gem-field-boss-targets' ||
          ev.key === 'gem_boss_notify_prefs' || ev.key === 'gemAlerts.chimePrefs') resyncAll();
    });
    // Heartbeat: picks up boss-target edits made by fieldBosses.js (same WebView).
    setInterval(function () { resyncAll(); }, HEARTBEAT_MS);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  // Public entrypoint (also called from fieldBosses.js / renderer.js hooks).
  window.__gemResyncAlarms = function () { return resyncAll(); };
})();

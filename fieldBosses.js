// Field Bosses Timer - GEM Alerts
// Renders Granado Espada M field bosses grouped by region and tier, with
// tier-synced countdowns, auto-roll persistence, and a sync timer modal.
// Data arrives via IPC (window.gemApi.loadBossData) with a fetch fallback.
// Schema: { id, name, level, map, respawnMaxMinutes, windowLabel, icon, iconSprite, region }

(function () {
    'use strict';

    // ----- Constants -----
    const STORAGE_KEY = 'gem-field-boss-targets';
    const GROUP_B_MIGRATION_KEY = 'gem-field-boss-group-b-migration-v1';
    const MINUTE_MS = 60 * 1000;
    const GROUP_B_PERIOD_MS = 600 * MINUTE_MS;
    // Group B (10h) fixed base anchor: 9:00 PM ET on 2026-12-19
    // (2026-12-19T21:00:00-05:00 == 2026-12-20T02:00:00Z). Explicit ISO offset
    // so the anchor never shifts by 5 hours regardless of host timezone/DST.
    const GROUP_B_ANCHOR_MS = Date.parse('2026-12-19T21:00:00-05:00');
    const APP_VERSION = '1.3.2';
    const ALERT_LEAD_KEY = 'gem-alert-lead-minutes';
    const DEFAULT_ALERT_LEAD_MINUTES = 1;
    let earlyAlertMinutes = loadAlertLeadTime();
    let EARLY_ALERT_MS = earlyAlertMinutes * MINUTE_MS;
    const ALERTED_KEY = 'gem-field-boss-alerted';

    function loadAlertLeadTime() {
        const saved = Number(localStorage.getItem(ALERT_LEAD_KEY));
        return Number.isInteger(saved) && saved >= 1 && saved <= 60
            ? saved
            : DEFAULT_ALERT_LEAD_MINUTES;
    }

    function setAlertLeadTime(minutes) {
        const value = Number(minutes);
        if (!Number.isInteger(value) || value < 1 || value > 60) return earlyAlertMinutes;
        earlyAlertMinutes = value;
        EARLY_ALERT_MS = value * MINUTE_MS;
        try { localStorage.setItem(ALERT_LEAD_KEY, String(value)); }
        catch (e) { console.error('setAlertLeadTime failed:', e); }
        if (window.__gemResyncAlarms) window.__gemResyncAlarms();
        return earlyAlertMinutes;
    }

    // ----- State -----
    let bosses = [];
    let currentSyncBossId = null;
    let listenersBound = false;
    let bootPromise = null;
    let epochAnchor = null;   // ms epoch used to derive each tier's default respawn phase
    let tickHandle = null;    // single 1s interval driving the live countdowns
    let defaultBosses = [];   // built-in bosses loaded from JSON/IPC
    let customBosses = [];    // imported custom bosses persisted under gem_custom_bosses
    // Shared filter state: region and tier STACK (selecting one no longer resets
    // the other). renderBosses() reads both to decide which boss cards to render.
    let selectedRegion = 'all';     // 'all' or a region name
    let selectedTier = 'all';       // 'all' or a tier anchor (respawnMaxMinutes, as a string)

    // ----- Helpers -----
    function pad(n) { return String(n).padStart(2, '0'); }
    function escapeHtml(str) {
        return String(str == null ? '' : str).replace(/[&<>"']/g, c =>
            ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    function respawnMinutes(b) { return Number(b && b.respawnMaxMinutes) || 0; }
    function tierMs(b) { return respawnMinutes(b) * MINUTE_MS; }
    function tierMsList() {
        const set = new Set(bosses.map(tierMs).filter(n => n > 0));
        return [...set].sort((a, b) => a - b);
    }
    // Unique respawn tiers (minutes) in the loaded boss list, ascending —
    // the single source of truth for tier tabs, group headers, and alert labels.
    function tierMinutesList() {
        return tierMsList().map(ms => ms / MINUTE_MS);
    }
    // Group respawn minutes into ±5 min buckets (greedy, ascending anchors).
    // Two minutes belong to the same bucket if they are within 5 of one anchor.
    function computeTierBuckets(minutesList) {
        const sorted = [...new Set(minutesList.map(Number).filter(n => n > 0))].sort((a, b) => a - b);
        if (!sorted.length) return [];
        const anchors = [];
        let anchor = sorted[0];
        for (let i = 1; i < sorted.length; i++) {
            if (sorted[i] - anchor > 5) { anchors.push(anchor); anchor = sorted[i]; }
        }
        anchors.push(anchor);
        return anchors;
    }
    // Bucket anchors for the loaded boss list.
    function tierBuckets() { return computeTierBuckets(tierMinutesList()); }
    // Map a boss to its bucket anchor (the anchor whose ±5 min range contains the boss's minutes).
    function bossBucketMinutes(boss) {
        const min = respawnMinutes(boss);
        if (!min) return 0;
        for (const a of tierBuckets()) { if (Math.abs(min - a) <= 5) return a; }
        return min;
    }
    // Human label for a respawn tier: <60 -> "30 min"; whole hours -> "10 hr";
    // otherwise "1h 30m". A new tier in the data (e.g. 1440) becomes "24 hr".
    function formatTierLabel(mins) {
        const m = Number(mins);
        if (!isFinite(m) || m <= 0) return 'Unknown';
        if (m < 60) return `${m} min`;
        if (m === 660) return '11/13 hour';
        if (m % 60 === 0) return `${m / 60} hr`;
        return `${Math.floor(m / 60)}h ${m % 60}m`;
    }
    function tierLabel(periodMin) { return formatTierLabel(periodMin) + ' Tier'; }
    function tierAccent(periodMin) {
        if (periodMin <= 180) return 'var(--success)';
        if (periodMin <= 240) return 'var(--info)';
        return 'var(--gold-accent)';
    }

    // ----- Persistence -----
    function loadTargets() {
        try { const r = localStorage.getItem(STORAGE_KEY); return r ? JSON.parse(r) : {}; }
        catch (e) { console.error('loadTargets failed:', e); return {}; }
    }
    function saveTargets(t) {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(t)); }
        catch (e) { console.error('saveTargets failed:', e); }
    }
    // ----- Early-alert markers (which boss target already got its 1-minute heads-up) -----
    // Shape: { "<bossId>": <targetTimeMs> }. A stale entry (the target moved via
    // reset/sync/import) never matches the current target, so the new target
    // re-alerts naturally.
    function loadAlerted() {
        try { const r = localStorage.getItem(ALERTED_KEY); return r ? JSON.parse(r) : {}; }
        catch (e) { console.error('loadAlerted failed:', e); return {}; }
    }
    function saveAlerted(a) {
        try { localStorage.setItem(ALERTED_KEY, JSON.stringify(a)); }
        catch (e) { console.error('saveAlerted failed:', e); }
    }

    // ----- Notification preferences (per-boss bell + per-tier quick-toggle) -----
    // Stored under gem_boss_notify_prefs as { bosses: { "<bossId>": true|false } }.
    // Defaults: 30m-tier bosses muted (OFF); 10h / 13h tiers alerted (ON)
    // until the user toggles them.
    const PREFS_KEY = 'gem_boss_notify_prefs';
    function loadNotifyPrefs() {
        try {
            const r = localStorage.getItem(PREFS_KEY);
            const p = r ? JSON.parse(r) : {};
            return p && typeof p === 'object' ? p : {};
        } catch (e) { console.error('loadNotifyPrefs failed:', e); return {}; }
    }
    function saveNotifyPrefs(p) {
        try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); }
        catch (e) { console.error('saveNotifyPrefs failed:', e); }
    }
    function defaultNotifyOn(boss) {
        const min = respawnMinutes(boss);
        if (!min) return false;
        return min >= 60; // 30m tier muted by default; 10h / 13h tiers alerted
    }
    function isNotifyEnabled(boss) {
        const prefs = loadNotifyPrefs();
        const v = prefs.bosses && prefs.bosses[String(boss && boss.id)];
        if (v != null) return !!v;
        return defaultNotifyOn(boss);
    }
    function isBossAlertEligible(boss) {
        const dashboard = window.gemDashboard;
        return !dashboard || typeof dashboard.isBossAlertEligible !== 'function'
            || dashboard.isBossAlertEligible(boss.id);
    }
    function toggleBossNotify(bossId) {
        const boss = bosses.find(b => sameId(b.id, bossId));
        if (!boss) return;
        const prefs = loadNotifyPrefs();
        if (!prefs.bosses) prefs.bosses = {};
        prefs.bosses[String(boss.id)] = !isNotifyEnabled(boss);
        saveNotifyPrefs(prefs);
        refreshNotifyUI();
        // Re-sync Android background alarms with the new preference (no-op on Electron).
        if (window.__gemResyncAlarms) { window.__gemResyncAlarms(); }
    }
    function setBossNotify(bossId, enabled) {
        const boss = bosses.find(b => sameId(b.id, bossId));
        if (!boss) return false;
        const prefs = loadNotifyPrefs();
        if (!prefs.bosses) prefs.bosses = {};
        prefs.bosses[String(boss.id)] = !!enabled;
        saveNotifyPrefs(prefs);
        refreshNotifyUI();
        if (window.__gemResyncAlarms) window.__gemResyncAlarms();
        return true;
    }
    // 'on' when every boss in the tier is enabled, 'off' when none are, else 'mixed'.
    function tierState(minutes) {
        const bucketMin = Number(minutes);
        const group = bosses.filter(b => bossBucketMinutes(b) === bucketMin);
        if (!group.length) return 'off';
        const onCount = group.filter(isNotifyEnabled).length;
        if (onCount === group.length) return 'on';
        if (onCount === 0) return 'off';
        return 'mixed';
    }
    function toggleTierNotify(minutes) {
        const bucketMin = Number(minutes);
        const group = bosses.filter(b => bossBucketMinutes(b) === bucketMin);
        if (!group.length) return;
        const state = tierState(minutes) !== 'on'; // all on -> mute tier; else unmute all
        const prefs = loadNotifyPrefs();
        if (!prefs.bosses) prefs.bosses = {};
        group.forEach(b => { prefs.bosses[String(b.id)] = state; });
        saveNotifyPrefs(prefs);
        refreshNotifyUI();
        if (window.__gemResyncAlarms) window.__gemResyncAlarms();
    }
    // Re-sync every bell button and tier pill from the saved prefs (cheap, idempotent).
    function refreshNotifyUI() {
        document.querySelectorAll('#bosses .boss-notify-btn').forEach(btn => {
            const boss = bosses.find(b => sameId(b.id, btn.getAttribute('data-boss-id')));
            if (!boss) return;
            const on = isNotifyEnabled(boss);
            btn.classList.toggle('boss-notify-btn--muted', !on);
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            btn.title = on ? 'Alerts ON — click to mute' : 'Alerts OFF — click to unmute';
            btn.textContent = on ? '\u{1F514}' : '\u{1F515}';
        });
        // Scope to the tier row: the "Guild Order" button reuses .tier-pill
        // styling and must not be rewritten by the alert-state refresh.
        document.querySelectorAll('#boss-tier-row .tier-pill').forEach(pill => {
            const state = tierState(pill.getAttribute('data-tier-minutes'));
            const icon = state === 'off' ? '\u{1F515}' : '\u{1F514}';
            pill.classList.toggle('tier-pill--on', state === 'on');
            pill.classList.toggle('tier-pill--off', state === 'off');
            pill.classList.toggle('tier-pill--mixed', state === 'mixed');
            pill.textContent = `${icon} ${pill.getAttribute('data-label')}`;
        });
    }

    // ----- Default target: next period boundary after the shared epoch anchor -----
    // Boss ids are numbers in the data but arrive as strings from inline onclick,
    // so all id comparisons go through String() to avoid number/string mismatch.
    function sameId(a, b) { return String(a) === String(b); }

    // ----- v1.1.1: fixed daily clock slots (Group C) -----
    // Group C (Pond Monkey, Muertos Chief, Mighty Victor, Hollow Knight Footman) does NOT roll on a 660m
    // period. The server spawns them at two fixed daily clock times — 07:00 AM
    // and 06:00 PM EST — so the gap naturally alternates 11h / 13h. Instead of
    // adding a flat interval, we always target the NEXT UPCOMING fixed slot,
    // which guarantees zero drift (fixed UTC-5 offset as specified, so DST /
    // timezone math can never accumulate error).
    // Boss config shape: clockSlots: { times: ["07:00","18:00"], utcOffsetHours: -5 }
    function fixedSlotConfig(boss) {
        const cfg = boss && boss.clockSlots;
        if (!cfg || !Array.isArray(cfg.times) || !cfg.times.length) return null;
        const off = Number(cfg.utcOffsetHours);
        if (!Number.isFinite(off) || Math.abs(off) > 14) return null;
        return cfg;
    }
    function parseSlotMinutes(t) {
        const m = String(t).match(/^(\d{1,2}):([0-5]?\d)$/);
        if (!m) return null;
        const hh = Number(m[1]); const mm = Number(m[2]);
        if (hh > 23) return null;
        return hh * 60 + mm;
    }
    // Next upcoming fixed slot strictly after `now` (ms epoch), or null.
    function nextFixedSlotMs(boss, now) {
        const cfg = fixedSlotConfig(boss);
        if (!cfg) return null;
        const DAY = 24 * 3600000;
        const off = Number(cfg.utcOffsetHours) * 3600000;
        const wallNow = now + off;
        const dayStart = Math.floor(wallNow / DAY) * DAY;
        const minutes = cfg.times.map(parseSlotMinutes).filter(n => n != null);
        if (!minutes.length) return null;
        for (let d = 0; d < 2; d++) {
            for (const mnt of minutes) {
                const candidate = dayStart + d * DAY + mnt * 60000 - off;
                if (candidate > now) return candidate;
            }
        }
        return null;
    }
    // True if `target` is exactly one of the boss's fixed daily slots.
    function isOnFixedSlotMs(boss, target) {
        const cfg = fixedSlotConfig(boss);
        if (!cfg || !Number.isFinite(target)) return false;
        const DAY = 24 * 3600000;
        const off = Number(cfg.utcOffsetHours) * 3600000;
        const wall = target + off;
        const tod = wall - Math.floor(wall / DAY) * DAY; // ms-of-day
        return cfg.times.some(t => { const mnt = parseSlotMinutes(t); return mnt != null && mnt * 60000 === tod; });
    }
    // Most recent fixed daily slot at or before `now` (mirrors nextFixedSlotMs,
    // looking backward). Used to detect whether a Group C boss spawned within its
    // active window.
    function previousFixedSlotMs(boss, now) {
        const cfg = fixedSlotConfig(boss);
        if (!cfg) return null;
        const DAY = 24 * 3600000;
        const off = Number(cfg.utcOffsetHours) * 3600000;
        const wallNow = now + off;
        const dayStart = Math.floor(wallNow / DAY) * DAY;
        const minutes = cfg.times.map(parseSlotMinutes).filter(n => n != null);
        if (!minutes.length) return null;
        let best = null;
        for (let d = -2; d <= 1; d++) {
            for (const mnt of minutes) {
                const candidate = dayStart + d * DAY + mnt * 60000 - off;
                if (candidate <= now && (best == null || candidate > best)) best = candidate;
            }
        }
        return best;
    }
    function nearestFixedSlotMs(boss, target) {
        const cfg = fixedSlotConfig(boss);
        if (!cfg || !Number.isFinite(target)) return null;
        const DAY = 24 * 3600000;
        const off = Number(cfg.utcOffsetHours) * 3600000;
        const dayStart = Math.floor((target + off) / DAY) * DAY;
        const minutes = cfg.times.map(parseSlotMinutes).filter(n => n != null);
        let nearest = null;
        minutes.forEach(mnt => {
            for (let d = -1; d <= 1; d++) {
                const candidate = dayStart + d * DAY + mnt * 60000 - off;
                if (nearest == null || Math.abs(candidate - target) < Math.abs(nearest - target)
                    || (Math.abs(candidate - target) === Math.abs(nearest - target) && candidate > nearest)) {
                    nearest = candidate;
                }
            }
        });
        return nearest;
    }

    // Proper default for a boss: the next cycle boundary (phase-aligned to the
    // boss's per-boss `anchor` ISO timestamp, falling back to the shared epoch
    // anchor) that lies in the future. Bosses without any anchor get now + period.
    function defaultTargetTime(boss, now) {
        // Fixed daily clock slots win over anchor/period math (Group C):
        // always the next upcoming 07:00 / 18:00 EST slot, never now + 11h.
        const slot = nextFixedSlotMs(boss, now);
        if (slot != null) return slot;
        const period = tierMs(boss);
        if (!period) return null;
        const bossAnchor = (boss && boss.anchor) ? Date.parse(boss.anchor) : NaN;
        // Group B uses its own fixed base anchor (explicit ET offset) so the
        // 10-hour grid never shifts by 5 hours. Group A falls back to the shared
        // epoch anchor; Group C uses its per-boss anchor / fixed clock slots.
        const anchorMs = Number.isFinite(bossAnchor) ? bossAnchor
            : (boss && String(boss.syncGroup) === 'B' && Number.isFinite(GROUP_B_ANCHOR_MS)
                ? GROUP_B_ANCHOR_MS
                : (epochAnchor != null ? epochAnchor : NaN));
        if (!Number.isFinite(anchorMs)) return now + period;
        let cycles = Math.floor((now - anchorMs) / period);
        if (cycles < -1) cycles = -1; // clock before the anchor -> spawn at the anchor
        return anchorMs + (cycles + 1) * period;
    }

    // Fill in any boss that has no stored target with its default.
    function ensureDefaults(now) {
        const targets = loadTargets();
        let changed = false;
        bosses.forEach(b => {
            if (targets[b.id] == null) {
                const t = defaultTargetTime(b, now);
                if (t != null) { targets[b.id] = t; changed = true; }
            }
        });
        if (changed) saveTargets(targets);
    }

    // ----- One-time Group B phase migration ----------------------------------
    // Existing Group B targets are intentionally authoritative during normal
    // operation because Reset and Sync Timer may create non-canonical targets.
    // This migration repairs only legacy persisted targets, once per install.
    function isCanonicalGroupBTarget(target, anchorMs) {
        return typeof target === 'number'
            && Number.isFinite(target)
            && Number.isFinite(anchorMs)
            && target >= anchorMs
            && ((target - anchorMs) % GROUP_B_PERIOD_MS === 0);
    }

    function nextCanonicalGroupBTarget(now, anchorMs) {
        const cycles = Math.floor((now - anchorMs) / GROUP_B_PERIOD_MS);
        return anchorMs + ((cycles + 1) * GROUP_B_PERIOD_MS);
    }

    // Read-only cross-installation diagnostics. This intentionally reads the
    // existing stores without normalizing, migrating, rolling, or writing them.
    // `options.nowMs`, `locale`, and `timeZone` make support captures
    // reproducible and keep presentation concerns out of timer arithmetic.
    function formatDiagnosticTime(value, locale, timeZone) {
        if (!Number.isFinite(value)) return null;
        try {
            return new Intl.DateTimeFormat(locale, {
                dateStyle: 'medium', timeStyle: 'medium', timeZone
            }).format(new Date(value));
        } catch (_) { return new Date(value).toISOString(); }
    }

    function normalizeGroupBPhaseDifference(diffMs) {
        if (!Number.isFinite(diffMs)) return null;
        return ((diffMs % GROUP_B_PERIOD_MS) + GROUP_B_PERIOD_MS) % GROUP_B_PERIOD_MS;
    }

    function getGroupBDiagnostics(options) {
        const opts = options || {};
        const now = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
        const locale = String(opts.locale || (typeof navigator !== 'undefined' && navigator.language) || 'en-US');
        let timeZone = opts.timeZone;
        if (!timeZone) {
            try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (_) { /* fallback below */ }
        }
        timeZone = timeZone || 'UTC';
        const targets = loadTargets();
        const marker = localStorage.getItem(GROUP_B_MIGRATION_KEY);
        const canonical = Number.isFinite(GROUP_B_ANCHOR_MS)
            ? nextCanonicalGroupBTarget(now, GROUP_B_ANCHOR_MS) : null;
        const groupBBosses = defaultBosses.filter(b => String(b.syncGroup) === 'B');
        const entries = groupBBosses.map(boss => {
            const stored = targets[boss.id];
            const storedMs = typeof stored === 'number' && Number.isFinite(stored) ? stored : null;
            const differenceMs = storedMs != null && canonical != null ? storedMs - canonical : null;
            return {
                bossId: String(boss.id),
                bossName: String(boss.name || ''),
                storedTargetMs: storedMs,
                storedTargetUtc: storedMs == null ? null : new Date(storedMs).toISOString(),
                storedTargetLocal: formatDiagnosticTime(storedMs, locale, timeZone),
                remainingMs: storedMs == null ? null : storedMs - now,
                differenceFromCanonicalMs: differenceMs,
                differenceFromCanonicalMinutes: differenceMs == null ? null : differenceMs / MINUTE_MS,
                normalizedPhaseDifferenceMinutes: differenceMs == null
                    ? null : normalizeGroupBPhaseDifference(differenceMs) / MINUTE_MS,
                targetIsCanonical: storedMs != null && canonical != null
                    && isCanonicalGroupBTarget(storedMs, GROUP_B_ANCHOR_MS)
            };
        });
        const distinctStoredTargets = [...new Set(entries.map(e => e.storedTargetMs).filter(v => v != null))];
        return {
            applicationVersion: String((window.gemApi && window.gemApi.appVersion) || APP_VERSION),
            timerCode: {
                groupBMigrationIncluded: typeof migrateGroupBTargets === 'function',
                migrationKey: GROUP_B_MIGRATION_KEY,
                groupBPeriodMinutes: GROUP_B_PERIOD_MS / MINUTE_MS
            },
            capturedAtUtc: new Date(now).toISOString(),
            currentUtcTimestamp: new Date(now).toISOString(),
            detectedTimezone: timeZone,
            detectedLocale: locale,
            epochAnchorMs: Number.isFinite(epochAnchor) ? epochAnchor : null,
            epochAnchorUtc: Number.isFinite(epochAnchor) ? new Date(epochAnchor).toISOString() : null,
            canonicalTargetMs: canonical,
            canonicalTargetUtc: canonical == null ? null : new Date(canonical).toISOString(),
            canonicalTargetLocal: formatDiagnosticTime(canonical, locale, timeZone),
            storedTargetCount: entries.length,
            distinctStoredTargetCount: distinctStoredTargets.length,
            storedGroupBTargetMs: distinctStoredTargets.length === 1 ? distinctStoredTargets[0] : null,
            migrationCompletionMarker: marker,
            migrationCompleted: marker === '1',
            overrideState: {
                resetOrSyncMetadataAvailable: false,
                note: 'Reset/Sync writes are represented by the stored target; this build does not persist actor metadata.'
            },
            groupBTargets: entries
        };
    }

    function formatGroupBDiagnostics(report) {
        return JSON.stringify(report || getGroupBDiagnostics(), null, 2);
    }

    function migrateGroupBTargets(now) {
        if (localStorage.getItem(GROUP_B_MIGRATION_KEY) === '1') return false;
        if (!Number.isFinite(GROUP_B_ANCHOR_MS)) return false;

        const targets = loadTargets();
        let changed = false;
        const groupBBosses = defaultBosses.filter(b => String(b.syncGroup) === 'B');
        groupBBosses.forEach(boss => {
            const oldTarget = targets[boss.id];
            if (oldTarget == null) return; // preserve missing-target behavior

            let reason = null;
            if (typeof oldTarget !== 'number') reason = 'non-numeric target';
            else if (!Number.isFinite(oldTarget)) reason = 'malformed target';
            else if (oldTarget < GROUP_B_ANCHOR_MS) reason = 'target before anchor';
            else if (!isCanonicalGroupBTarget(oldTarget, GROUP_B_ANCHOR_MS)) reason = 'off canonical 600-minute boundary';
            if (!reason) return;

            const newTarget = nextCanonicalGroupBTarget(now, GROUP_B_ANCHOR_MS);
            targets[boss.id] = newTarget;
            changed = true;
            console.info('[Group B migration] repaired target', {
                bossId: boss.id,
                oldTarget,
                newTarget,
                reason
            });
        });

        if (changed) saveTargets(targets);
        localStorage.setItem(GROUP_B_MIGRATION_KEY, '1');
        return changed;
    }

    // ----- Duration parsing (HH:MM:SS, "18h 20m 4s", "4h 40m", "30m") -----
    function parseDurationToMs(value) {
        const text = String(value || '').trim();
        if (!text) return null;
        const hms = text.match(/^(\d{1,3}):([0-5]?\d):([0-5]?\d)$/);
        if (hms) return (parseInt(hms[1], 10) * 3600 + parseInt(hms[2], 10) * 60 + parseInt(hms[3], 10)) * 1000;
        const parts = text.match(/(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)/gi);
        if (!parts) return null;
        let total = 0, any = false;
        parts.forEach(p => {
            const num = parseInt(p, 10);
            const unit = p.replace(/[0-9]/g, '').toLowerCase();
            if (unit.startsWith('h')) { total += num * 3600000; any = true; }
            else if (unit.startsWith('m')) { total += num * 60000; any = true; }
            else if (unit.startsWith('s')) { total += num * 1000; any = true; }
        });
        return any ? total : null;
    }

    // ----- Sync cascade (SCOPED TO SYNC GROUPS) -----
    // Sync groups are the in-game truth: bosses in the same group (syncGroup A/B/C)
    // share one spawn wave and cascade together — even if their tiers differ — and
    // groups never affect each other. Tier rules still apply WITHIN a group:
    //  1. Same tier (respawnMaxMinutes === synced tier): share the snapped target.
    //  2. Faster tiers (respawnMaxMinutes < synced tier): phase-align to the wave
    //     using the cycle remainder — now + (remainingMs % period) — so they land
    //     on their own cycle rather than copying the raw remaining time.
    //  3. Slower tiers are less frequent / independent and are never overwritten.
    // Bosses without a syncGroup are treated as their own solo group so a sync can
    // never leak to unrelated bosses. This is what stops a group-B (10h) sync from
    // clobbering group-C (13h) timers and vice versa.
    // Ids are compared as strings because inline handlers pass string ids against
    // numeric data ids.
    function applySyncCascade(targetId, targetTime) {
        const targetBoss = bosses.find(b => sameId(b.id, targetId));
        const now = Date.now();
        // Validate BEFORE touching any state: never write NaN or past times.
        if (!targetBoss || !Number.isFinite(targetTime) || targetTime <= now) return;
        const bossMinutes = respawnMinutes(targetBoss);
        if (!bossMinutes) return;
        const group = targetBoss.syncGroup != null ? String(targetBoss.syncGroup) : null;
        const candidates = bosses.filter(b => {
            const otherGroup = b.syncGroup != null ? String(b.syncGroup) : null;
            return group === otherGroup;
        });
        const targets = loadTargets();
        const remainingMs = targetTime - now;
        candidates.forEach(b => {
            const otherMinutes = respawnMinutes(b);
            if (!otherMinutes) return;
            if (otherMinutes > bossMinutes) return; // slower tier -> untouched
            let candidateTargetTime;
            if (otherMinutes === bossMinutes) {
                candidateTargetTime = nearestFixedSlotMs(b, targetTime) ?? targetTime;
            } else {
                const periodMs = otherMinutes * 60000;
                candidateTargetTime = now + (remainingMs % periodMs); // phase-align to this tier's cycle
            }
            if (!Number.isFinite(candidateTargetTime) || candidateTargetTime <= now) return; // never write NaN / past time
            targets[b.id] = candidateTargetTime;
        });
        saveTargets(targets);
    }

    // ----- Auto-roll expired timers forward to the next cycle -----
    function autoRollExpired(now) {
        const targets = loadTargets();
        let changed = false;
        bosses.forEach(b => {
            const slot = nextFixedSlotMs(b, now);
            if (slot != null) {
                // Fixed daily clock (Group C): an expired target rolls to the
                // next slot, and a STALE off-grid target (left over from the old
                // rolling 660m scheme) snaps back to the slot grid too — this
                // kills the 11h/13h drift permanently.
                if (targets[b.id] == null) return;
                if (targets[b.id] <= now || !isOnFixedSlotMs(b, targets[b.id])) {
                    targets[b.id] = slot; changed = true;
                }
                return;
            }
            const period = tierMs(b);
            if (!period || targets[b.id] == null) return;
            while (targets[b.id] <= now) { targets[b.id] += period; changed = true; }
        });
        if (changed) saveTargets(targets);
    }

    // ----- Sync modal (matches index.html #sync-modal) -----
    function syncModalEl() { return document.getElementById('sync-modal'); }
    function openSyncTimerModal(bossId) {
        const modal = syncModalEl(); if (!modal) return;
        currentSyncBossId = bossId;
        const input = document.getElementById('sync-time-input');
        if (input) input.value = '';
        modal.classList.add('active');
        modal.style.display = 'flex';
        if (input) input.focus();
    }
    function closeSyncModal() {
        const modal = syncModalEl(); if (!modal) return;
        modal.classList.remove('active');
        modal.style.display = '';
        currentSyncBossId = null;
        const input = document.getElementById('sync-time-input');
        if (input) input.value = '';
    }
    // Game waves fire on a 30-minute boundary: round the target timestamp, not
    // the entered duration, so the result remains aligned to the wall clock.
    const WAVE30_MS = 30 * MINUTE_MS;
    function roundToWave30Min(targetMs) {
        if (!Number.isFinite(targetMs)) return null;
        return Math.round(targetMs / WAVE30_MS) * WAVE30_MS;
    }
    function snapSyncTargetTime(boss, nowMs, remainingMs) {
        if (!Number.isFinite(nowMs) || !Number.isFinite(remainingMs) || remainingMs <= 0) return null;
        const target = nowMs + remainingMs;
        const snapped = nearestFixedSlotMs(boss, target) ?? roundToWave30Min(target);
        return Number.isFinite(snapped) && snapped > nowMs ? snapped : null;
    }
    function saveSyncTime() {
        if (!currentSyncBossId) return;
        const input = document.getElementById('sync-time-input');
        const totalMs = parseDurationToMs(input ? input.value : '');
        // Validate BEFORE touching any state: reject empty, NaN, or non-positive input.
        if (!Number.isFinite(totalMs) || totalMs <= 0) {
            alert('Please enter a valid time (e.g. 24m 20s, 8h 26m, or 08:26:00).');
            return;
        }
        const now = Date.now();
        const boss = bosses.find(b => sameId(b.id, currentSyncBossId));
        const snapped = boss && snapSyncTargetTime(boss, now, totalMs);
        if (snapped == null) {
            alert('Please enter a valid time (e.g. 24m 20s, 8h 26m, or 08:26:00).');
            return;
        }
        // Pass the absolute snapped time so cascade never rounds a duration.
        applySyncCascade(currentSyncBossId, snapped);
        closeSyncModal();
        renderBosses(loadTargets(), Date.now());
        if (window.__gemResyncAlarms) window.__gemResyncAlarms();
    }
    function bindSyncModalListeners() {
        if (listenersBound) return;
        const modal = syncModalEl(); if (!modal) return;
        listenersBound = true;
        const byId = (id) => document.getElementById(id);
        if (byId('sync-save-btn')) byId('sync-save-btn').addEventListener('click', saveSyncTime);
        if (byId('sync-cancel-btn')) byId('sync-cancel-btn').addEventListener('click', closeSyncModal);
        if (byId('sync-modal-close')) byId('sync-modal-close').addEventListener('click', closeSyncModal);
        modal.addEventListener('click', (e) => { if (e.target === modal) closeSyncModal(); });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && (modal.style.display === 'flex' || modal.classList.contains('active'))) closeSyncModal();
        });
        const input = byId('sync-time-input');
        if (input) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveSyncTime(); } });
    }

    // ----- Card rendering -----
    function portraitSrc(boss) {
        if (!boss || !boss.icon) return '';
        // Accept either a bare filename ("220001.png") or a folder-relative
        // path ("boss_icons/220001.png") so the src never doubles the folder.
        const file = String(boss.icon).trim().split(/[\\/]/).pop();
        return file ? `boss_icons/${encodeURIComponent(file)}` : '';
    }
    function bossCardHTML(boss, targetTime, now, waveRank) {
        let timerHTML;
        if (targetTime) {
            const remaining = targetTime - now;
            if (remaining > 0) {
                const totalSeconds = Math.floor(remaining / 1000);
                const h = Math.floor(totalSeconds / 3600), m = Math.floor((totalSeconds % 3600) / 60), s = totalSeconds % 60;
                timerHTML = `<span class="boss-timer-countdown" data-target-time="${targetTime}">${pad(h)}:${pad(m)}:${pad(s)}</span>`;
            } else {
                timerHTML = '<span class="boss-timer-countdown boss-timer-countdown--zero">00:00:00</span>';
            }
        } else {
            timerHTML = '<span class="boss-timer-countdown boss-timer-countdown--unset">--:--:--</span>';
        }

        const notifyOn = isNotifyEnabled(boss);
        const src = portraitSrc(boss);
        const name = escapeHtml(boss.name);
        const chips = [
            boss.level != null ? `<span class="boss-chip">Lv.${escapeHtml(String(boss.level))}</span>` : '',
            boss.windowLabel ? `<span class="boss-chip boss-chip--cadence">${escapeHtml(boss.windowLabel)}</span>` : ''
        ].filter(Boolean).join('');

        return `
        <div class="boss-card" data-boss-id="${escapeHtml(boss.id)}" data-region="${escapeHtml(boss.region)}" data-respawn-minutes="${respawnMinutes(boss)}" data-tier-bucket="${bossBucketMinutes(boss)}">
            <div class="boss-portrait-wrapper">
                ${src ? `<img class="boss-portrait" src="${src}" alt="${name}" onerror="this.style.display='none';">` : ''}
                ${waveRank ? `<span class="boss-order-badge" aria-label="Master priority #${waveRank}">#${waveRank}</span>` : ''}
            </div>
            <div class="boss-details">
                <h3 class="boss-name">${name}</h3>
                <p class="boss-region">${escapeHtml(boss.region || '')}</p>
                ${chips ? `<div class="boss-chips">${chips}</div>` : ''}
                <div class="boss-timer">
                    <span class="boss-timer-label">Next Spawn</span>
                    ${timerHTML}
                </div>
                <div class="boss-actions">
                    <button type="button" class="boss-notify-btn${notifyOn ? '' : ' boss-notify-btn--muted'}" data-boss-id="${escapeHtml(boss.id)}" aria-pressed="${notifyOn ? 'true' : 'false'}" title="${notifyOn ? 'Alerts ON — click to mute' : 'Alerts OFF — click to unmute'}" onclick="fieldBosses.toggleBossNotify('${escapeHtml(boss.id)}')">${notifyOn ? '\u{1F514}' : '\u{1F515}'}</button>
                    <button class="btn btn-primary sync-timer-btn" onclick="fieldBosses.openSyncTimerModal('${escapeHtml(boss.id)}')">Sync Timer</button>
                    <button class="btn btn-secondary reset-timer-btn" onclick="fieldBosses.resetBossTimer('${escapeHtml(boss.id)}')">Reset</button>
                </div>
            </div>
        </div>`;
    }

    function renderBosses(targets, currentTime) {
        const container = document.getElementById('bosses');
        if (!container) return;
        const now = currentTime || Date.now();
        targets = targets || loadTargets();

        const buckets = tierBuckets();
        const savedOrder = loadOrder();
        const priorityRanks = new Map(bosses.map(b => {
            const rank = Number(savedOrder[String(b.id)]);
            return [String(b.id), Number.isFinite(rank) && rank > 0 ? rank : null];
        }));

        // Row 1: Region filter tabs.
        // Region and tier STACK (each is an independent filter; selecting one
        // no longer resets the other). Both live in module state and are
        // re-rendered here so a fresh DOM always reflects the current selection.
        const regions = [...new Set(bosses.map(b => b.region).filter(Boolean))];
        const regionRow = document.getElementById('boss-region-row');
        if (regionRow) {
            regionRow.innerHTML = `
                <button class="tab-btn ${selectedRegion === 'all' ? 'active' : ''}" data-boss-region="all">All Regions</button>
                ${regions.map(r => `<button class="tab-btn ${selectedRegion === r ? 'active' : ''}" data-boss-region="${escapeHtml(r)}">${escapeHtml(r)}</button>`).join('')}
            `;
            regionRow.querySelectorAll('.tab-btn[data-boss-region]').forEach(btn => {
                btn.addEventListener('click', () => switchBossTab(btn.getAttribute('data-boss-region')));
            });
        }

        // Row 2: Tier filter tabs + spawn alert quick-toggles.
        // Tier tabs are bucketed by respawnMaxMinutes (respawnMinMinutes is
        // only used by tierMs() for sync-cascade ordering, not for display).
        const tierRow = document.getElementById('boss-tier-row');
        if (tierRow) {
            const tierTabs = buckets.map(min =>
                `<button class="tab-btn tier-tab ${selectedTier === String(min) ? 'active' : ''}" type="button" data-tier="${min}">${formatTierLabel(min)}</button>`).join('');
            const alertPills = buckets.map(min => {
                const short = formatTierLabel(min);
                return `<button class="tier-pill" type="button" data-tier-minutes="${min}" data-label="${short} Alerts">${short} Alerts</button>`;
            }).join('');
            tierRow.innerHTML = `
                <button class="tab-btn tier-tab ${selectedTier === 'all' ? 'active' : ''}" type="button" data-tier="all">All Tiers</button>
                ${tierTabs}
                <span class="boss-tabs-sep" role="separator" aria-hidden="true"></span>
                <span class="boss-tabs-label">Spawn Alerts</span>
                ${alertPills}
            `;
            tierRow.querySelectorAll('.tab-btn[data-tier]').forEach(btn => {
                btn.addEventListener('click', () => applyTierFilter(btn.getAttribute('data-tier')));
            });
            tierRow.querySelectorAll('.tier-pill').forEach(pill => {
                pill.addEventListener('click', () => toggleTierNotify(pill.getAttribute('data-tier-minutes')));
            });
        }

        // Tier groups by bucket, fastest -> slowest. Only cards matching the
        // current region AND tier filters are rendered into the grid.
        let html = '';
        buckets.forEach(bucketMin => {
            const group = bosses.filter(b =>
                (selectedRegion === 'all' || b.region === selectedRegion) &&
                (selectedTier === 'all' || Number(b.respawnMaxMinutes) === Number(selectedTier)) &&
                bossBucketMinutes(b) === bucketMin);
            if (!group.length) return;
            html += `
                <section class="boss-tier-group" style="--tier-accent:${tierAccent(bucketMin)}">
                    <div class="boss-tier-label">
                        <span class="boss-tier-swatch"></span>
                        ${tierLabel(bucketMin)} &middot; ${group.length} ${group.length === 1 ? 'boss' : 'bosses'}
                    </div>
                    <div class="boss-grid">${group.map(b => bossCardHTML(b, targets[b.id], now, priorityRanks.get(String(b.id)))).join('')}</div>
                </section>`;
        });

        container.innerHTML = html || '<div class="empty-state"><p>No field bosses found.</p></div>';
        refreshNotifyUI(); // sync bell buttons + tier pills against saved prefs
        renderOrderModal();
        tick();
    }

    // Region filter: sets selectedRegion and re-renders. Kept as a public API
    // (window.switchBossTab). Region and tier filters STACK — selecting one
    // does not reset the other.
    function switchBossTab(region) {
        selectedRegion = (region == null) ? 'all' : String(region);
        renderBosses();
    }

    // Tier filter: 'all' shows every tier; otherwise only cards whose
    // respawnMaxMinutes matches exactly. Stacks on top of the region filter.
    // Kept as a public API.
    function applyTierFilter(tier) {
        selectedTier = (tier == null) ? 'all' : String(tier);
        renderBosses();
    }

    // ----- Live countdown tick (fieldBosses owns its own 1s interval) -----
    function startTick() {
        if (tickHandle != null) return;
        tickHandle = setInterval(tick, 1000);
    }
    function stopTick() {
        if (tickHandle != null) { clearInterval(tickHandle); tickHandle = null; }
    }

    // Advance any boss whose spawn time has passed to the next cycle, fire the
    // one-shot early alert EARLY_ALERT_MS before each spawn (the countdown keeps
    // running to 00:00 at the real spawn time), then refresh every countdown.
    function tick() {
        const now = Date.now();
        const targets = loadTargets();
        const alerted = loadAlerted();
        const earlyAlerts = [];
        let targetsChanged = false;
        let alertedChanged = false;
        bosses.forEach(b => {
            if (targets[b.id] == null) return;
            const slot = nextFixedSlotMs(b, now);
            if (slot != null) {
                // Fixed daily clock (Group C): expired -> next fixed slot
                // (11h / 13h legs), never +660m.
                if (targets[b.id] <= now) {
                    targets[b.id] = slot; targetsChanged = true;
                    if (alerted[b.id] != null) { delete alerted[b.id]; alertedChanged = true; }
                } else if (targets[b.id] - now <= EARLY_ALERT_MS && alerted[b.id] !== targets[b.id]
                    && isNotifyEnabled(b) && isBossAlertEligible(b)) {
                    earlyAlerts.push(b);
                    alerted[b.id] = targets[b.id];
                    alertedChanged = true;
                }
                return;
            }
            const period = tierMs(b);
            if (!period) return;
            if (targets[b.id] <= now) {
                // Spawn time passed: roll to the next cycle. The alert already
                // fired 1 minute earlier, so no notification here.
                while (targets[b.id] <= now) { targets[b.id] += period; targetsChanged = true; }
                if (alerted[b.id] != null) { delete alerted[b.id]; alertedChanged = true; }
            } else if (targets[b.id] - now <= EARLY_ALERT_MS && alerted[b.id] !== targets[b.id]
                && isNotifyEnabled(b) && isBossAlertEligible(b)) {
                // Inside the last minute before the spawn: record the target so
                // the alert fires only once while the countdown finishes to 00:00.
                earlyAlerts.push(b);
                alerted[b.id] = targets[b.id];
                alertedChanged = true;
            }
        });
        if (targetsChanged) saveTargets(targets);
        if (alertedChanged) saveAlerted(alerted);
        if (earlyAlerts.length) {
            // Hidden-only groups and muted bosses remain on their timer grid but
            // do not produce audio or notifications.
            announceSpawnsBatched(earlyAlerts);
        }
        // Refresh the DOM from the authoritative target store.
        document.querySelectorAll('#bosses .boss-card').forEach(card => {
            const id = card.getAttribute('data-boss-id');
            const el = card.querySelector('.boss-timer-countdown');
            const targetTime = targets[id];
            if (!el || targetTime == null) return;
            el.setAttribute('data-target-time', targetTime);
            const remaining = targetTime - now;
            if (remaining <= 0) {
                el.textContent = '00:00:00';
                el.classList.add('boss-timer-countdown--zero');
            } else {
                el.classList.remove('boss-timer-countdown--zero', 'boss-timer-countdown--unset');
                const totalSeconds = Math.floor(remaining / 1000);
                el.textContent = `${pad(Math.floor(totalSeconds / 3600))}:${pad(Math.floor((totalSeconds % 3600) / 60))}:${pad(totalSeconds % 60)}`;
            }
        });
        updateBossOrderBadges();
    }

    // ----- Spawn alert pipeline: audio chime + in-app toast + desktop notification -----
    // Invoked from tick() for bosses in their final 1 minute before spawn (the
    // alert fires EARLY_ALERT_MS before the actual spawn time, so the on-screen
    // countdown still hits 00:00). Bosses coming up inside the same tier window
    // are grouped by respawn tier and collapsed into ONE soft chime + ONE
    // Windows notification + ONE toast per tier, e.g.
    //   "Muertos Chief +1 more spawning in 1 minute"
    function announceSpawnsBatched(spawnedBosses) {
        const groups = new Map();
        spawnedBosses.forEach(function (b) {
            const key = bossBucketMinutes(b) || 0;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(b);
        });
        const sortedKeys = Array.from(groups.keys()).sort(function (a, b) { return a - b; });
        if (sortedKeys.length === 0) return;

        // One soft chime for the whole batch — never one harsh ping per boss.
        playChime();

        sortedKeys.forEach(function (key) {
            const group = groups.get(key);
            const names = group.map(function (b) { return b.name || 'Field boss'; });
            const isGroup = names.length > 1;

            // Fires 1 minute BEFORE the actual spawn: a heads-up, not an
            // announcement.
            const leadLabel = earlyAlertMinutes === 1 ? '1 minute' : `${earlyAlertMinutes} minutes`;
            const title = isGroup
                ? `${names[0]} +${names.length - 1} more spawning in ${leadLabel}`
                : `${names[0]} spawning in ${leadLabel}`;
            const body = isGroup
                ? `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` (+${names.length - 3} more)` : ''} are spawning in ${leadLabel}`
                : `Get ready — the spawn is in about ${leadLabel}`;

            showToast(title, body);
            sendWindowsNotification(title, body);
        });
    }

    // Native Windows taskbar notification (via the main process, which sets the
    // AppUserModelId so it appears under the right app identity in the tray).
    // Falls back to the in-page Notification API if gemApi is unavailable.
    function sendWindowsNotification(title, body) {
        try {
            if (window.gemApi && typeof window.gemApi.showNotification === 'function') {
                window.gemApi.showNotification(title, body);
            } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                new Notification('Gem Alerts', { body: body });
            }
        } catch (e) { /* notifications are non-critical */ }
    }

    // ----- Configurable chime engine (preset + volume) ------------------------
    // Preset sounds are synthesized with WebAudio (no asset files). Peak gain
    // is capped at CHIME_MAX_GAIN so no preset can clip or sound harsh; the
    // user volume slider (0-100) scales it linearly.
    const CHIME_STORAGE_KEY = 'gemAlerts.chimePrefs';
    const CHIME_MAX_GAIN = 0.5;
    const CHIME_DEFAULTS = { preset: 'gentle-chime', volume: 35 };

    // Each note: [freqHz, waveType, delaySec, durSec, attackSec]
    const CHIME_PRESETS = {
        'gentle-chime': {   // Soft two-note harmonic sine chime (C5 -> G5)
            notes: [
                [523.25, 'sine', 0, 0.8, 0.1],       // C5
                [783.99, 'sine', 0.18, 0.7, 0.1]     // G5 (fifth above -> harmonic)
            ]
        },
        'crystal-bell': {   // Warm bell: E5 -> B5 -> E6, crisp attack + exponential decay
            notes: [
                [659.25, 'sine', 0, 1.0, 0.02],      // E5
                [987.77, 'sine', 0.16, 0.9, 0.02],   // B5
                [1318.51, 'sine', 0.34, 0.8, 0.02]   // E6
            ]
        },
        'war-horn': {       // Deep brass-like low chord (G2 + D3) with a gentle swell
            notes: [
                [98.00, 'triangle', 0, 1.3, 0.3],    // G2
                [146.83, 'sine', 0, 1.2, 0.3],       // D3 (fifth above)
                [196.00, 'sine', 0, 1.1, 0.35]       // G3 (soft octave shimmer)
            ]
        },
        'double-ping': {    // Crisp, soft sonar ping (A5 -> A5)
            notes: [
                [880.00, 'sine', 0, 0.35, 0.01],     // A5
                [880.00, 'sine', 0.38, 0.35, 0.01]   // A5
            ]
        }
        // 'muted' intentionally has no entry: playChime() returns early.
    };

    let audioCtx = null;
    let chimePrefs = { preset: CHIME_DEFAULTS.preset, volume: CHIME_DEFAULTS.volume };

    function isChimePreset(id) {
        return id === 'muted' || Object.prototype.hasOwnProperty.call(CHIME_PRESETS, id);
    }
    function loadChimePrefs() {
        chimePrefs = { preset: CHIME_DEFAULTS.preset, volume: CHIME_DEFAULTS.volume };
        try {
            const raw = localStorage.getItem(CHIME_STORAGE_KEY);
            if (!raw) return chimePrefs;
            const saved = JSON.parse(raw);
            if (saved && isChimePreset(saved.preset)) chimePrefs.preset = saved.preset;
            const v = Number(saved && saved.volume);
            if (isFinite(v)) chimePrefs.volume = Math.max(0, Math.min(100, Math.round(v)));
        } catch (e) { /* keep defaults */ }
        return chimePrefs;
    }
    function saveChimePrefs() {
        try { localStorage.setItem(CHIME_STORAGE_KEY, JSON.stringify(chimePrefs)); }
        catch (e) { /* persistence is non-critical */ }
    }
    function setChimePreset(preset) {
        if (!isChimePreset(preset)) return false;
        chimePrefs.preset = preset;
        saveChimePrefs();
        if (window.__gemResyncAlarms) window.__gemResyncAlarms();
        return true;
    }
    function setChimeVolume(volume) {
        const v = Math.round(Number(volume));
        if (!isFinite(v)) return chimePrefs.volume;
        chimePrefs.volume = Math.max(0, Math.min(100, v));
        saveChimePrefs();
        if (window.__gemResyncAlarms) window.__gemResyncAlarms();
        return chimePrefs.volume;
    }
    function getChimePrefs() {
        return { preset: chimePrefs.preset, volume: chimePrefs.volume };
    }

    // Play the configured preset at the configured volume.
    // 'muted' (or volume 0) is silent. Best-effort; autoplay-safe after a user
    // interaction, silently ignored if the context cannot start.
    function playChime() {
        const preset = chimePrefs.preset;
        if (preset === 'muted') return;
        const sound = CHIME_PRESETS[preset] || CHIME_PRESETS['gentle-chime'];
        const volume = Math.max(0, Math.min(100, chimePrefs.volume));
        if (volume <= 0) return;
        const PEAK = CHIME_MAX_GAIN * (volume / 100);
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            if (!audioCtx) audioCtx = new Ctx();
            if (audioCtx.state === 'suspended') audioCtx.resume();
            const t0 = audioCtx.currentTime;
            sound.notes.forEach(function (note) {
                const freq = note[0], type = note[1], delay = note[2], dur = note[3], attack = note[4];
                const osc = audioCtx.createOscillator();
                const gain = audioCtx.createGain();
                osc.type = type || 'sine';
                osc.frequency.value = freq;
                // Smooth fade-in, gentle hold, smooth fade-out.
                gain.gain.setValueAtTime(0.0001, t0 + delay);
                gain.gain.exponentialRampToValueAtTime(PEAK, t0 + delay + attack);
                gain.gain.setValueAtTime(PEAK, t0 + delay + dur * 0.55);
                gain.gain.exponentialRampToValueAtTime(0.0001, t0 + delay + dur);
                osc.connect(gain).connect(audioCtx.destination);
                osc.start(t0 + delay);
                osc.stop(t0 + delay + dur + 0.05);
            });
        } catch (e) { /* chime is non-critical */ }
    }
    loadChimePrefs(); // restore persisted choice (harmless if storage is absent)

    // In-app toast stack (top-right). Best-effort; capped at 3 visible toasts.
    function toastStackEl() {
        let el = document.getElementById('gem-toast-stack');
        if (!el) {
            el = document.createElement('div');
            el.id = 'gem-toast-stack';
            el.className = 'gem-toast-stack';
            el.setAttribute('role', 'status');
            document.body.appendChild(el);
        }
        return el;
    }
    function showToast(title, body) {
        try {
            const stack = toastStackEl();
            while (stack.children.length >= 3) stack.firstElementChild.remove();
            const toast = document.createElement('div');
            toast.className = 'gem-toast';
            const strong = document.createElement('strong');
            strong.textContent = title;
            toast.appendChild(strong);
            if (body) {
                const span = document.createElement('span');
                span.textContent = body;
                toast.appendChild(span);
            }
            stack.appendChild(toast);
            requestAnimationFrame(() => toast.classList.add('gem-toast--show'));
            setTimeout(() => {
                toast.classList.remove('gem-toast--show');
                setTimeout(() => toast.remove(), 350);
            }, 5000);
        } catch (e) { /* toast is non-critical */ }
    }

    // Reset always sets a pure duration from right now: now + respawnMaxMinutes.
    // (Deliberately NOT anchor-aligned: snapping to the epochAnchor grid is what
    // made a 30m boss show 25m after Reset.)
    function resetBossTimer(bossId) {
        const now = Date.now();
        const boss = bosses.find(b => sameId(b.id, bossId));
        if (!boss) return;
        // Fixed daily clock (Group C): "Reset" re-aligns to the next fixed
        // 07:00 / 18:00 EST slot instead of now + 11h.
        const slot = nextFixedSlotMs(boss, now);
        if (slot != null) {
            const targets = loadTargets();
            targets[boss.id] = slot;
            saveTargets(targets);
            renderBosses(targets, now);
            if (window.__gemResyncAlarms) window.__gemResyncAlarms();
            return;
        }
        const period = respawnMinutes(boss) * MINUTE_MS;
        if (!period) return;
        const targets = loadTargets();
        targets[boss.id] = now + period;
        saveTargets(targets);
        renderBosses(targets, now);
        if (window.__gemResyncAlarms) window.__gemResyncAlarms();
    }

    // ----- Import JSON (cross-platform: pure browser/WebView APIs) -----
    // Imported bosses persist under gem_custom_bosses and are merged ON TOP OF
    // the built-in defaults by id. Importing never touches the active-timer
    // store (gem-field-boss-targets) or the alert-toggle store (gem_boss_notify_prefs).
    const CUSTOM_BOSSES_KEY = 'gem_custom_bosses';
    // A boss entry is valid if it is an object carrying a usable id.
    function isValidBoss(b) {
        return !!b && typeof b === 'object' && b.id != null && String(b.id) !== '';
    }
    // Read + validate the persisted custom-boss store (array or { bosses: [...] }).
    function loadCustomBossesStore() {
        try {
            const raw = localStorage.getItem(CUSTOM_BOSSES_KEY);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.bosses) ? parsed.bosses : []);
            // 2026-12-06: the 12h tier (720 min) and 13h tier (780 min) were both
            // re-baselined to 11h (660 min). Bump any saved custom boss still on an
            // old value (idempotent) and persist the one-shot fix.
            let changed = false;
            const migrated = list.filter(isValidBoss).map(b => {
                if (b && (Number(b.respawnMaxMinutes) === 720 || Number(b.respawnMaxMinutes) === 780)) {
                    changed = true;
                    return Object.assign({}, b, { respawnMinMinutes: 660, respawnMaxMinutes: 660, respawnMinHours: 11, respawnMaxHours: 11, windowLabel: '11/13 hour' });
                }
                return b;
            });
            if (changed) saveCustomBossesStore(migrated);
            return migrated;
        } catch (e) { console.error('loadCustomBossesStore failed:', e); return []; }
    }
    function saveCustomBossesStore(list) {
        try { localStorage.setItem(CUSTOM_BOSSES_KEY, JSON.stringify(list)); }
        catch (e) { console.error('saveCustomBossesStore failed:', e); }
    }
    // Merge an incoming list onto a base list by id: incoming overrides the same
    // id, new ids are appended after. Base order is preserved; a fresh array is
    // returned (inputs are not mutated).
    function mergeBossesByBase(baseList, incomingList) {
        const map = new Map();
        (baseList || []).forEach(b => { if (isValidBoss(b)) map.set(String(b.id), b); });
        (incomingList || []).forEach(b => { if (isValidBoss(b)) map.set(String(b.id), b); });
        return [...map.values()];
    }
    // Recompute the live boss list: built-in defaults with custom bosses on top.
    function refreshBossesFromStore() {
        customBosses = loadCustomBossesStore();
        bosses = mergeBossesByBase(defaultBosses, customBosses);
        return bosses;
    }
    // Parse, validate, and merge a JSON boss file into the custom store, then
    // re-render the cards + tier tabs and fire a confirmation toast. Works the
    // same in the Windows .exe (Electron) and Android .apk (WebView) since it
    // only relies on JSON.parse + localStorage + the existing render helpers.
    function importBossesJson(text) {
        let parsed;
        try { parsed = JSON.parse(text); }
        catch (e) { showToast('Import failed', 'That file is not valid JSON.'); return { error: 'invalid-json' }; }

        let list;
        if (Array.isArray(parsed)) list = parsed;
        else if (parsed && Array.isArray(parsed.bosses)) list = parsed.bosses;
        else {
            showToast('Import failed', 'Expected a JSON array of bosses, or an object with a "bosses" array.');
            return { error: 'bad-shape' };
        }

        // Dedupe within the file by id (later entries win) and drop invalid rows.
        const byId = new Map();
        list.forEach(b => { if (isValidBoss(b)) byId.set(String(b.id), b); });
        if (byId.size === 0) {
            showToast('Import failed', 'No valid bosses found — each entry needs an "id".');
            return { error: 'no-valid-bosses' };
        }
        const imported = [...byId.values()];

        // Merge into the persistent custom store by id (incoming overrides same id).
        const mergedStore = mergeBossesByBase(loadCustomBossesStore(), imported);
        saveCustomBossesStore(mergedStore);

        // Apply on top of the built-in defaults and refresh the live view.
        refreshBossesFromStore();

        // Fill a default target for any brand-new boss id. Existing active timers
        // are left exactly as they are (ensureDefaults only writes ids that have none).
        ensureDefaults(Date.now());

        // Re-render boss cards + the dynamic region/tier tabs immediately.
        renderBosses(loadTargets(), Date.now());

        const newIds = imported.filter(b => !defaultBosses.some(d => String(d.id) === String(b.id))).length;
        showToast('Import complete', `${byId.size} boss(es) imported · ${mergedStore.length} custom total${newIds ? ` · ${newIds} new` : ''}.`);
        return { imported: byId.size, customTotal: mergedStore.length, newIds: newIds };
    }

    // ===== Guild Order picker (v1.1.0) =====
    // Tap a boss portrait to assign it the next order number (1, 2, 3, ...);
    // tap a numbered portrait to clear it. Numbers persist per device under
    // gem_boss_order as { "<bossId>": <n> }. "Copy Wave Order" renders the
    // numbered bosses that spawn within the next 30 minutes (plus unnumbered
    // in-window bosses after them) as plain text for the guild chat.
    const ORDER_KEY = 'gem_boss_order';
    function loadOrder() {
        try { const r = localStorage.getItem(ORDER_KEY); return r ? JSON.parse(r) : {}; }
        catch (e) { console.error('loadOrder failed:', e); return {}; }
    }
    function saveOrder(o) {
        try { localStorage.setItem(ORDER_KEY, JSON.stringify(o)); }
        catch (e) { console.error('saveOrder failed:', e); }
    }
    function toggleOrderNumber(bossId) {
        const order = loadOrder();
        const key = String(bossId);
        if (order[key] != null) {
            delete order[key];
            const remaining = Object.entries(order)
                .filter(([, rank]) => Number.isFinite(Number(rank)) && Number(rank) > 0)
                .sort((a, b) => Number(a[1]) - Number(b[1]));
            Object.keys(order).forEach(id => { delete order[id]; });
            remaining.forEach(([id], index) => { order[id] = index + 1; });
        }
        else {
            const max = Math.max(0, ...Object.values(order).map(Number).filter(Number.isFinite));
            order[key] = max + 1;
        }
        saveOrder(order);
        renderOrderModal();
        updateBossOrderBadges();
    }
    function clearOrder() {
        saveOrder({});
        renderOrderModal();
        updateBossOrderBadges();
    }
    // Keep saved priority order for the selected bosses, then append any
    // unnumbered bosses in the same window by nearest spawn.
    function orderedWaveList(maxMs, nowMs) {
        const now = Number.isFinite(nowMs) ? nowMs : Date.now();
        const targets = loadTargets();
        const order = loadOrder();
        const rows = bosses
            .map(b => {
                const target = targets[b.id];
                const remaining = target != null ? target - now : null;
                return { boss: b, target, remaining };
            })
            .filter(r => r.remaining != null && r.remaining > 0 && r.remaining <= maxMs);
        const numbered = rows
            .filter(r => order[String(r.boss.id)] != null)
            .sort((a, b) => (order[String(a.boss.id)] - order[String(b.boss.id)]));
        const unnumbered = rows
            .filter(r => order[String(r.boss.id)] == null)
            .sort((a, b) => a.target - b.target);
        return [...numbered, ...unnumbered];
    }
    function masterPriorityList(now) {
        const targets = loadTargets();
        const order = loadOrder();
        return bosses
            .map((boss, index) => {
                const priority = Number(order[String(boss.id)]);
                if (!Number.isFinite(priority) || priority <= 0) return null;
                const rawTarget = targets[boss.id];
                const target = rawTarget != null && Number.isFinite(Number(rawTarget))
                    ? Number(rawTarget)
                    : null;
                return {
                    boss,
                    index,
                    priority,
                    target,
                    remaining: target != null ? target - now : null
                };
            })
            .filter(Boolean)
            .sort((a, b) => a.priority - b.priority || a.index - b.index);
    }
    function copyWaveOrder(mode) {
        const now = Date.now();
        const full = mode === 'full';
        const masterList = masterPriorityList(now);
        const rows = full ? masterList
            : masterList.filter(r => r.remaining != null && r.remaining > 0 && r.remaining <= WAVE30_MS);
        const lines = rows.length
            ? rows.map((r, i) => {
                const timing = r.remaining != null
                    ? ` (in ${Math.max(0, Math.ceil(r.remaining / MINUTE_MS))} min)`
                    : ' (timer unset)';
                const listNumber = full ? r.priority : i + 1;
                return `${listNumber}. ${r.boss.name}${timing}`;
            })
            : [full
                ? 'No bosses selected in the master priority order.'
                : 'No selected bosses spawn within 30 minutes.'];
        const title = full ? 'GEM Full Boss Order' : 'GEM Current Wave Order';
        const text = `${title} (${new Date().toLocaleTimeString()})\n` + lines.join('\n');
        const done = () => showToast('Guild Order', full
            ? 'Full saved priority order copied to clipboard.'
            : 'Current wave order copied to clipboard.');
        const fail = () => showToast('Guild Order', 'Copy failed — clipboard unavailable.');
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(done, fail);
        } else {
            try {
                const ta = document.createElement('textarea');
                ta.value = text;
                document.body.appendChild(ta);
                ta.select();
                const ok = document.execCommand('copy');
                document.body.removeChild(ta);
                ok ? done() : fail();
            } catch (e) { fail(); }
        }
    }

    function renderOrderGrid() {
        const order = loadOrder();
        return bosses.map(b => {
            const num = order[String(b.id)];
            const src = portraitSrc(b);
            const name = escapeHtml(b.name);
            return `<button type="button" class="order-portrait-btn${num != null ? ' order-portrait-btn--active' : ''}"
                data-boss-id="${escapeHtml(b.id)}" aria-pressed="${num != null ? 'true' : 'false'}"
                title="${num != null ? `Order #${num} - tap to clear` : 'Tap to assign order'}"
                onclick="fieldBosses.toggleOrderNumber('${escapeHtml(b.id)}')">
                <span class="order-badge">${num != null ? '#' + num : '+'}</span>
                ${src ? `<img class="order-portrait" src="${src}" alt="${name}" onerror="this.style.display='none';">` : ''}
                <span class="order-name">${name}</span>
            </button>`;
        }).join('');
    }
    function renderOrderWaveList() {
        const order = loadOrder();
        const rows = orderedWaveList(30 * MINUTE_MS);
        if (!rows.length) {
            return '<div class="order-wave-empty">No bosses are due within 30 minutes. Sync a boss timer, then copy the order for your guild.</div>';
        }
        return `<ol class="order-wave-list">` + rows.map(r => {
            const num = order[String(r.boss.id)];
            const mins = r.remaining != null ? Math.max(0, Math.ceil(r.remaining / MINUTE_MS)) : '?';
            const orderTag = num != null ? `<span class="order-badge order-badge--inline">#${num}</span>` : '';
            return `<li>${orderTag}${escapeHtml(r.boss.name)} <span class="order-wave-time">${mins} min</span></li>`;
        }).join('') + `</ol>`;
    }
    function updateBossOrderBadges() {
        const order = loadOrder();
        document.querySelectorAll('#bosses .boss-card').forEach(card => {
            const wrapper = card.querySelector('.boss-portrait-wrapper');
            if (!wrapper) return;
            const id = String(card.getAttribute('data-boss-id'));
            const savedRank = Number(order[id]);
            const rank = Number.isFinite(savedRank) && savedRank > 0 ? savedRank : null;
            let badge = wrapper.querySelector('.boss-order-badge');
            if (rank != null) {
                if (!badge) {
                    badge = document.createElement('span');
                    badge.className = 'boss-order-badge';
                    badge.setAttribute('aria-label', `Master priority #${rank}`);
                    wrapper.appendChild(badge);
                }
                badge.textContent = `#${rank}`;
                badge.setAttribute('aria-label', `Master priority #${rank}`);
            } else if (badge) {
                badge.remove();
            }
        });
        const wave = document.getElementById('order-wave-list');
        if (wave) wave.innerHTML = renderOrderWaveList();
    }
    function renderOrderModal() {
        const grid = document.getElementById('order-grid');
        if (grid) grid.innerHTML = renderOrderGrid();
        const wave = document.getElementById('order-wave-list');
        if (wave) wave.innerHTML = renderOrderWaveList();
    }
    function switchMainTab(tab) {
        const showOrder = tab === 'guild-order';
        const timers = document.getElementById('timers-view');
        const order = document.getElementById('guild-order-view');
        if (timers) timers.hidden = showOrder;
        if (order) order.hidden = !showOrder;
        ['timers', 'guild-order'].forEach(name => {
            const button = document.getElementById(`main-tab-${name}`);
            if (!button) return;
            const active = name === (showOrder ? 'guild-order' : 'timers');
            button.classList.toggle('active', active);
            button.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        if (showOrder) renderOrderModal();
    }
    function openOrderModal() {
        switchMainTab('guild-order');
    }
    function closeOrderModal() {
        switchMainTab('timers');
    }
    let orderListenersBound = false;
    function bindOrderModalListeners() {
        if (orderListenersBound) return;
        orderListenersBound = true;
        document.querySelectorAll('.main-tab-btn[data-main-tab]').forEach(button => {
            button.addEventListener('click', () => switchMainTab(button.getAttribute('data-main-tab')));
        });
        const clear = document.getElementById('order-clear-btn');
        if (clear) clear.addEventListener('click', clearOrder);
        const copyCurrent = document.getElementById('order-copy-current-btn');
        if (copyCurrent) copyCurrent.addEventListener('click', () => copyWaveOrder('current'));
        const copyFull = document.getElementById('order-copy-full-btn');
        if (copyFull) copyFull.addEventListener('click', () => copyWaveOrder('full'));
    }

    // ----- Data loading (IPC preferred, fetch fallback) -----
    async function loadBosses() {
        if (defaultBosses.length) return bosses; // base data already loaded
        let data = null;
        try { data = await window.gemApi.loadBossData(); }
        catch (e) { console.error('loadBossData failed:', e); }
        if (!data || !data.bosses) {
            try {
                const r = await fetch('gem_boss_timers.json');
                if (r && r.ok) data = await r.json();
            } catch (e2) { console.error('fetch fallback failed:', e2); }
        }
        defaultBosses = (data && data.bosses) || [];
        if (data) {
            const anchor = Date.parse(data.epochAnchor || '');
            epochAnchor = isFinite(anchor) ? anchor : null;
        }
        refreshBossesFromStore(); // merge gem_custom_bosses on top of the defaults
        return bosses;
    }

    // ----- Boot (idempotent; renderer.js also calls renderFieldBosses) -----
    function renderFieldBosses() {
        if (bootPromise) return bootPromise;
        bootPromise = (async function () {
            const now = Date.now();
            await loadBosses();
            migrateGroupBTargets(Date.now());
            ensureDefaults(now); // fill missing targets from the epoch anchor (Fix 1)
            bindSyncModalListeners();
            bindOrderModalListeners();
            autoRollExpired(now);
            renderBosses(loadTargets(), now);
            startTick(); // start the 1s countdown tick (Fix 2)
            // Re-sync Android background alarms with persisted boss targets (no-op on Electron).
            if (window.__gemResyncAlarms) { window.__gemResyncAlarms(); }
        })();
        return bootPromise;
    }

    // ----- Public API (namespaced + flat inline-handler globals) -----
    window.fieldBosses = {
        renderFieldBosses,
        startTick,
        stopTick,
        tick,
        openSyncTimerModal,
        closeSyncModal,
        saveSyncTime,
        resetBossTimer,
        switchBossTab,
        parseDurationToMs,
        // Notification prefs (per-boss bell + tier quick-toggles):
        toggleBossNotify,
        toggleTierNotify,
        isNotifyEnabled,
        setBossNotify,
        refreshNotifyUI,
        getBosses: () => bosses.slice(),
        getBossTargets: loadTargets,
        getAlertLeadTime: () => earlyAlertMinutes,
        setAlertLeadTime,
        // Exposed for programmatic use / regression tests:
        applySyncCascade,
        tierMs,
        defaultTargetTime,
        nextFixedSlotMs,
        isOnFixedSlotMs,
        nearestFixedSlotMs,
        previousFixedSlotMs,
        snapSyncTargetTime,
        autoRollExpired,
        isCanonicalGroupBTarget,
        nextCanonicalGroupBTarget,
        migrateGroupBTargets,
        getGroupBDiagnostics,
        formatGroupBDiagnostics,
        roundToWave30Min,
        defaultNotifyOn,
        tierState,
        // Guild Order picker (v1.1.0):
        loadOrder,
        saveOrder,
        toggleOrderNumber,
        clearOrder,
        orderedWaveList,
        copyWaveOrder,
        openOrderModal,
        closeOrderModal,
        switchMainTab,
        renderOrderModal,
        // Dynamic tiers: unique respawnMaxMinutes (ascending) + label format
        tierMinutesList,
        formatTierLabel,
        // Bucket grouping (±5 min) for tabs, alerts, and group headers
        computeTierBuckets,
        tierBuckets,
        bossBucketMinutes,
        // Condensed tier-grouped spawn alert (batching + labels)
        announceSpawnsBatched,
        // Alert primitives (reused by the Test Alert button + timer-card alerts):
        playChime,
        showToast,
        sendWindowsNotification,
        // Sound settings (chime preset + volume, persisted in localStorage):
        setChimePreset,
        setChimeVolume,
        getChimePrefs,
        // Import JSON (cross-platform file import; see importBossesJson):
        importBossesJson,
        // Exposed for regression tests:
        isValidBoss,
        mergeBossesByBase,
        loadCustomBossesStore
    };
    window.openSyncTimerModal = openSyncTimerModal;
    window.closeSyncModal = closeSyncModal;
    window.saveSyncTime = saveSyncTime;
    window.resetBossTimer = resetBossTimer;
    window.renderBosses = renderBosses;
    window.switchBossTab = switchBossTab;
    window.startTick = startTick;
    window.toggleBossNotify = toggleBossNotify;
    window.toggleTierNotify = toggleTierNotify;
    window.toggleOrderNumber = toggleOrderNumber;

    // Self-boot fallback.
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => { renderFieldBosses(); });
    } else {
        renderFieldBosses();
    }
})();

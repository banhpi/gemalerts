// Weekly Schedule helpers - GEM Alerts
// Pure, framework-free helpers for weekly/daily timer schedules:
//   - nextWeeklyOccurrence(day, hour, minute, nowMs)  -> next local occurrence, auto-rolls +7 days
//   - nextDailyOccurrence(hour, minute, nowMs)        -> next daily occurrence, +1 day roll
//   - buildTimer / rollTimer                          -> pure timer object builders (no DOM)
//   - getEmblemSvg(category)                          -> inline antique-gold SVG emblems
// Loaded as a plain <script> (window.weeklySchedule); dual-exported for Node smoke tests.

(function (root) {
    'use strict';

    const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

    // Antique-gold palette (matches --gold-accent: #d4af37 in styles.css)
    const GOLD = '#d4af37';
    const GOLD_DARK = '#8a6d1f';
    const GOLD_LIGHT = '#e8cf6f';
    const NAVY = '#162033';
    const DEEP_NAVY = '#0d1321';

    function pad2(n) { return String(n).padStart(2, '0'); }
    function isValidDay(day) { return Number.isInteger(day) && day >= 0 && day <= 6; }
    function isValidTime(hour, minute) {
        return Number.isInteger(hour) && hour >= 0 && hour <= 23
            && Number.isInteger(minute) && minute >= 0 && minute <= 59;
    }

    // 'HH:MM' -> { hour, minute } | null
    function parseTime(value) {
        if (typeof value !== 'string') return null;
        const m = value.trim().match(/^(\d{1,2}):(\d{2})$/);
        if (!m) return null;
        const hour = Number(m[1]);
        const minute = Number(m[2]);
        return isValidTime(hour, minute) ? { hour: hour, minute: minute } : null;
    }

    // Next occurrence of a weekly slot (local wall-clock time), strictly after `nowMs`.
    // If today's slot has already passed, it rolls forward to the same weekday next week.
    function nextWeeklyOccurrence(day, hour, minute, nowMs) {
        if (!isValidDay(day) || !isValidTime(hour, minute)) {
            throw new Error('Invalid weekly schedule (day 0-6, hour 0-23, minute 0-59)');
        }
        const now = new Date(nowMs);
        let target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
        // Walk forward (at most 7 days) until the next occurrence on the requested
        // weekday strictly after `now`. If today's slot has passed, this naturally
        // rolls forward (e.g. up to +7 days) without overshooting.
        for (let i = 0; i < 8; i++) {
            if (target.getDay() === day && target.getTime() > nowMs) break;
            target.setDate(target.getDate() + 1);
        }
        return target.getTime();
    }

    // Next daily occurrence, strictly after `nowMs` (rolls +1 day when the slot has passed).
    function nextDailyOccurrence(hour, minute, nowMs) {
        if (!isValidTime(hour, minute)) {
            throw new Error('Invalid daily schedule (hour 0-23, minute 0-59)');
        }
        const now = new Date(nowMs);
        const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
        if (target.getTime() <= now.getTime()) {
            target.setDate(target.getDate() + 1);
        }
        return target.getTime();
    }

    // 'day' may be a single weekday (0-6), an array of weekdays (multi-day weekly),
    // or null (daily).
    function formatScheduleLabel(day, hour, minute) {
        if (!isValidTime(hour, minute)) return 'Custom schedule';
        const time = pad2(hour) + ':' + pad2(minute);
        const days = Array.isArray(day)
            ? day.filter(function (d) { return isValidDay(d); })
            : (isValidDay(day) ? [day] : []);
        if (days.length === 7) return 'Every day \u00b7 ' + time;
        if (days.length > 0) {
            const names = days.slice().sort(function (a, b) { return a - b; })
                .map(function (d) { return DAY_NAMES[d]; });
            return 'Every ' + names.join(', ') + ' \u00b7 ' + time;
        }
        return 'Every day \u00b7 ' + time;
    }

    function formatCountdown(diffMs) {
        const total = Math.max(0, Math.floor(diffMs / 1000));
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        return pad2(h) + ':' + pad2(m) + ':' + pad2(s);
    }

    function formatEventDate(ms) {
        const d = new Date(ms);
        return DAY_NAMES[d.getDay()].slice(0, 3) + ' ' + pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1)
            + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }

    // Next occurrence on ANY of the given weekdays, strictly after nowMs.
    function nextMultiDayOccurrence(days, hour, minute, nowMs) {
        return days.reduce(function (best, day) {
            const t = nextWeeklyOccurrence(day, hour, minute, nowMs);
            return (best == null || t < best) ? t : best;
        }, null);
    }

    // Build a timer object from a weekly (day/days != null) or daily schedule (pure, no DOM).
    // opts.days may be an array of weekdays (multi-day weekly); opts.day is the legacy single day.
    function buildTimer(opts) {
        const nowMs = opts.nowMs != null ? opts.nowMs : Date.now();
        const base = {
            name: String(opts.name || 'Faction Event'),
            category: opts.category || 'faction-war',
            warnings: ['before-start', 'at-start', 'after-start'],
            notes: String(opts.notes || ''),
            createdAt: nowMs,
            updatedAt: nowMs
        };
        const days = Array.isArray(opts.days) && opts.days.length
            ? opts.days.filter(function (d) { return isValidDay(d); })
            : (isValidDay(opts.day) ? [opts.day] : null);
        if (days && days.length) {
            return Object.assign(base, {
                type: 'weekly',
                schedule: 'weekly',
                day: days[0],
                days: days,
                hour: opts.hour,
                minute: opts.minute,
                targetTime: nextMultiDayOccurrence(days, opts.hour, opts.minute, nowMs)
            });
        }
        return Object.assign(base, {
            type: 'daily',
            schedule: 'daily',
            hour: opts.hour,
            minute: opts.minute,
            targetTime: nextDailyOccurrence(opts.hour, opts.minute, nowMs)
        });
    }

    // Advance a timer to its next occurrence and return a NEW object (pure).
    // weekly -> same weekday next week (+7 days); daily -> next day (+1 day).
    function rollTimer(timer, nowMs) {
        if (!timer || typeof timer.targetTime !== 'number') {
            throw new Error('Invalid timer (expected { targetTime: number })');
        }
        const now = nowMs != null ? nowMs : Date.now();
        let targetTime = null;
        if (timer.schedule === 'weekly' && isValidTime(timer.hour, timer.minute)) {
            const days = Array.isArray(timer.days) && timer.days.length
                ? timer.days.filter(function (d) { return isValidDay(d); })
                : (isValidDay(timer.day) ? [timer.day] : null);
            if (days && days.length) {
                targetTime = nextMultiDayOccurrence(days, timer.hour, timer.minute, now);
            }
        } else if (isValidTime(timer.hour, timer.minute)) {
            targetTime = nextDailyOccurrence(timer.hour, timer.minute, now);
        }
        const next = Object.assign({}, timer, { updatedAt: now });
        if (targetTime != null) next.targetTime = targetTime;
        return next;
    }

    // ---------------------------------------------------------------- emblems
    // Faction War: crossed swords behind a gold-rimmed shield with a chevron crest.
    const WAR_EMBLEM = [
        '<svg viewBox="0 0 96 96" role="img" aria-label="Faction War emblem" xmlns="http://www.w3.org/2000/svg">',
        '  <g transform="rotate(45 48 48)" stroke="' + GOLD_DARK + '" stroke-width="1">',
        '    <polygon points="45,8 51,8 51,64 48,71 45,64" fill="' + GOLD_LIGHT + '"/>',
        '    <rect x="35" y="64" width="26" height="5" rx="2" fill="' + GOLD + '"/>',
        '    <rect x="45" y="69" width="6" height="13" rx="2" fill="' + GOLD + '"/>',
        '    <circle cx="48" cy="85" r="3.5" fill="' + GOLD + '"/>',
        '  </g>',
        '  <g transform="rotate(-45 48 48)" stroke="' + GOLD_DARK + '" stroke-width="1">',
        '    <polygon points="45,8 51,8 51,64 48,71 45,64" fill="' + GOLD_LIGHT + '"/>',
        '    <rect x="35" y="64" width="26" height="5" rx="2" fill="' + GOLD + '"/>',
        '    <rect x="45" y="69" width="6" height="13" rx="2" fill="' + GOLD + '"/>',
        '    <circle cx="48" cy="85" r="3.5" fill="' + GOLD + '"/>',
        '  </g>',
        '  <path d="M48 24 C58 29 66 30 73 30 C73 47 64 62 48 73 C32 62 23 47 23 30 C30 30 38 29 48 24 Z" fill="' + NAVY + '" stroke="' + GOLD + '" stroke-width="2.5"/>',
        '  <path d="M34 40 L48 50 L62 40 L62 48 L48 58 L34 48 Z" fill="' + GOLD + '"/>',
        '  <circle cx="48" cy="33" r="3" fill="' + GOLD + '"/>',
        '</svg>'
    ].join('');

    // Faction Dungeon: crenellated fortress with arched gate and torch.
    const DUNGEON_EMBLEM = [
        '<svg viewBox="0 0 96 96" role="img" aria-label="Faction Dungeon emblem" xmlns="http://www.w3.org/2000/svg">',
        '  <rect x="14" y="34" width="14" height="8" fill="' + NAVY + '" stroke="' + GOLD + '" stroke-width="2"/>',
        '  <rect x="14" y="42" width="14" height="34" fill="' + NAVY + '" stroke="' + GOLD + '" stroke-width="2"/>',
        '  <rect x="68" y="34" width="14" height="8" fill="' + NAVY + '" stroke="' + GOLD + '" stroke-width="2"/>',
        '  <rect x="68" y="42" width="14" height="34" fill="' + NAVY + '" stroke="' + GOLD + '" stroke-width="2"/>',
        '  <rect x="28" y="26" width="40" height="50" fill="' + NAVY + '" stroke="' + GOLD + '" stroke-width="2.5"/>',
        '  <rect x="28" y="16" width="9" height="12" fill="' + NAVY + '" stroke="' + GOLD + '" stroke-width="2"/>',
        '  <rect x="43.5" y="16" width="9" height="12" fill="' + NAVY + '" stroke="' + GOLD + '" stroke-width="2"/>',
        '  <rect x="59" y="16" width="9" height="12" fill="' + NAVY + '" stroke="' + GOLD + '" stroke-width="2"/>',
        '  <path d="M40 76 L40 58 A8 8 0 0 1 56 58 L56 76 Z" fill="' + DEEP_NAVY + '" stroke="' + GOLD + '" stroke-width="2"/>',
        '  <circle cx="48" cy="43" r="5" fill="' + GOLD + '"/>',
        '  <circle cx="48" cy="43" r="2" fill="' + GOLD_LIGHT + '"/>',
        '</svg>'
    ].join('');

    // Land of Dead (Night): crescent moon over a starry deep-navy field.
    const NIGHT_EMBLEM = [
        '<svg viewBox="0 0 96 96" role="img" aria-label="Land of Dead (Night) emblem" xmlns="http://www.w3.org/2000/svg">',
        '  <circle cx="48" cy="48" r="45" fill="' + DEEP_NAVY + '" stroke="' + GOLD + '" stroke-width="2.5"/>',
        '  <circle cx="26" cy="28" r="2" fill="' + GOLD_LIGHT + '"/>',
        '  <circle cx="38" cy="20" r="1.4" fill="' + GOLD_LIGHT + '"/>',
        '  <circle cx="20" cy="48" r="1.4" fill="' + GOLD_LIGHT + '"/>',
        '  <circle cx="30" cy="66" r="1.8" fill="' + GOLD_LIGHT + '"/>',
        '  <circle cx="44" cy="80" r="1.4" fill="' + GOLD_LIGHT + '"/>',
        '  <circle cx="58" cy="48" r="24" fill="' + GOLD + '"/>',
        '  <circle cx="65" cy="42" r="19" fill="' + DEEP_NAVY + '"/>',
        '</svg>'
    ].join('');

    // Returns the inline emblem SVG for a faction category, or null for other types.
    function getEmblemSvg(category) {
        if (category === 'faction-war') return WAR_EMBLEM;
        if (category === 'faction-dungeon') return DUNGEON_EMBLEM;
        if (category === 'lod-night') return NIGHT_EMBLEM;
        return null;
    }

    const api = {
        DAY_NAMES: DAY_NAMES,
        parseTime: parseTime,
        nextWeeklyOccurrence: nextWeeklyOccurrence,
        nextDailyOccurrence: nextDailyOccurrence,
        formatScheduleLabel: formatScheduleLabel,
        formatCountdown: formatCountdown,
        formatEventDate: formatEventDate,
        buildTimer: buildTimer,
        rollTimer: rollTimer,
        getEmblemSvg: getEmblemSvg
    };

    // Dual export: Node (module.exports) and browser (window.weeklySchedule).
    if (typeof module !== 'undefined' && typeof module.exports !== 'undefined') {
        module.exports = api;
    }
    if (root) {
        root.weeklySchedule = api;
    }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
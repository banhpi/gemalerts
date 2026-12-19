// GEM Alerts dashboard configuration. Boss route order is the fallback order;
// saved Guild Order priorities take precedence over this list.
const BOSS_GROUPS = [
    {
        id: 'A',
        name: 'Group A',
        intervalMinutes: 30,
        regions: ['Cite de Reboldeaux'],
        bosses: [
            { id: 220001, name: 'Hill Giant', icon: 'boss_icons/220001.png' },
            { id: 220002, name: 'Cerbera', icon: 'boss_icons/220002.png' },
            { id: 220003, name: "Bird's Nest Head Giant", icon: 'boss_icons/220003.png' },
            { id: 220004, name: 'Silk Hat Giant', icon: 'boss_icons/220004.png' }
        ]
    },
    {
        id: 'B',
        name: 'Group B',
        intervalMinutes: 600,
        regions: ['The Port of Coimbra', 'Cite de Reboldeaux'],
        bosses: [
            { id: 220005, name: 'Phobitan Chieftain', icon: 'boss_icons/220005.png' },
            { id: 220006, name: 'Pollux', icon: 'boss_icons/220006.png' },
            { id: 220007, name: 'Castor', icon: 'boss_icons/220007.png' },
            { id: 220008, name: 'Merman Chieftain', icon: 'boss_icons/220008.png' },
            { id: 220009, name: 'Nojiyar Captain', icon: 'boss_icons/220009.png' },
            { id: 220010, name: 'Fajiyar Captain', icon: 'boss_icons/220010.png' },
            { id: 220011, name: 'Balanche', icon: 'boss_icons/220011.png' },
            { id: 220019, name: 'Captain Scharffenberger', icon: 'boss_icons/220019.png' },
            { id: 220020, name: 'Big Cockatrice', icon: 'boss_icons/220020.png' }
        ]
    },
    {
        id: 'C',
        name: 'Group C',
        intervalMinutes: 660,
        regions: ['City of Auch', 'Los Toldos'],
        clockSlots: { times: ['07:00', '18:00'], utcOffsetHours: -5 },
        bosses: [
            { id: 220012, name: 'Sunflower Pond Monkey', icon: 'boss_icons/220012.png' },
            { id: 220022, name: 'Muertos Chief', icon: 'boss_icons/220022.png' },
            { id: 250519, name: 'Mighty Victor', level: 84, icon: 'boss_icons/250519.png' },
            { id: 220015, name: 'Hollow Knight Footman', level: 82, icon: 'boss_icons/220015.png' }
        ]
    }
];

const DEFAULT_FACTION_WAR = {
    day: 5,
    time: '19:00',
    timeZone: 'America/New_York',
    durationMinutes: 80
};

const FACTION_WAR_PHASES = [
    { id: 'registration', label: 'REGISTRATION', startMinute: 0, endMinute: 50, targetLabel: 'Registration closes', badgeClass: 'is-registration' },
    { id: 'assigning', label: 'ASSIGNING TEAMS', startMinute: 50, endMinute: 55, targetLabel: 'War starts', badgeClass: 'is-assigning-teams' },
    { id: 'active', label: 'WAR ACTIVE', startMinute: 55, endMinute: 80, targetLabel: 'War ends', badgeClass: 'is-war-active' }
];

const WORLD_EVENTS = [
    {
        id: 'lod-night',
        name: 'Land of the Dead: Night',
        days: [6, 0],
        time: '09:00',
        timeZone: 'America/New_York',
        durationMinutes: 60
    }
];

(function () {
    'use strict';

    const MINUTE_MS = 60000;
    const HOUR_MS = 3600000;
    const STORAGE = {
        hidden: 'gem.dashboard.hiddenBosses',
        showHidden: 'gem.dashboard.showHidden',
        war: 'gem.dashboard.factionWar',
        dungeonRuns: 'gem.dashboard.dungeonRuns',
        alerts: 'gem.dashboard.alerts',
        alerted: 'gem.dashboard.alerted',
        alertLead: 'gem-alert-lead-minutes'
    };
    const REGION_LABELS = {
        'Cite de Reboldeaux': 'Reboldeaux',
        'The Port of Coimbra': 'Coimbra',
        'City of Auch': 'Auch',
        'Los Toldos': 'Los Toldos'
    };
    const DUNGEON_ACTIVE_MINUTES = 120;
    // Boss group active windows (minutes after spawn the group shows ACTIVE).
    const BOSS_ACTIVE_WINDOW_MINUTES = { A: 5, B: 20, C: 30 };
    let bossData = [];
    let hiddenBosses = new Set();
    let showHidden = false;
    let dungeonRuns = [];
    let tickHandle = null;
    let editingRunId = null;

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, char =>
            ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
    }

    function readJson(key, fallback) {
        try {
            const value = localStorage.getItem(key);
            return value == null ? fallback : JSON.parse(value);
        } catch (error) {
            console.error(`Unable to read ${key}:`, error);
            return fallback;
        }
    }

    function writeJson(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch (error) {
            console.error(`Unable to save ${key}:`, error);
        }
    }

    function loadHiddenBosses() {
        const saved = readJson(STORAGE.hidden, []);
        return new Set(Array.isArray(saved) ? saved.map(String) : []);
    }

    function bossMetadata(id) {
        return bossData.find(data => String(data.id) === String(id));
    }

    function portraitPath(boss) {
        return bossMetadata(boss.id)?.icon || boss.icon;
    }

    function getBossesByPriority() {
        const order = window.fieldBosses.loadOrder();
        let fallbackIndex = 0;
        return BOSS_GROUPS.flatMap(group => group.bosses.map(boss => {
            const metadata = bossMetadata(boss.id);
            return {
                ...boss,
                icon: portraitPath(boss),
                groupId: group.id,
                region: metadata?.region || '',
                level: metadata?.level ?? boss.level,
                savedPriority: Number(order[String(boss.id)]),
                fallbackIndex: fallbackIndex++
            };
        })).sort((a, b) => {
            const aRanked = Number.isFinite(a.savedPriority) && a.savedPriority > 0;
            const bRanked = Number.isFinite(b.savedPriority) && b.savedPriority > 0;
            if (aRanked && bRanked) return a.savedPriority - b.savedPriority || a.fallbackIndex - b.fallbackIndex;
            if (aRanked) return -1;
            if (bRanked) return 1;
            return a.fallbackIndex - b.fallbackIndex;
        });
    }

    function groupBosses(group) {
        const order = window.fieldBosses.loadOrder();
        return group.bosses.map((boss, index) => {
            const metadata = bossMetadata(boss.id);
            return {
                ...boss,
                icon: portraitPath(boss),
                region: metadata?.region || '',
                level: metadata?.level ?? boss.level,
                priority: Number(order[String(boss.id)]),
                index
            };
        }).sort((a, b) => {
            const aRanked = Number.isFinite(a.priority) && a.priority > 0;
            const bRanked = Number.isFinite(b.priority) && b.priority > 0;
            if (aRanked && bRanked) return a.priority - b.priority || a.index - b.index;
            if (aRanked) return -1;
            if (bRanked) return 1;
            return a.index - b.index;
        });
    }

    function formatInterval(minutes) {
        if (minutes === 660) return '11/13 hour';
        if (minutes % 60 === 0) return `${minutes / 60}h`;
        return `${minutes}m`;
    }

    function formatCountdown(ms) {
        const total = Math.max(0, Math.floor(ms / 1000));
        const hours = Math.floor(total / 3600);
        const minutes = Math.floor((total % 3600) / 60);
        const seconds = total % 60;
        return [hours, minutes, seconds].map(part => String(part).padStart(2, '0')).join(':');
    }

    function zoneParts(timestamp, timeZone) {
        const date = new Date(timestamp);
        if (!Number.isFinite(date.getTime())) return null;
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hourCycle: 'h23'
        }).formatToParts(date);
        return Object.fromEntries(parts.filter(part => part.type !== 'literal')
            .map(part => [part.type, Number(part.value)]));
    }

    function addCalendarDays(date, days) {
        const value = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
        return { year: value.getUTCFullYear(), month: value.getUTCMonth() + 1, day: value.getUTCDate() };
    }

    function wallTimeToEpoch(date, hour, minute, timeZone) {
        const target = Date.UTC(date.year, date.month - 1, date.day, hour, minute, 0);
        let guess = target;
        for (let attempt = 0; attempt < 4; attempt++) {
            const actual = zoneParts(guess, timeZone);
            if (!actual) return null;
            const represented = Date.UTC(actual.year, actual.month - 1, actual.day,
                actual.hour, actual.minute, actual.second);
            guess += target - represented;
        }
        const actual = zoneParts(guess, timeZone);
        if (!actual) return null;
        if (actual.year !== date.year || actual.month !== date.month || actual.day !== date.day
            || actual.hour !== hour || actual.minute !== minute) return null;
        return guess;
    }

    function scheduleOccurrences(schedule, now) {
        const [hour, minute] = schedule.time.split(':').map(Number);
        const currentDate = zoneParts(now, schedule.timeZone);
        if (!currentDate) return [];
        const occurrences = [];
        for (let offset = -1; offset <= 8; offset++) {
            const date = addCalendarDays(currentDate, offset);
            const weekday = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
            if (!schedule.days.includes(weekday)) continue;
            const startsAt = wallTimeToEpoch(date, hour, minute, schedule.timeZone);
            if (startsAt != null) occurrences.push(startsAt);
        }
        return occurrences.sort((a, b) => a - b);
    }

    function getScheduleOccurrence(schedule, now) {
        const occurrences = scheduleOccurrences(schedule, now);
        const duration = Number(schedule.durationMinutes || 0) * MINUTE_MS;
        const active = occurrences.find(start => start <= now && now < start + duration);
        if (active != null) return { startsAt: active, active: true };
        const next = occurrences.find(start => start > now);
        return next == null ? null : { startsAt: next, active: false };
    }

    function formatTime(timestamp, timeZone) {
        return new Intl.DateTimeFormat('en-US', {
            timeZone,
            hour: 'numeric',
            minute: '2-digit',
            hour12: true
        }).format(new Date(timestamp));
    }

    function formatTimeWithZone(timestamp, timeZone) {
        const zone = timeZone === 'America/New_York'
            ? 'ET'
            : timeZone === 'Etc/GMT+5' ? 'EST' : 'local';
        return `${formatTime(timestamp, timeZone)} ${zone}`;
    }

    function bossGroupTarget(group, now) {
        const targets = window.fieldBosses.getBossTargets();
        const candidates = group.bosses.map(boss => {
            const target = Number(targets[boss.id]);
            if (Number.isFinite(target) && target > now) return target;
            const data = bossData.find(item => String(item.id) === String(boss.id));
            if (group.clockSlots && data) return window.fieldBosses.nextFixedSlotMs(data, now);
            return Number.isFinite(target) ? target : null;
        }).filter(Number.isFinite);
        return candidates.length ? Math.min(...candidates) : null;
    }

    function bossGroupBellState(group) {
        const states = group.bosses.map(boss => {
            const data = bossData.find(item => String(item.id) === String(boss.id));
            return data ? window.fieldBosses.isNotifyEnabled(data) : false;
        });
        return {
            enabled: states.every(Boolean),
            mixed: states.some(Boolean) && !states.every(Boolean)
        };
    }

    function visibleBossGroups(hidden = hiddenBosses) {
        return BOSS_GROUPS.filter(group =>
            group.bosses.some(boss => !hidden.has(String(boss.id))));
    }

    function getVisibleBossGroupIds(hidden = hiddenBosses) {
        return visibleBossGroups(hidden).map(group => group.id);
    }

    // Most recent spawn time (<= now) for a single boss. Periodic tiers: the
    // stored next target minus one period (auto-roll guarantees target - period
    // <= now < target). Group C fixed slots: the most recent clock slot <= now.
    function bossLastSpawn(boss, now, targets) {
        const data = bossData.find(item => String(item.id) === String(boss.id));
        if (!data) return null;
        const target = Number(targets[String(boss.id)]);
        if (!Number.isFinite(target) || target <= now) return null;
        if (data.clockSlots) {
            return window.fieldBosses.previousFixedSlotMs(data, now);
        }
        const period = window.fieldBosses.tierMs(data);
        if (!period) return null;
        return target - period;
    }

    // Boss groups currently inside their post-spawn ACTIVE window. A group is
    // eligible only when it has at least one visible (non-hidden) boss.
    function activeBossGroups(now, hidden = hiddenBosses) {
        const targets = window.fieldBosses.getBossTargets();
        return BOSS_GROUPS.filter(group => {
            const hasVisible = group.bosses.some(boss => !hidden.has(String(boss.id)));
            if (!hasVisible) return false;
            const windowMs = (BOSS_ACTIVE_WINDOW_MINUTES[group.id] || 0) * MINUTE_MS;
            return group.bosses.some(boss => {
                if (hidden.has(String(boss.id))) return false;
                const spawn = bossLastSpawn(boss, now, targets);
                return spawn != null && now - spawn >= 0 && now - spawn < windowMs;
            });
        });
    }

    // "GROUP B" / "GROUP B AND C" / "GROUP A, B, AND C".
    function formatActiveGroupLabel(active) {
        const ids = active.map(group => group.id);
        if (ids.length === 1) return `GROUP ${ids[0]}`;
        if (ids.length === 2) return `GROUP ${ids[0]} AND ${ids[1]}`;
        return `GROUP ${ids.slice(0, -1).join(', ')}, AND ${ids[ids.length - 1]}`;
    }

    function isBossAlertEligible(bossId, hidden = hiddenBosses) {
        const group = BOSS_GROUPS.find(item =>
            item.bosses.some(boss => String(boss.id) === String(bossId)));
        return !group || visibleBossGroups(hidden).includes(group);
    }

    function renderBossHero(now) {
        const visibleGroups = visibleBossGroups();
        const hero = document.getElementById('boss-soonest');
        if (!hero) return;
        if (!visibleGroups.length) {
            if (hero.dataset.signature !== 'all-hidden') {
                hero.dataset.signature = 'all-hidden';
                hero.innerHTML = '<div class="hero-caption">SOONEST</div><div class="dashboard-empty">All Boss Groups Hidden</div>';
            }
            return;
        }
        const candidates = visibleGroups.map(group => ({
            group,
            target: bossGroupTarget(group, now)
        })).filter(row => row.target != null).sort((a, b) => a.target - b.target);
        if (!candidates.length) {
            if (hero.dataset.signature !== 'timers-unavailable') {
                hero.dataset.signature = 'timers-unavailable';
                hero.innerHTML = '<div class="dashboard-empty">Boss timers are not available.</div>';
            }
            return;
        }
        const active = activeBossGroups(now);
        if (active.length) {
            const signature = `boss-active:${active.map(group => group.id).join(',')}`;
            if (hero.dataset.signature !== signature) {
                hero.dataset.signature = signature;
                hero.innerHTML = `
                    <div class="hero-caption">ACTIVE</div>
                    <span class="status-badge is-active">ACTIVE</span>
                    <div class="hero-subtitle">${escapeHtml(formatActiveGroupLabel(active))}</div>`;
            }
            return;
        }
        const { group, target } = candidates[0];
        const bell = bossGroupBellState(group);
        const timeZone = group.clockSlots ? 'Etc/GMT+5' : 'America/New_York';
        const regions = group.regions.map(region => `<span class="region-badge">${escapeHtml(REGION_LABELS[region] || region)}</span>`).join('');
        const signature = `${group.id}:${target}:${bell.enabled}:${bell.mixed}`;
        if (hero.dataset.signature !== signature) {
            hero.dataset.signature = signature;
            hero.innerHTML = `
                <div class="hero-caption">SOONEST: ${escapeHtml(group.name.toUpperCase())} · ${escapeHtml(formatInterval(group.intervalMinutes))}</div>
                <div class="hero-regions">${regions}</div>
                <div class="hero-countdown"></div>
                <div class="hero-subtitle">Next Spawn: ${escapeHtml(formatTimeWithZone(target, timeZone))}</div>
                <button type="button" class="hero-bell${bell.enabled ? ' is-on' : ''}${bell.mixed ? ' is-mixed' : ''}" data-group-bell="${escapeHtml(group.id)}" aria-label="Toggle ${escapeHtml(group.name)} alerts" aria-pressed="${bell.enabled}">♟</button>`;
        }
        hero.querySelector('.hero-countdown').textContent = formatCountdown(target - now);
    }

    function bossRowHtml(boss) {
        const hidden = hiddenBosses.has(String(boss.id));
        const icon = boss.icon
            ? `<img src="${escapeHtml(boss.icon)}" alt="" loading="lazy" data-monogram="${escapeHtml(boss.name.split(/\s+/).map(part => part[0]).slice(0, 2).join(''))}">`
            : `<span class="boss-monogram">${escapeHtml(boss.name.split(/\s+/).map(part => part[0]).slice(0, 2).join(''))}</span>`;
        const level = boss.level == null ? '' : `<span class="boss-row-level">Lv ${escapeHtml(boss.level)}</span>`;
        const rank = Number.isFinite(boss.priority) && boss.priority > 0
            ? `<span class="boss-route-rank">#${boss.priority}</span>`
            : '';
        return `<div class="boss-row${hidden ? ' is-hidden' : ''}" data-boss-id="${escapeHtml(boss.id)}">
            ${icon}${rank}<span class="boss-row-name">${escapeHtml(boss.name)}</span>${level}
            <button type="button" class="icon-button boss-hide-button" data-hide-boss="${escapeHtml(boss.id)}" aria-label="${hidden ? 'Show' : 'Hide'} ${escapeHtml(boss.name)}">${hidden ? '◉' : '⊘'}</button>
        </div>`;
    }

    function renderBossGroups() {
        const container = document.getElementById('boss-groups');
        if (!container) return;
        const savedOpen = new Set(Array.from(container.querySelectorAll('details[open]')).map(el => el.dataset.groupId));
        const groups = showHidden ? BOSS_GROUPS : visibleBossGroups();
        container.innerHTML = groups.map((group, index) => {
            const rows = groupBosses(group).filter(boss => showHidden || !hiddenBosses.has(String(boss.id)));
            const regionLabel = group.regions.map(region => REGION_LABELS[region] || region).join(', ');
            const open = savedOpen.size ? savedOpen.has(group.id) : index === 0;
            return `<details class="boss-group-accordion" data-group-id="${escapeHtml(group.id)}"${open ? ' open' : ''}>
                <summary>
                    <span class="boss-group-title">${escapeHtml(group.name)} (${escapeHtml(formatInterval(group.intervalMinutes))}) · ${escapeHtml(regionLabel)}</span>
                    <span class="group-active-badge status-badge"></span>
                    <span class="boss-group-next" data-group-next="${escapeHtml(group.id)}"></span>
                    <span class="accordion-chevron" aria-hidden="true">⌄</span>
                </summary>
                <div class="boss-group-rows">${rows.map(bossRowHtml).join('')}</div>
            </details>`;
        }).join('');
        container.querySelectorAll('.boss-row img').forEach(image => {
            image.addEventListener('error', () => {
                const fallback = document.createElement('span');
                fallback.className = 'boss-monogram';
                fallback.textContent = image.dataset.monogram || '?';
                image.replaceWith(fallback);
            }, { once: true });
        });
        updateBossGroupTimes(Date.now());
    }

    function updateBossGroupTimes(now) {
        const activeGroups = activeBossGroups(now);
        const activeIds = new Set(activeGroups.map(group => group.id));
        BOSS_GROUPS.forEach(group => {
            const active = activeIds.has(group.id);
            const summary = document.querySelector(`.boss-group-accordion[data-group-id="${escapeCss(group.id)}"] summary`);
            const badge = summary ? summary.querySelector('.group-active-badge') : null;
            if (badge) {
                if (active) {
                    badge.textContent = 'ACTIVE';
                    badge.classList.add('is-active');
                } else {
                    badge.textContent = '';
                    badge.classList.remove('is-active');
                }
            }
            const element = document.querySelector(`[data-group-next="${escapeCss(group.id)}"]`);
            if (active) {
                if (element) element.textContent = 'ACTIVE';
            } else if (element) {
                const target = bossGroupTarget(group, now);
                element.textContent = target == null ? 'Next: --:--:--' : `Next: ${formatCountdown(target - now)}`;
            }
        });
    }

    // CSS.escape for selectors built from dynamic group ids.
    function escapeCss(value) {
        if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(String(value));
        return String(value).replace(/[!"#$%&'()*+,./:;<=>?@\[\\\]^`{|}~]/g, '\\$&');
    }

    function renderPriorityGrid() {
        const container = document.getElementById('master-priority-grid');
        if (!container) return;
        const order = window.fieldBosses.loadOrder();
        container.innerHTML = BOSS_GROUPS.map(group => `
            <section class="priority-grid-group" aria-labelledby="priority-group-${escapeHtml(group.id)}">
                <h3 id="priority-group-${escapeHtml(group.id)}">${escapeHtml(group.name)}</h3>
                <div class="priority-grid-tiles">${group.bosses.map(boss => {
                    const rank = Number(order[String(boss.id)]);
                    const assigned = Number.isFinite(rank) && rank > 0;
                    const monogram = boss.name.split(/\s+/).map(part => part[0]).slice(0, 2).join('');
                    const icon = portraitPath(boss);
                    return `<button type="button" class="priority-boss-tile${assigned ? ' is-ranked' : ''}"
                        data-priority-boss="${escapeHtml(boss.id)}" aria-pressed="${assigned}"
                        aria-label="${assigned ? `Remove priority #${rank} from` : 'Assign next priority to'} ${escapeHtml(boss.name)}">
                        <span class="priority-boss-rank">${assigned ? `#${rank}` : '+'}</span>
                        ${icon
                            ? `<img src="${escapeHtml(icon)}" alt="" loading="lazy" data-monogram="${escapeHtml(monogram)}">`
                            : `<span class="boss-monogram">${escapeHtml(monogram)}</span>`}
                        <span class="priority-boss-name">${escapeHtml(boss.name)}</span>
                    </button>`;
                }).join('')}</div>
            </section>`).join('');
        container.querySelectorAll('.priority-boss-tile img').forEach(image => {
            image.addEventListener('error', () => {
                const fallback = document.createElement('span');
                fallback.className = 'boss-monogram';
                fallback.textContent = image.dataset.monogram || '?';
                image.replaceWith(fallback);
            }, { once: true });
        });
    }

    function openOrderDialog() {
        renderPriorityGrid();
        document.getElementById('order-dialog').showModal();
    }

    function visibleBossRoute() {
        const hidden = loadHiddenBosses();
        return getBossesByPriority().filter(boss => !hidden.has(String(boss.id)));
    }

    async function copyGuildOrder() {
        const now = Date.now();
        const activeGroups = new Map();
        BOSS_GROUPS.forEach(group => {
            const target = bossGroupTarget(group, now);
            const remaining = target == null ? null : target - now;
            if (remaining > 0 && remaining <= 30 * MINUTE_MS) {
                activeGroups.set(group.id, remaining);
            }
        });
        const rows = visibleBossRoute().filter(boss => activeGroups.has(boss.groupId));
        const lines = rows.map((boss, index) => {
            const minutes = Math.max(0, Math.ceil(activeGroups.get(boss.groupId) / MINUTE_MS));
            return `${index + 1}. ${boss.name} (in ${minutes} min)`;
        });
        const body = lines.length ? lines.join('\n') : 'No visible boss groups spawn within 30 minutes.';
        const text = `GEM Guild Order (${new Date().toLocaleTimeString()})\n${body}`;
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
            } else {
                const field = document.createElement('textarea');
                field.value = text;
                document.body.appendChild(field);
                field.select();
                const copied = document.execCommand('copy');
                field.remove();
                if (!copied) throw new Error('Clipboard copy was rejected');
            }
            window.fieldBosses.showToast('Guild Order', `${lines.length} visible bosses from ${activeGroups.size} active groups copied.`);
        } catch (error) {
            console.error('Copy Guild Order failed:', error);
            window.fieldBosses.showToast('Guild Order', 'Copy failed. Clipboard access was denied.');
        }
    }

    function loadWarSchedule() {
        const saved = readJson(STORAGE.war, null);
        if (saved && Number.isInteger(saved.day) && saved.day >= 0 && saved.day <= 6
            && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(saved.time)) {
            return { ...DEFAULT_FACTION_WAR, day: saved.day, time: saved.time };
        }
        return { ...DEFAULT_FACTION_WAR };
    }

    function loadAlertPrefs() {
        const saved = readJson(STORAGE.alerts, {});
        return saved && typeof saved === 'object' ? saved : {};
    }

    function loadDungeonRuns() {
        const list = readJson(STORAGE.dungeonRuns, []);
        if (!Array.isArray(list)) return [];
        let changed = false;
        const valid = [];
        list.forEach(run => {
            if (!run || typeof run.id !== 'string' || !run.id) {
                changed = true;
                return;
            }
            const dayOfWeek = Number(run.dayOfWeek);
            if (Number.isInteger(dayOfWeek) && dayOfWeek >= 0 && dayOfWeek <= 6
                && typeof run.time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(run.time)) {
                const normalized = { id: run.id, dayOfWeek, time: run.time };
                if (JSON.stringify(run) !== JSON.stringify(normalized)) changed = true;
                valid.push(normalized);
                return;
            }
            if (run.startsAt != null && Number.isFinite(Number(run.startsAt))) {
                const parts = zoneParts(Number(run.startsAt), DEFAULT_FACTION_WAR.timeZone);
                if (!parts) {
                    changed = true;
                    return;
                }
                const day = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
                valid.push({
                    id: run.id,
                    dayOfWeek: day,
                    time: `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`
                });
            }
            changed = true;
        });
        if (changed) writeJson(STORAGE.dungeonRuns, valid);
        return valid;
    }

    function dayName(day) {
        return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][day];
    }

    function warOccurrence(now) {
        const war = loadWarSchedule();
        return getScheduleOccurrence({
            days: [war.day],
            time: war.time,
            timeZone: DEFAULT_FACTION_WAR.timeZone,
            durationMinutes: war.durationMinutes
        }, now);
    }

    function factionWarPhase(now, occurrence = warOccurrence(now)) {
        if (!occurrence) return null;
        if (!occurrence.active) {
            return {
                id: 'upcoming',
                label: 'UPCOMING',
                badgeClass: '',
                startsAt: occurrence.startsAt,
                targetAt: occurrence.startsAt,
                targetLabel: 'Registration opens'
            };
        }
        const elapsedMinutes = (now - occurrence.startsAt) / MINUTE_MS;
        const phase = FACTION_WAR_PHASES.find(item => elapsedMinutes < item.endMinute);
        if (!phase) return null;
        return {
            ...phase,
            startsAt: occurrence.startsAt,
            targetAt: occurrence.startsAt + phase.endMinute * MINUTE_MS
        };
    }

    function warAlertTargets(occurrence) {
        if (!occurrence) return [];
        const startPhase = FACTION_WAR_PHASES.find(phase => phase.id === 'active');
        return [
            { id: 'faction-war-registration', title: 'Faction War Registration', targetAt: occurrence.startsAt },
            {
                id: 'faction-war-start',
                title: 'Faction War Start',
                targetAt: occurrence.startsAt + startPhase.startMinute * MINUTE_MS
            }
        ];
    }

    function eventOccurrence(event, now) {
        return getScheduleOccurrence(event, now);
    }

    function dungeonOccurrence(run, now) {
        return getScheduleOccurrence({
            days: [run.dayOfWeek],
            time: run.time,
            timeZone: DEFAULT_FACTION_WAR.timeZone,
            durationMinutes: DUNGEON_ACTIVE_MINUTES
        }, now);
    }

    function nextDungeonRun(now) {
        return dungeonRuns.map(run => ({ run, occurrence: dungeonOccurrence(run, now) }))
            .filter(item => item.occurrence)
            .sort((a, b) => a.occurrence.startsAt - b.occurrence.startsAt)[0] || null;
    }

    function renderFactionHero(now) {
        const war = warOccurrence(now);
        const dungeon = nextDungeonRun(now);
        const candidates = [];
        if (war) candidates.push({
            name: 'Faction War',
            startsAt: war.startsAt,
            active: war.active,
            type: 'war',
            phase: factionWarPhase(now, war)
        });
        if (dungeon) candidates.push({
            name: 'Faction Dungeon',
            startsAt: dungeon.occurrence.startsAt,
            active: dungeon.occurrence.active,
            type: 'dungeon',
            run: dungeon.run
        });
        candidates.sort((a, b) => (a.active === b.active ? a.startsAt - b.startsAt : a.active ? -1 : 1));
        const soonest = candidates[0];
        const hero = document.getElementById('faction-soonest');
        if (!hero) return;
        if (!soonest) {
            hero.innerHTML = '<div class="hero-caption">FACTION EVENTS</div><div class="dashboard-empty">No upcoming faction events.</div>';
            return;
        }
        const alertId = soonest.type === 'war' ? 'faction-war' : soonest.type === 'dungeon' ? soonest.run.id : null;
        const phase = soonest.type === 'war' ? soonest.phase : null;
        const targetAt = phase ? phase.targetAt : soonest.startsAt;
        const statusLabel = phase ? phase.label : soonest.active ? 'ACTIVE' : 'UPCOMING';
        const statusClass = phase ? phase.badgeClass : soonest.active ? 'is-active' : '';
        const targetLabel = phase ? phase.targetLabel : soonest.active ? 'Started' : 'Starts';
        const bell = alertId
            ? `<button type="button" class="hero-bell${isAlertEnabled(alertId) ? ' is-on' : ''}" data-faction-alert="${escapeHtml(alertId)}" aria-label="Toggle ${escapeHtml(soonest.name)} alerts" aria-pressed="${isAlertEnabled(alertId)}">♟</button>`
            : '';
        const signature = `${alertId}:${soonest.startsAt}:${soonest.active}:${phase ? phase.id : ''}:${targetAt}:${alertId && isAlertEnabled(alertId)}`;
        if (hero.dataset.signature !== signature) {
            hero.dataset.signature = signature;
            hero.innerHTML = `<div class="hero-caption">${escapeHtml(soonest.name.toUpperCase())}</div>
                <span class="status-badge${statusClass ? ` ${statusClass}` : ''}">${escapeHtml(statusLabel)}</span>
                <div class="hero-countdown"></div>
                <div class="hero-subtitle">${escapeHtml(targetLabel)}: ${escapeHtml(formatTimeWithZone(targetAt, 'America/New_York'))}</div>${bell}`;
        }
        hero.querySelector('.hero-countdown').textContent = formatCountdown(Math.max(0, targetAt - now));
    }

    function renderFactionCard(now) {
        dungeonRuns = loadDungeonRuns();
        const war = loadWarSchedule();
        const warTarget = warOccurrence(now);
        const warPhase = factionWarPhase(now, warTarget);
        const warRow = document.getElementById('faction-war-row');
        if (warRow) {
            warRow.innerHTML = `<span>Weekly: ${escapeHtml(dayName(war.day))} ${escapeHtml(war.time)} ET</span>
                <span class="war-row-phase status-badge${warPhase && warPhase.badgeClass ? ` ${warPhase.badgeClass}` : ''}" data-war-phase>${escapeHtml(warPhase ? warPhase.label : 'UPCOMING')}</span>
                <span class="war-row-next" data-war-countdown>${warPhase ? `${escapeHtml(warPhase.targetLabel)}: ${escapeHtml(formatCountdown(Math.max(0, warPhase.targetAt - now)))}` : ''}</span>
                <button type="button" class="small-button" data-edit-war>Edit ✎</button>`;
        }
        const list = document.getElementById('dungeon-runs');
        if (list) {
            list.innerHTML = dungeonRuns.length ? dungeonRuns
                .map(run => ({ run, occurrence: dungeonOccurrence(run, now) }))
                .filter(item => item.occurrence)
                .sort((a, b) => a.occurrence.startsAt - b.occurrence.startsAt)
                .map(({ run, occurrence }) => `
                <div class="schedule-row dungeon-run-row" data-run-id="${escapeHtml(run.id)}">
                    <div class="schedule-row-copy">
                        <strong>Faction Dungeon</strong>
                        <span>Weekly: ${escapeHtml(dayName(run.dayOfWeek))} ${escapeHtml(formatTime(occurrence.startsAt, DEFAULT_FACTION_WAR.timeZone))} ET · <span data-run-countdown="${escapeHtml(run.id)}"></span></span>
                    </div>
                    <div class="schedule-row-actions">
                        <button type="button" class="icon-button" data-edit-run="${escapeHtml(run.id)}" aria-label="Edit Faction Dungeon">✎</button>
                        <button type="button" class="icon-button" data-delete-run="${escapeHtml(run.id)}" aria-label="Delete Faction Dungeon">⌫</button>
                    </div>
                </div>`).join('')
                : '<p class="dashboard-empty">No guild dungeon runs scheduled.</p>';
        }
        renderFactionHero(now);
        updateDungeonCountdowns(now);
    }

    function renderEventsCard(now) {
        const list = document.getElementById('world-event-list');
        const events = WORLD_EVENTS.map(event => ({ event, occurrence: eventOccurrence(event, now) }))
            .filter(item => item.occurrence);
        if (list) {
            list.innerHTML = events.map(({ event, occurrence }) => `
                <div class="schedule-row world-event-row">
                    <div class="schedule-row-copy">
                        <strong>${escapeHtml(event.name)}</strong>
                        <span>${escapeHtml(event.days.map(dayName).join(' & '))} · ${escapeHtml(event.time)} ET · ${event.durationMinutes} min</span>
                    </div>
                    <span class="event-time-remaining" data-event-countdown="${escapeHtml(event.id)}" data-target="${occurrence.startsAt}" data-active="${occurrence.active}">${occurrence.active ? 'ACTIVE' : ''}</span>
                </div>`).join('') || '<p class="dashboard-empty">No world events configured.</p>';
        }
        updateEventsHero(now);
        updateEventCountdowns(now);
    }

    function updateEventsHero(now) {
        const candidates = WORLD_EVENTS.map(event => ({ event, occurrence: eventOccurrence(event, now) }))
            .filter(item => item.occurrence)
            .sort((a, b) => (a.occurrence.active === b.occurrence.active
                ? a.occurrence.startsAt - b.occurrence.startsAt
                : a.occurrence.active ? -1 : 1));
        const hero = document.getElementById('events-soonest');
        if (!hero) return;
        if (!candidates.length) {
            hero.innerHTML = '<div class="dashboard-empty">No upcoming world events.</div>';
            return;
        }
        const { event, occurrence } = candidates[0];
        const enabled = isAlertEnabled(event.id);
        const signature = `${event.id}:${occurrence.startsAt}:${occurrence.active}:${enabled}`;
        if (hero.dataset.signature !== signature) {
            hero.dataset.signature = signature;
            hero.innerHTML = `<div class="hero-caption">${escapeHtml(event.name.toUpperCase())}</div>
                <span class="status-badge${occurrence.active ? ' is-active' : ''}">${occurrence.active ? 'NIGHT ACTIVE' : 'UPCOMING'}</span>
                <div class="hero-countdown"></div>
                <div class="hero-subtitle">${escapeHtml(event.days.map(dayName).join(' & '))} · ${escapeHtml(formatTime(occurrence.startsAt, event.timeZone))} ET</div>
                <button type="button" class="hero-bell${enabled ? ' is-on' : ''}" data-alert-toggle="${escapeHtml(event.id)}" aria-label="Toggle ${escapeHtml(event.name)} alerts" aria-pressed="${enabled}">♟</button>`;
        }
        hero.querySelector('.hero-countdown').textContent = formatCountdown(Math.max(0, occurrence.startsAt - now));
    }

    function isAlertEnabled(id) {
        const prefs = loadAlertPrefs();
        return prefs[id] !== false;
    }

    function setAlertEnabled(id, enabled) {
        const prefs = loadAlertPrefs();
        prefs[id] = !!enabled;
        writeJson(STORAGE.alerts, prefs);
    }

    function updateDungeonCountdowns(now) {
        document.querySelectorAll('[data-run-countdown]').forEach(element => {
            const run = dungeonRuns.find(item => item.id === element.dataset.runCountdown);
            const occurrence = run && dungeonOccurrence(run, now);
            if (!occurrence) return;
            const remaining = occurrence.active
                ? occurrence.startsAt + DUNGEON_ACTIVE_MINUTES * MINUTE_MS - now
                : occurrence.startsAt - now;
            element.textContent = occurrence.active
                ? `ACTIVE · ${formatCountdown(remaining)}`
                : `Starts in ${formatCountdown(remaining)}`;
        });
    }

    function updateEventCountdowns(now) {
        document.querySelectorAll('[data-event-countdown]').forEach(element => {
            const event = WORLD_EVENTS.find(item => item.id === element.dataset.eventCountdown);
            const occurrence = event && eventOccurrence(event, now);
            if (!occurrence) return;
            element.textContent = occurrence.active
                ? `ACTIVE · ${formatCountdown(occurrence.startsAt + event.durationMinutes * MINUTE_MS - now)}`
                : `Starts in ${formatCountdown(occurrence.startsAt - now)}`;
            element.dataset.target = String(occurrence.startsAt);
            element.dataset.active = String(occurrence.active);
        });
    }

    function updateWarCountdown(now) {
        const phase = factionWarPhase(now);
        if (!phase) return;
        const badge = document.querySelector('[data-war-phase]');
        if (badge) {
            badge.textContent = phase.label;
            badge.className = `war-row-phase status-badge${phase.badgeClass ? ` ${phase.badgeClass}` : ''}`;
        }
        const countdown = document.querySelector('[data-war-countdown]');
        if (countdown) countdown.textContent = `${phase.targetLabel}: ${formatCountdown(Math.max(0, phase.targetAt - now))}`;
    }

    function render(now) {
        try { renderBossGroups(); } catch (error) { console.error('renderBossGroups failed:', error); }
        try { renderFactionCard(now); } catch (error) { console.error('renderFactionCard failed:', error); }
        try { renderEventsCard(now); } catch (error) { console.error('renderEventsCard failed:', error); }
        try { updateBossHero(now); } catch (error) { console.error('updateBossHero failed:', error); }
        try { updateHiddenButton(); } catch (error) { console.error('updateHiddenButton failed:', error); }
    }

    function updateBossHero(now) {
        renderBossHero(now);
        updateBossGroupTimes(now);
    }

    function updateHiddenButton() {
        const button = document.getElementById('show-hidden-button');
        const knownBosses = new Set(BOSS_GROUPS.flatMap(group => group.bosses.map(boss => String(boss.id))));
        const count = Array.from(hiddenBosses).filter(id => knownBosses.has(id)).length;
        if (button) {
            button.textContent = showHidden ? `Hide Hidden (${count})` : `Show Hidden (${count})`;
            button.setAttribute('aria-pressed', showHidden ? 'true' : 'false');
        }
        const summary = document.getElementById('hidden-summary');
        if (summary) summary.textContent = count ? `${count} ${count === 1 ? 'boss' : 'bosses'} hidden` : '';
    }

    function alertMarkerKey(id, target) {
        return `${id}:${target}`;
    }

    function fireScheduledAlert(name, id, target) {
        const alerted = readJson(STORAGE.alerted, {});
        const marker = alertMarkerKey(id, target);
        if (alerted[marker]) return;
        alerted[marker] = true;
        writeJson(STORAGE.alerted, alerted);
        window.fieldBosses.playChime();
        window.fieldBosses.showToast(name, 'Scheduled event is coming up.');
        window.gemApi.showNotification(name, 'Scheduled event is coming up.');
    }

    function checkScheduledAlerts(now) {
        const leadMs = scheduledAlertLeadMs();
        const war = warOccurrence(now);
        if (war && isAlertEnabled('faction-war')) {
            warAlertTargets(war).forEach(alert => {
                const remaining = alert.targetAt - now;
                if (remaining >= 0 && remaining <= leadMs) {
                    fireScheduledAlert(alert.title, alert.id, alert.targetAt);
                }
            });
        }
        dungeonRuns.forEach(run => {
            const occurrence = dungeonOccurrence(run, now);
            if (occurrence && !occurrence.active && isAlertEnabled(run.id)
                && occurrence.startsAt - now <= leadMs) {
                fireScheduledAlert('Faction Dungeon', run.id, occurrence.startsAt);
            }
        });
        WORLD_EVENTS.forEach(event => {
            const occurrence = eventOccurrence(event, now);
            if (occurrence && !occurrence.active && isAlertEnabled(event.id)
                && occurrence.startsAt - now <= leadMs) {
                fireScheduledAlert(event.name, event.id, occurrence.startsAt);
            }
        });
    }

    function scheduledAlertLeadMs() {
        const minutes = Number(localStorage.getItem(STORAGE.alertLead));
        return (Number.isInteger(minutes) && minutes >= 1 && minutes <= 60 ? minutes : 1) * MINUTE_MS;
    }

    function getUpcomingScheduledAlerts(now) {
        const leadMs = scheduledAlertLeadMs();
        const alerts = [];
        const add = (id, title, occurrence, active, preferenceId = id) => {
            if (!occurrence || active || !isAlertEnabled(preferenceId)) return;
            const atMs = occurrence.startsAt - leadMs;
            if (atMs > now + 10000 && atMs - now <= 48 * HOUR_MS) {
                alerts.push({ id, title, atMs, eventAtMs: occurrence.startsAt });
            }
        };
        const war = warOccurrence(now);
        warAlertTargets(war).forEach(alert => {
            add(alert.id, alert.title, { startsAt: alert.targetAt }, alert.targetAt <= now, 'faction-war');
        });
        dungeonRuns = loadDungeonRuns();
        dungeonRuns.forEach(run => {
            const occurrence = dungeonOccurrence(run, now);
            add(run.id, 'Faction Dungeon', occurrence, occurrence && occurrence.active);
        });
        WORLD_EVENTS.forEach(event => {
            const occurrence = eventOccurrence(event, now);
            add(event.id, event.name, occurrence, occurrence && occurrence.active);
        });
        return alerts.sort((a, b) => a.atMs - b.atMs);
    }

    function tick() {
        const now = Date.now();
        try { updateBossHero(now); } catch (error) { console.error('tick updateBossHero failed:', error); }
        try { renderFactionHero(now); } catch (error) { console.error('tick renderFactionHero failed:', error); }
        try { updateWarCountdown(now); } catch (error) { console.error('tick updateWarCountdown failed:', error); }
        try { updateDungeonCountdowns(now); } catch (error) { console.error('tick updateDungeonCountdowns failed:', error); }
        try { updateEventsHero(now); } catch (error) { console.error('tick updateEventsHero failed:', error); }
        try { updateEventCountdowns(now); } catch (error) { console.error('tick updateEventCountdowns failed:', error); }
        try { checkScheduledAlerts(now); } catch (error) { console.error('tick checkScheduledAlerts failed:', error); }
    }

    function setGroupAlerts(groupId) {
        const group = BOSS_GROUPS.find(item => item.id === groupId);
        if (!group) return;
        const state = bossGroupBellState(group);
        group.bosses.forEach(boss => window.fieldBosses.setBossNotify(boss.id, !state.enabled));
        updateBossHero(Date.now());
    }

    function toggleBossHidden(id) {
        const key = String(id);
        if (hiddenBosses.has(key)) hiddenBosses.delete(key);
        else hiddenBosses.add(key);
        writeJson(STORAGE.hidden, Array.from(hiddenBosses));
        renderBossGroups();
        updateHiddenButton();
        updateBossHero(Date.now());
        if (window.__gemResyncAlarms) window.__gemResyncAlarms();
    }

    function openWarDialog() {
        const dialog = document.getElementById('war-dialog');
        const war = loadWarSchedule();
        document.getElementById('war-day').value = String(war.day);
        document.getElementById('war-time').value = war.time;
        dialog.showModal();
    }

    function openDungeonDialog(run) {
        const dialog = document.getElementById('dungeon-dialog');
        const form = document.getElementById('dungeon-form');
        editingRunId = run ? run.id : null;
        form.reset();
        document.getElementById('dungeon-day').value = String(run ? run.dayOfWeek : 6);
        document.getElementById('dungeon-time').value = run ? run.time : '11:00';
        document.getElementById('dungeon-dialog-title').textContent = run ? 'Edit Dungeon Run' : 'Add Dungeon Run';
        dialog.showModal();
    }

    function showUpdateResult(result, automatic) {
        const dialog = document.getElementById('update-dialog');
        const status = document.getElementById('update-status');
        const details = document.getElementById('update-release-details');
        const version = document.getElementById('update-release-version');
        const notes = document.getElementById('update-release-notes');
        const open = document.getElementById('open-download-page');
        details.hidden = true;
        open.hidden = true;
        open.onclick = null;
        if (!result.ok) {
            status.textContent = 'Unable to check for updates.';
            if (automatic) console.warn('[updates] Unable to check for updates:', result.error);
        } else if (!result.updateAvailable) {
            status.textContent = `You are up to date (v${result.currentVersion}).`;
        } else {
            status.textContent = 'A newer release is available.';
            version.textContent = `v${result.release.version}`;
            notes.textContent = result.release.body || 'No release notes provided.';
            details.hidden = false;
            open.hidden = false;
            open.onclick = () => window.gemUpdateChecker.openReleasePage(result.release.html_url);
        }
        if ((!automatic || result.updateAvailable) && !dialog.open) dialog.showModal();
    }

    async function checkForUpdates(automatic) {
        const result = await window.gemUpdateChecker.checkForUpdates();
        if (!automatic) showUpdateResult(result, false);
        else if (result.updateAvailable) showUpdateResult(result, true);
        return result;
    }

    function scheduleStartupUpdateCheck() {
        const key = 'gemAlerts.update.lastCheckAt';
        const last = Number(localStorage.getItem(key));
        const now = Date.now();
        if (Number.isFinite(last) && now - last < 24 * 60 * 60 * 1000) return;
        localStorage.setItem(key, String(now));
        setTimeout(() => checkForUpdates(true).catch(error => console.warn('[updates] Startup check failed:', error)), 1500);
    }

    function bind() {
        const leadSelect = document.getElementById('alert-lead-time');
        leadSelect.innerHTML = Array.from({ length: 60 }, (_, index) => {
            const minutes = index + 1;
            return `<option value="${minutes}">Alert: ${minutes} ${minutes === 1 ? 'min' : 'mins'} before</option>`;
        }).join('');
        leadSelect.value = String(window.fieldBosses.getAlertLeadTime());
        leadSelect.addEventListener('change', event => {
            window.fieldBosses.setAlertLeadTime(event.target.value);
        });
        const chime = document.getElementById('chime-preset');
        const prefs = window.fieldBosses.getChimePrefs();
        chime.value = prefs.preset;
        chime.addEventListener('change', () => window.fieldBosses.setChimePreset(chime.value));
        document.getElementById('preview-chime').addEventListener('click', () => window.fieldBosses.playChime());
        document.getElementById('copy-guild-order').addEventListener('click', copyGuildOrder);
        document.getElementById('edit-order-button').addEventListener('click', openOrderDialog);
        document.getElementById('close-order-dialog').addEventListener('click', () => document.getElementById('order-dialog').close());
        document.getElementById('done-order-button').addEventListener('click', () => document.getElementById('order-dialog').close());
        document.getElementById('clear-order-button').addEventListener('click', () => {
            window.fieldBosses.clearOrder();
            renderPriorityGrid();
            renderBossGroups();
        });
        document.getElementById('master-priority-grid').addEventListener('click', event => {
            const tile = event.target.closest('[data-priority-boss]');
            if (!tile) return;
            window.fieldBosses.toggleOrderNumber(tile.dataset.priorityBoss);
            renderPriorityGrid();
            renderBossGroups();
        });
        document.getElementById('show-hidden-button').addEventListener('click', () => {
            showHidden = !showHidden;
            localStorage.setItem(STORAGE.showHidden, String(showHidden));
            renderBossGroups();
            updateHiddenButton();
            updateBossHero(Date.now());
        });
        document.getElementById('check-for-updates-button').addEventListener('click', () => {
            const dialog = document.getElementById('update-dialog');
            document.getElementById('update-status').textContent = 'Checking for updates…';
            document.getElementById('update-release-details').hidden = true;
            document.getElementById('open-download-page').hidden = true;
            dialog.showModal();
            checkForUpdates(false).catch(error => showUpdateResult({ ok: false, error }, false));
        });
        document.getElementById('close-update-dialog').addEventListener('click', () => document.getElementById('update-dialog').close());
        document.getElementById('add-dungeon-run').addEventListener('click', () => openDungeonDialog(null));
        document.getElementById('cancel-war-edit').addEventListener('click', () => document.getElementById('war-dialog').close());
        document.getElementById('cancel-dungeon-edit').addEventListener('click', () => document.getElementById('dungeon-dialog').close());
        document.getElementById('war-form').addEventListener('submit', event => {
            event.preventDefault();
            const time = document.getElementById('war-time').value;
            if (!/^\d{2}:\d{2}$/.test(time)) return;
            writeJson(STORAGE.war, { ...DEFAULT_FACTION_WAR, day: Number(document.getElementById('war-day').value), time });
            document.getElementById('war-dialog').close();
            renderFactionCard(Date.now());
            if (window.__gemResyncAlarms) window.__gemResyncAlarms();
        });
        document.getElementById('dungeon-form').addEventListener('submit', event => {
            event.preventDefault();
            const dayOfWeek = Number(document.getElementById('dungeon-day').value);
            const time = document.getElementById('dungeon-time').value;
            if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6
                || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
                window.fieldBosses.showToast('Dungeon Run', 'Choose a valid day and time.');
                return;
            }
            const run = { id: editingRunId || `run-${Date.now()}`, dayOfWeek, time };
            const runs = loadDungeonRuns().filter(item => item.id !== run.id);
            runs.push(run);
            writeJson(STORAGE.dungeonRuns, runs);
            document.getElementById('dungeon-dialog').close();
            renderFactionCard(Date.now());
            if (window.__gemResyncAlarms) window.__gemResyncAlarms();
        });
        document.getElementById('dashboard-grid').addEventListener('click', event => {
            const hidden = event.target.closest('[data-hide-boss]');
            if (hidden) return toggleBossHidden(hidden.dataset.hideBoss);
            const groupBell = event.target.closest('[data-group-bell]');
            if (groupBell) return setGroupAlerts(groupBell.dataset.groupBell);
            if (event.target.closest('[data-edit-war]')) return openWarDialog();
            const edit = event.target.closest('[data-edit-run]');
            if (edit) return openDungeonDialog(dungeonRuns.find(run => run.id === edit.dataset.editRun));
            const remove = event.target.closest('[data-delete-run]');
            if (remove) {
                dungeonRuns = dungeonRuns.filter(run => run.id !== remove.dataset.deleteRun);
                writeJson(STORAGE.dungeonRuns, dungeonRuns);
                renderFactionCard(Date.now());
                if (window.__gemResyncAlarms) window.__gemResyncAlarms();
                return;
            }
            const alertToggle = event.target.closest('[data-alert-toggle]');
            if (alertToggle) {
                setAlertEnabled(alertToggle.dataset.alertToggle, !isAlertEnabled(alertToggle.dataset.alertToggle));
                renderEventsCard(Date.now());
                if (window.__gemResyncAlarms) window.__gemResyncAlarms();
            }
            const factionAlert = event.target.closest('[data-faction-alert]');
            if (factionAlert) {
                setAlertEnabled(factionAlert.dataset.factionAlert, !isAlertEnabled(factionAlert.dataset.factionAlert));
                renderFactionCard(Date.now());
                if (window.__gemResyncAlarms) window.__gemResyncAlarms();
            }
        });
    }

    async function init() {
        if (!window.fieldBosses) throw new Error('Field boss timer module is unavailable.');
        hiddenBosses = loadHiddenBosses();
        showHidden = localStorage.getItem(STORAGE.showHidden) === 'true';
        await window.fieldBosses.renderFieldBosses();
        const data = await window.gemApi.loadBossData();
        bossData = Array.isArray(data && data.bosses) ? data.bosses : [];
        writeJson(STORAGE.war, loadWarSchedule());
        dungeonRuns = loadDungeonRuns();
        bind();
        render(Date.now());
        if (!tickHandle) tickHandle = setInterval(tick, 1000);
        tick();
        if (window.__gemResyncAlarms) window.__gemResyncAlarms();
        scheduleStartupUpdateCheck();
    }

    const api = {
        BOSS_GROUPS,
        DEFAULT_FACTION_WAR,
        WORLD_EVENTS,
        formatInterval,
        getScheduleOccurrence,
        wallTimeToEpoch,
        factionWarPhase,
        visibleBossRoute,
        getVisibleBossGroupIds,
        isBossAlertEligible,
        copyGuildOrder,
        getUpcomingScheduledAlerts,
        checkScheduledAlerts,
        init
    };
    window.gemDashboard = api;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            init().catch(error => console.error('Dashboard initialization failed:', error));
        });
    } else {
        init().catch(error => console.error('Dashboard initialization failed:', error));
    }
})();

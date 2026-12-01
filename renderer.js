// Renderer process for GEM Alerts application

document.addEventListener('DOMContentLoaded', () => {
    // Initialize the app
    initApp();
});

async function initApp() {
    try {
        // Load data from main process
        const data = await window.gemApi.loadData();

        // Render saved timers (so custom timers survive an app restart)
        renderTimers(data && Array.isArray(data.timers) ? data.timers : []);
        
        // Render field bosses instead of regular timers
        await window.fieldBosses.renderFieldBosses();
        
        // Set up event listeners
        setupEventListeners();
        
        // Start the 1s countdown engine for the custom timer cards
        startCountdownEngine();
        // The 1s countdown tick is started by fieldBosses.renderFieldBosses()
        // (see startTick in fieldBosses.js) — no interval needed here.
    } catch (error) {
        console.error('Error initializing app:', error);
    }
}

function setupEventListeners() {
    // Add Timer button
    const addTimerBtn = document.getElementById('add-timer-btn');
    if (addTimerBtn) {
        addTimerBtn.addEventListener('click', openAddModal);
    } else {
        console.warn('Add timer button not found');
    }

    // Import JSON button — pure browser/WebView APIs (file input + FileReader)
    // so it behaves identically in the Windows .exe and the Android .apk.
    // The parse/validate/merge/re-render lives in fieldBosses.importBossesJson.
    const importJsonBtn = document.getElementById('import-json-btn');
    const importJsonInput = document.getElementById('import-json-input');
    if (importJsonBtn && importJsonInput) {
        importJsonBtn.addEventListener('click', () => {
            importJsonInput.value = ''; // allow re-selecting the same file
            importJsonInput.click();
        });
        importJsonInput.addEventListener('change', function (e) {
            const file = e.target.files && e.target.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = function (ev) {
                try {
                    if (window.fieldBosses && typeof window.fieldBosses.importBossesJson === 'function') {
                        window.fieldBosses.importBossesJson(String(ev.target.result));
                    } else {
                        console.warn('importBossesJson is not available yet');
                    }
                } catch (err) {
                    console.error('Import failed:', err);
                }
            };
            reader.onerror = function () {
                console.error('Failed to read selected file');
            };
            reader.readAsText(file);
        });
    } else {
        console.warn('Import JSON button/input not found');
    }
    
    // Test alert button
    const testAlertBtn = document.getElementById('test-alert-btn');
    if (testAlertBtn) {
        testAlertBtn.addEventListener('click', playTestAlert);
    } else {
        console.warn('Test alert button not found');
    }
    
    // ----- Sound settings: chime preset + volume (persisted via fieldBosses.js) -----
    const chimePreset = document.getElementById('chime-preset');
    const chimeVolume = document.getElementById('chime-volume');
    const chimeApi = (window.fieldBosses || {});
    if (chimePreset && chimeVolume && typeof chimeApi.getChimePrefs === 'function') {
        // Restore the persisted choice before the first alert can fire
        try {
            const prefs = chimeApi.getChimePrefs();
            if (prefs) {
                if (chimePreset.options &&
                    Array.prototype.some.call(chimePreset.options, function (o) { return o.value === prefs.preset; })) {
                    chimePreset.value = prefs.preset;
                }
                chimeVolume.value = String(prefs.volume);
            }
        } catch (e) { /* keep UI defaults */ }
        
        // Preset change: save + immediately preview the selected sound (muted = silent)
        chimePreset.addEventListener('change', function () {
            try { chimeApi.setChimePreset(chimePreset.value); } catch (e) { /* non-critical */ }
            try { chimeApi.playChime(); } catch (e) { /* preview is non-critical */ }
        });
        
        // Volume: live-update on drag (input), preview on release (change)
        chimeVolume.addEventListener('input', function () {
            try { chimeApi.setChimeVolume(Number(chimeVolume.value)); } catch (e) { /* non-critical */ }
        });
        chimeVolume.addEventListener('change', function () {
            try {
                if (chimePreset.value !== 'muted') chimeApi.playChime();
            } catch (e) { /* preview is non-critical */ }
        });
    }
    
    // Start minimized checkbox
    const startMinimizedCheckbox = document.getElementById('start-minimized-checkbox');
    if (startMinimizedCheckbox) {
        startMinimizedCheckbox.addEventListener('change', async () => {
            // Save settings using gemApi
            await window.gemApi.saveData({ 
                settings: { 
                    startMinimized: startMinimizedCheckbox.checked 
                },
                timers: [] // Empty timers since we're only updating settings
            });
        });
    } else {
        console.warn('Start minimized checkbox not found');
    }
    
    // Modal close button
    const modalCloseBtn = document.querySelector('.modal-close');
    if (modalCloseBtn) {
        modalCloseBtn.addEventListener('click', closeModal);
    } else {
        console.warn('Modal close button not found');
    }
    
    // Cancel button
    const cancelBtn = document.getElementById('cancel-btn');
    if (cancelBtn) {
        cancelBtn.addEventListener('click', closeModal);
    } else {
        console.warn('Cancel button not found');
    }
    
    // Handle modal closing when clicking outside
    window.addEventListener('click', (event) => {
        const modal = document.getElementById('modal');
        if (modal && event.target === modal) {
            closeModal();
        }
    });
    
    // Category change handler (updates the emblem preview + scheduling UI)
    const categorySelect = document.getElementById('timer-category');
    if (categorySelect) {
        categorySelect.addEventListener('change', function() {
            updateModalEmblem();
            updateScheduleSections();
        });
    }
    
    // Day checkbox change: toggle weekly vs countdown section
    document.querySelectorAll('.day-checkbox').forEach(function(cb) {
        cb.addEventListener('change', function() {
            cb.classList.toggle('checked', cb.checked);
            updateScheduleSections();
        });
    });
    
    // Category tabs
    const categoryTabs = document.querySelectorAll('.tab');
    if (categoryTabs.length > 0) {
        categoryTabs.forEach(tab => {
            tab.addEventListener('click', function() {
                // Remove active class from all tabs
                categoryTabs.forEach(t => t.classList.remove('active'));
                // Add active class to clicked tab
                this.classList.add('active');

                // Filter the visible timer cards by category
                activeCategory = this.dataset.category || 'all';
                applyCategoryFilter();
            });
        });
    } else {
        console.warn('Category tabs not found');
    }
    
    // Image picker button
    const chooseImageBtn = document.getElementById('choose-image-btn');
    if (chooseImageBtn) {
        chooseImageBtn.addEventListener('click', async () => {
            try {
                const imagePath = await window.gemApi.pickImage();
                if (imagePath) {
                    document.getElementById('custom-image').value = imagePath;
                    document.getElementById('selected-image-text').textContent = `Selected: ${imagePath.split('\\').pop()}`;
                    document.getElementById('clear-image-btn').style.display = 'inline-block';
                }
            } catch (error) {
                console.error('Error picking image:', error);
            }
        });
    } else {
        console.warn('Choose image button not found');
    }
    
    // Clear image button
    const clearImageBtn = document.getElementById('clear-image-btn');
    if (clearImageBtn) {
        clearImageBtn.addEventListener('click', () => {
            document.getElementById('custom-image').value = '';
            document.getElementById('selected-image-text').textContent = '';
            clearImageBtn.style.display = 'none';
        });
    } else {
        console.warn('Clear image button not found');
    }
    
    // Form submission
    const timerForm = document.getElementById('timer-form');
    if (timerForm) {
        timerForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const timer = buildTimerFromForm();
            if (!timer) return;
            try {
                const data = await window.gemApi.loadData();
                const settings = (data && data.settings) || { startMinimized: false };
                const timers = Array.isArray(data && data.timers) ? data.timers.slice() : [];
                timers.push(timer);
                await window.gemApi.saveData({ settings: settings, timers: timers });
                renderTimers(timers);
                closeModal();
            } catch (error) {
                console.error('Error saving timer:', error);
            }
        });
    } else {
        console.warn('Timer form not found');
    }
}

function openAddModal() {
    const form = document.getElementById('timer-form');
    if (form) form.reset();
    
    // Reset dependent UI to defaults
    if (form) {
        document.getElementById('custom-image').value = '';
        const imageText = document.getElementById('selected-image-text');
        const clearBtn = document.getElementById('clear-image-btn');
        if (imageText) imageText.textContent = '';
        if (clearBtn) clearBtn.style.display = 'none';
    }
    document.querySelectorAll('.day-checkbox').forEach(function(cb) { cb.checked = false; cb.classList.remove('checked'); });
    updateScheduleSections();
    updateModalEmblem();
    
    const modal = document.getElementById('modal');
    if (modal) {
        modal.style.display = 'block';
    } else {
        console.warn('Modal element not found');
    }
}

function closeModal() {
    const modal = document.getElementById('modal');
    if (modal) {
        modal.style.display = 'none';
    } else {
        console.warn('Modal element not found');
    }
}

// Full alert pipeline: soft chime + in-app toast + native Windows desktop toast.
function fireAlert(title, body) {
    // 1) Soft chime (exposed by fieldBosses.js)
    try {
        if (window.fieldBosses && window.fieldBosses.playChime) window.fieldBosses.playChime();
    } catch (e) { console.warn('Chime failed:', e); }
    // 2) In-app toast (top-right)
    try {
        if (window.fieldBosses && window.fieldBosses.showToast) window.fieldBosses.showToast(title, body);
    } catch (e) { console.warn('In-app toast failed:', e); }
    // 3) Native Windows desktop notification (main process)
    try {
        if (window.gemApi && window.gemApi.showNotification) window.gemApi.showNotification(title, body);
    } catch (e) { console.warn('Desktop notification failed:', e); }
}

function playTestAlert() {
    fireAlert('Test Alert', 'This is a test notification from GEM Alerts');
}

// ----- Category tab filtering ------------------------------------------------
// 'custom' timers only appear under the All tab; the Boss tab is strictly bosses.
let activeCategory = 'all';
const TAB_CATEGORIES = {
    'all': null, // null -> show every timer
    'boss': ['boss', 'field-boss', 'daily-event', 'daily'],
    'faction-war': ['faction-war'],
    'faction-dungeon': ['faction-dungeon'],
    'lod-night': ['lod-night']
};

function timerVisibleInTab(timer) {
    const allowed = TAB_CATEGORIES[activeCategory];
    if (!allowed) return true;
    return allowed.indexOf(timer.category) !== -1;
}

// Show/hide timer cards + the field-boss panel according to the active tab.
function applyCategoryFilter() {
    document.querySelectorAll('.timer-card').forEach(function (card) {
        const timer = currentTimers.find(function (t) { return t.id === card.dataset.timerId; });
        const show = timer ? timerVisibleInTab(timer) : true;
        card.style.display = show ? '' : 'none';
    });
    // Field boss panel only makes sense on the All / Boss tabs
    const showBossPanel = (activeCategory === 'all' || activeCategory === 'boss');
    const bossFilters = document.getElementById('boss-filters');
    const bossGrid = document.getElementById('bosses');
    if (bossFilters) bossFilters.style.display = showBossPanel ? '' : 'none';
    if (bossGrid) bossGrid.style.display = showBossPanel ? '' : 'none';
}

function updateTimers() {
    // This will be updated to actually refresh timer displays
    // For now, we're using updateBossTimers from fieldBosses.js
}

// Human-readable labels for timer cards. Includes legacy values from older
// app_data.json (e.g. "daily-event") so nothing breaks on load.
const CATEGORY_LABELS = {
    'faction-war': 'Faction War',
    'faction-dungeon': 'Faction Dungeon',
    'lod-night': 'LoD: Night',
    'boss': 'Boss',
    'field-boss': 'Field Boss',
    'custom': 'Custom',
    'daily-event': 'Boss',
    'daily': 'Boss'
};
function formatCategoryLabel(category) {
    const key = String(category || 'custom');
    if (CATEGORY_LABELS[key]) return CATEGORY_LABELS[key];
    return key.replace('-', ' ').replace(/^\w/, c => c.toUpperCase());
}

async function renderTimers(timers) {
    const container = document.getElementById('timers-container');
    
    if (!timers || timers.length === 0) {
        container.innerHTML = '<p class="no-timers">No timers found. Add a new timer to get started.</p>';
        return;
    }
    
    // Clear container
    container.innerHTML = '';
    
    // Keep a working copy for the countdown engine / persistence
    currentTimers = timers.slice();
    
    // Create timer cards
    timers.forEach(timer => {
        const card = document.createElement('div');
        card.className = 'timer-card';
        
        // Determine category class
        let categoryClass = '';
        switch (timer.category) {
            case 'boss':
            case 'field-boss':
            case 'daily-event':
            case 'daily':
                categoryClass = 'category-boss';
                break;
            case 'faction-war':
                categoryClass = 'category-faction-war';
                break;
            case 'faction-dungeon':
                categoryClass = 'category-faction-dungeon';
                break;
            case 'lod-night':
                categoryClass = 'category-lod-night';
                break;
            default:
                categoryClass = '';
        }
        
        // Build card content
        // Faction emblem (antique-gold inline SVG) when available, else the default glyph
        const emblem = (window.weeklySchedule && window.weeklySchedule.getEmblemSvg(timer.category)) || '';
        // Human-readable schedule label (e.g. "Every Friday · 20:00") when the timer has one
        const scheduleLabel = (timer.schedule && window.weeklySchedule)
            ? window.weeklySchedule.formatScheduleLabel(timer.days || timer.day, timer.hour, timer.minute)
            : '';

        let cardContent = `
            <div class="card-header">
                <div class="card-info">
                    <h3 class="card-title">${timer.name}</h3>
                    <span class="card-category ${categoryClass}">${formatCategoryLabel(timer.category)}</span>
                </div>
                <div class="card-image">${emblem || '🕐'}</div>
            </div>
            <div class="countdown">00:00:00</div>
            ${scheduleLabel ? '<div class="schedule-label">' + scheduleLabel + '</div>' : ''}
            <div class="card-details">
                <div class="status-pill status-upcoming">Upcoming</div>
                <div class="card-actions">
        `;
        
        // Add "Killed Now" button for interval timers
        if (timer.type === 'interval') {
            cardContent += `
                <button class="btn btn-success" onclick="resetIntervalTimer('${timer.id}')">Killed Now</button>
            `;
        }
        
        cardContent += `
                    <button class="btn btn-secondary" onclick="editTimer('${timer.id}')">Edit</button>
                    <button class="btn btn-danger" onclick="deleteTimer('${timer.id}')">Delete</button>
                </div>
            </div>
        `;
        
        card.innerHTML = cardContent;
        // Expose id + target time to the countdown engine
        card.dataset.timerId = timer.id;
        card.dataset.targetTime = timer.targetTime ? String(timer.targetTime) : '';
        container.appendChild(card);
    });

    // Re-apply the active category-tab filter so newly rendered cards respect it
    applyCategoryFilter();
}

// Category-driven scheduling UI:
//   faction-war / faction-dungeon -> weekly    (#weekly-section: day + time of week)
//   boss / field-boss / custom    -> daily     (#countdown-section: Starts In / Repeat Every)
function updateScheduleSections() {
    const weekly = document.getElementById('weekly-section');
    const countdown = document.getElementById('countdown-section');
    if (!weekly || !countdown) return;

    const categorySelect = document.getElementById('timer-category');
    const isWeekly = isWeeklyCategory(categorySelect ? categorySelect.value : null);

    weekly.style.display = isWeekly ? 'block' : 'none';
    countdown.style.display = isWeekly ? 'none' : 'block';

    // Entering daily mode: default "Repeat Every" to 24 hours (only if value still empty).
    if (!isWeekly) {
        const valueEl = document.getElementById('respawn-value');
        const unitEl = document.getElementById('respawn-unit');
        if (valueEl && !valueEl.value) {
            valueEl.value = '24';
            if (unitEl) unitEl.value = 'hours';
        }
    }
}

// Faction events recur on a fixed weekday; boss / field-boss timers are daily intervals.
function isWeeklyCategory(category) {
    return category === 'faction-war' || category === 'faction-dungeon' || category === 'lod-night';
}



// Updates the antique-gold faction emblem preview in the modal header.
// Hidden for non-faction categories.
function updateModalEmblem() {
    const container = document.getElementById('modal-emblem');
    const categorySelect = document.getElementById('timer-category');
    if (!container || !categorySelect) return;
    const svg = window.weeklySchedule ? window.weeklySchedule.getEmblemSvg(categorySelect.value) : null;
    if (svg) {
        container.innerHTML = svg;
        container.style.display = 'flex';
    } else {
        container.innerHTML = '';
        container.style.display = 'none';
    }
}

// Collects the form fields into a timer object and returns null when validation fails.
// For daily/weekly timers, uses window.weeklySchedule to compute the next
// occurrence (auto-rolling to tomorrow / next matching weekday) and label.
function buildTimerFromForm() {
    const name = document.getElementById('timer-name').value.trim();
    if (!name) {
        alert('Please enter a timer name.');
        return null;
    }

    const category = document.getElementById('timer-category').value;

    const timer = {
        id: 'timer-' + Date.now(),
        name: name,
        category: category,
        type: 'auto',
        customImage: document.getElementById('custom-image').value,
        notes: document.getElementById('notes').value.trim(),
        warnings: {
            fifteenMinutes: document.getElementById('warning-15-min').checked,
            fiveMinutes: document.getElementById('warning-5-min').checked,
            atSpawn: document.getElementById('warning-at-spawn').checked
        }
    };

    if (isWeeklyCategory(category)) {
        // Faction War / Faction Dungeon: weekly schedule — pick a day + time of week.
        if (!window.weeklySchedule) {
            alert('Schedule helpers are not loaded. Please reload the window.');
            return null;
        }

        const checked = Array.prototype.slice
            .call(document.querySelectorAll('.day-checkbox:checked'))
            .map(function (cb) {
                return parseInt(cb.dataset.day != null ? cb.dataset.day : cb.value, 10);
            })
            .filter(function (n) { return !isNaN(n); })
            .sort(function (a, b) { return a - b; });

        if (checked.length === 0) {
            alert('Please select at least one day of the week.');
            return null;
        }

        const parsed = window.weeklySchedule.parseTime(document.getElementById('timer-weekly-time').value);
        if (!parsed) {
            alert('Please enter a valid time (HH:MM).');
            return null;
        }

        const day = checked[0];
        const days = checked; // multi-day weekly (e.g. LoD: Night on multiple nights)

        const built = window.weeklySchedule.buildTimer({
            name: name,
            category: category,
            day: day,
            days: days,
            hour: parsed.hour,
            minute: parsed.minute
        });
        timer.targetTime = built.targetTime;
        timer.schedule = built.schedule;
        timer.type = 'weekly';
        timer.day = day;
        timer.days = days;
        timer.hour = parsed.hour;
        timer.minute = parsed.minute;
    } else {
        // Boss / Field Boss / Custom: daily interval — Starts In / Repeat Every.
        timer.type = 'interval';
        const value = parseInt(document.getElementById('respawn-value').value, 10);
        const unit = document.getElementById('respawn-unit').value;
        if (!value || value < 1) {
            alert('Please enter a valid respawn interval.');
            return null;
        }
        timer.interval = value * (unit === 'hours' ? 3600000 : 60000);
    }

    return timer;
}

// Placeholder functions for timer actions
function resetIntervalTimer(timerId) {
    // Reset an interval timer: next expiry = now + interval
    const timer = currentTimers.find(function (t) { return t.id === timerId; });
    if (!timer) return;
    const intervalMs = timer.interval || 60 * 60000;
    timer.targetTime = Date.now() + intervalMs;
    const card = document.querySelector('.timer-card[data-timer-id="' + timerId + '"]');
    if (card) card.dataset.targetTime = String(timer.targetTime);
    persistTimers();
}

function editTimer(timerId) {
    // This will be implemented to open edit modal
    console.log(`Edit timer: ${timerId}`);
    alert(`Edit timer: ${timerId}`);
}

async function deleteTimer(timerId) {
    // Remove the timer from the persisted data and refresh the list
    currentTimers = currentTimers.filter(function (t) { return t.id !== timerId; });
    await persistTimers();
    renderTimers(currentTimers);
}

// ---- Countdown engine ------------------------------------------------------

let currentTimers = [];
let countdownInterval = null;

function startCountdownEngine() {
    if (countdownInterval) return;
    countdownInterval = setInterval(tickCountdowns, 1000);
    tickCountdowns();
}

function formatCountdown(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = function (n) { return String(n).padStart(2, '0'); };
    return pad(h) + ':' + pad(m) + ':' + pad(s);
}

async function persistTimers() {
    try {
        const data = await window.gemApi.loadData();
        const settings = (data && data.settings) || { startMinimized: false };
        await window.gemApi.saveData({ settings: settings, timers: currentTimers });
    } catch (error) {
        console.error('Error persisting timers:', error);
    }
}

// Ticks every second: updates each card's countdown and rolls recurring
// timers forward (via weeklySchedule.rollTimer) when they expire.
function tickCountdowns() {
    const now = Date.now();

    document.querySelectorAll('.timer-card').forEach(function (card) {
        const timer = currentTimers.find(function (t) { return t.id === card.dataset.timerId; });
        if (!timer) return;

        let target = Number(card.dataset.targetTime);
        if (!target) {
            // Interval timers may not have a target yet; derive one from the interval
            if (timer.type === 'interval' && timer.interval) {
                target = now + timer.interval;
                timer.targetTime = target;
                card.dataset.targetTime = String(target);
            } else {
                return;
            }
        }

        let diff = target - Date.now();

        if (diff <= 0) {
            // Expired: roll forward, and fire the full alert ONLY if it just expired while
            // the app was open. If it expired while the app was closed (more than 15s ago),
            // roll forward silently instead of firing a catch-up alert (matches the silent
            // auto-roll in fieldBosses.autoRollExpired).
            if (Date.now() - target <= 15000) fireAlert(timer.name, 'Gem is up!');

            if (timer.schedule && window.weeklySchedule) {
                // Daily / weekly: roll to the next matching occurrence
                const rolled = window.weeklySchedule.rollTimer(timer);
                timer.targetTime = rolled.targetTime;
                timer.schedule = rolled.schedule;
                card.dataset.targetTime = String(timer.targetTime);
                const labelEl = card.querySelector('.schedule-label');
                if (labelEl) labelEl.textContent = window.weeklySchedule.formatScheduleLabel(timer.days || timer.day, timer.hour, timer.minute);
            } else if (timer.type === 'interval' && timer.interval) {
                // Interval: next expiry is now + interval
                timer.targetTime = Date.now() + timer.interval;
                card.dataset.targetTime = String(timer.targetTime);
            }
            persistTimers();
            diff = Number(card.dataset.targetTime) - Date.now();
        }

        const countdownEl = card.querySelector('.countdown');
        if (countdownEl) countdownEl.textContent = formatCountdown(diff);
    });
}
// Re-sync Android background alarms once the page is fully loaded (no-op on Electron —
// alarmScheduler.js is not part of the Electron bundle and guards itself with isNativePlatform).
window.addEventListener('load', function () { if (window.__gemResyncAlarms) { window.__gemResyncAlarms(); } });

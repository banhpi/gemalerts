// Scratch integration test: load real renderer.js + weeklySchedule.js in a
// stubbed DOM, then drive updateScheduleSections / buildTimerFromForm directly.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

function makeElement(id) {
    return {
        id: id || '', style: {}, className: '', value: '', checked: false,
        textContent: '', innerHTML: '', dataset: {},
        classList: {
            _s: new Set(), add(c) { this._s.add(c); },
            remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); }
        },
        children: [], appendChild(el) { this.children.push(el); return el; },
        addEventListener() {}, removeEventListener() {}, remove() {},
        setAttribute() {}, getAttribute() { return null; },
        querySelector() { return null; }, querySelectorAll() { return [] }
    };
}

const elements = {};
function getElementById(id) { if (!elements[id]) elements[id] = makeElement(id); return elements[id]; }

const documentStub = {
    addEventListener() {},
    getElementById,
    querySelector() { return makeElement('q'); },
    querySelectorAll() { return []; },
    createElement(tag) { return makeElement('<' + tag + '>') }
};

const sandbox = {
    console, alert: (m) => { sandbox.__lastAlert = m; }, Date,
    navigator: { onLine: true }, localStorage: { getItem: () => null, setItem: () => {} },
    requestAnimationFrame: (cb) => cb(), setInterval: () => 1, clearInterval: () => {},
    addEventListener() {}, location: { reload: () => {} }, innerWidth: 1024, outerWidth: 1024
};
sandbox.window = sandbox; sandbox.globalThis = sandbox; sandbox.document = documentStub;
sandbox.window.gemApi = {
    loadData: async () => ({ settings: {}, timers: [] }), saveData: async () => {},
    showNotification: () => {}, showTestNotification: () => {}, minimizeToTray: () => {}
};

vm.createContext(sandbox);
const load = (f) => vm.runInContext(fs.readFileSync(path.join(__dirname, f), 'utf8'), sandbox, { filename: f });
load('weeklySchedule.js');
const rendererSrc = fs.readFileSync(path.join(__dirname, 'renderer.js'), 'utf8');
vm.runInContext(rendererSrc + '\n;__exports = { updateScheduleSections, buildTimerFromForm, isWeeklyCategory, formatCategoryLabel };', sandbox, { filename: 'renderer.js' });
const R = sandbox.__exports;
const E = (id) => getElementById(id);

let pass = 0;
function ok(cond, msg) { assert(cond, msg); pass++; console.log('PASS  ' + msg); }
function setCategory(c) { E('timer-category').value = c; }

// 1. faction-war (weekly): weekly section visible, countdown hidden
setCategory('faction-war');
R.updateScheduleSections();
ok(E('weekly-section').style.display === 'block', 'faction-war -> weekly visible');
ok(E('countdown-section').style.display === 'none', 'faction-war -> countdown hidden');

// 2. faction-dungeon (weekly)
setCategory('faction-dungeon');
R.updateScheduleSections();
ok(E('weekly-section').style.display === 'block', 'faction-dungeon -> weekly visible');
ok(E('countdown-section').style.display === 'none', 'faction-dungeon -> countdown hidden');

// 3. boss (daily): countdown visible, weekly hidden, defaults applied
setCategory('boss');
E('respawn-value').value = ''; E('respawn-unit').value = 'minutes';
R.updateScheduleSections();
ok(E('weekly-section').style.display === 'none', 'boss -> weekly hidden');
ok(E('countdown-section').style.display === 'block', 'boss -> countdown visible');
ok(E('respawn-value').value === '24', 'boss -> defaults value 24');
ok(E('respawn-unit').value === 'hours', 'boss -> defaults unit hours');

// 4. field-boss (daily)
setCategory('field-boss');
R.updateScheduleSections();
ok(E('countdown-section').style.display === 'block', 'field-boss -> countdown visible');
ok(E('weekly-section').style.display === 'none', 'field-boss -> weekly hidden');

// 5. custom (daily)
setCategory('custom');
R.updateScheduleSections();
ok(E('countdown-section').style.display === 'block', 'custom -> countdown visible');

// 6. buildTimerFromForm WEEKLY (faction-war, Fri 20:00)
setCategory('faction-war');
E('timer-name').value = 'Faction War';
E('timer-weekly-time').value = '20:00';
documentStub.querySelectorAll = (sel) => (sel.indexOf('day-checkbox:checked') !== -1) ? [Object.assign(makeElement('cb'), { dataset: { day: '5' } })] : [];
const w = R.buildTimerFromForm();
ok(!!w, 'weekly build returns timer');
ok(w.schedule === 'weekly', 'weekly timer schedule=weekly');
ok(w.day === 5, 'weekly timer day=5 (Fri)');
ok(w.hour === 20 && w.minute === 0, 'weekly timer 20:00');
ok(typeof w.targetTime === 'number', 'weekly timer has targetTime');

// 7. buildTimerFromForm DAILY (boss, 48h interval)
setCategory('boss');
E('timer-name').value = 'Mythril Boss';
E('respawn-value').value = '48'; E('respawn-unit').value = 'hours';
const d = R.buildTimerFromForm();
ok(!!d, 'daily build returns timer');
ok(d.type === 'interval', 'daily timer type=interval');
ok(d.interval === 48 * 3600000, 'daily interval = 48h ms');
ok(!d.schedule, 'daily timer has no schedule');

// 8. category labels (incl. legacy key)
ok(R.formatCategoryLabel('faction-war') === 'Faction War', 'label faction-war');
ok(R.formatCategoryLabel('faction-dungeon') === 'Faction Dungeon', 'label faction-dungeon');
ok(R.formatCategoryLabel('field-boss') === 'Field Boss', 'label field-boss');
ok(R.formatCategoryLabel('daily-event') === 'Boss', 'legacy daily-event -> Boss');

console.log('\nALL RENDERER INTEGRATION CHECKS PASSED (' + pass + ')');
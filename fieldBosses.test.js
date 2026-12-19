/* Smoke-test harness for fieldBosses.js (run with: node fieldBosses.test.js) */
const fs = require('fs');
const vm = require('vm');

const code = fs.readFileSync(__dirname + '/fieldBosses.js', 'utf8');

function makeEl() {
  return {
    innerHTML: '',
    textContent: '',
    value: '',
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll() { return []; },
    querySelector() { return null; },
    setAttribute() {},
  };
}

const store = {};
const document = {
  title: '',
  getElementById(id) { return store[id] || (store[id] = makeEl()); },
  querySelector() { return makeEl(); },
  querySelectorAll() { return []; },
  addEventListener() {},
};

const bossData = JSON.parse(fs.readFileSync(__dirname + '/gem_boss_timers.json', 'utf8'));
const window = {
  fieldBosses: undefined,
  setInterval: () => 0,
  clearInterval: () => {},
  gemApi: {
    loadBossData: async () => bossData,
    showNotification: (title, body) => { window.__notifications.push({ title, body }); },
  },
  __notifications: [],
  __audioNotes: [],
};
window.window = window;
window.AudioContext = class {
  constructor() {
    this.currentTime = 0;
    this.destination = {};
    this.state = 'running';
  }
  createOscillator() {
    window.__audioNotes.push(true);
    return {
      frequency: { value: 0 },
      connect() { return this; },
      start() {},
      stop() {},
    };
  }
  createGain() {
    return {
      gain: {
        setValueAtTime() {},
        exponentialRampToValueAtTime() {},
      },
      connect() { return this; },
    };
  }
};

let __clipboard = null;
const context = {
  window,
  document,
  navigator: { platform: 'win32', clipboard: { writeText: (t) => { __clipboard = t; return Promise.resolve(); } } },
  setInterval: window.setInterval,
  clearInterval: window.clearInterval,
  setTimeout,
  clearTimeout,
  console,
  Date,
  JSON,
  Math,
  localStorage: (function () { const d = {}; return {
    getItem: (k) => (k in d ? d[k] : null),
    setItem: (k, v) => { d[k] = String(v); },
    removeItem: (k) => { delete d[k]; },
  }; })(),
};
vm.createContext(context);
vm.runInContext(code, context);

const fb = context.window.fieldBosses;
if (!fb) { console.error('FAIL: window.fieldBosses not exported'); process.exit(1); }

const cases = [
  ['24m 20s', 1460000],
  ['8h 26m', 30360000],
  ['08:26:00', 30360000],
  ['4h 40m', 16800000],
  ['2m 30s', 150000],
  ['2s', 2000],
  ['garbage', null],
];
let ok = true;
for (const [input, expected] of cases) {
  const got = fb.parseDurationToMs(input);
  const pass = got === expected;
  ok = ok && pass;
  console.log((pass ? 'PASS' : 'FAIL') + '  parseDurationToMs(' + JSON.stringify(input) + ') = ' + got + '  (expected ' + expected + ')');
}

(async () => {
  try {
    await fb.renderFieldBosses();
    // IIFE self-boot may already have started rendering (booted=true); flush
    // microtasks/timers so the first render settles before we assert.
    for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0));
    console.log('PASS  renderFieldBosses() ran without throwing');
    const html = (store['bosses'] && store['bosses'].innerHTML) || '';
    const cardCount = (html.match(/class="boss-card"/g) || []).length;
    const expectedCards = (bossData.bosses || []).length;
    const passCards = cardCount === expectedCards;
    ok = ok && passCards;
    console.log((passCards ? 'PASS' : 'FAIL') + '  boss cards = ' + cardCount + ' (expected ' + expectedCards + ')');
    const passIcon = html.includes('src="boss_icons/220001.png"') && !html.includes('boss_icons/boss_icons');
    ok = ok && passIcon;
    console.log((passIcon ? 'PASS' : 'FAIL') + '  portrait src uses a single boss_icons/ prefix');
    // Two-row filter structure: region row + tier row
    const regionRowHtml = (store['boss-region-row'] && store['boss-region-row'].innerHTML) || '';
    const tierRowHtml = (store['boss-tier-row'] && store['boss-tier-row'].innerHTML) || '';
    const regions = new Set((bossData.bosses || []).map(b => b.region).filter(Boolean)).size;
    const tierMinsExact = [...new Set((bossData.bosses || []).map(b => Number(b.respawnMaxMinutes)).filter(n => n > 0))].sort((a, b) => a - b);
    const tierBucketsExpected = fb.computeTierBuckets(tierMinsExact);

    // Region row: "All Regions" + one per unique region
    const regionTabs = (regionRowHtml.match(/class="tab-btn/g) || []).length;
    const passRegionRow = regionTabs === regions + 1;
    ok = ok && passRegionRow;
    console.log((passRegionRow ? 'PASS' : 'FAIL') + '  region row tabs = ' + regionTabs + ' (expected ' + (regions + 1) + ': ' + regions + ' regions + All)');

    // Tier row: "All Tiers" + one per bucket anchor
    const tierTabs = (tierRowHtml.match(/class="tab-btn/g) || []).length;
    const passTierRow = tierTabs === tierBucketsExpected.length + 1;
    ok = ok && passTierRow;
    console.log((passTierRow ? 'PASS' : 'FAIL') + '  tier row tabs = ' + tierTabs + ' (expected ' + (tierBucketsExpected.length + 1) + ': ' + tierBucketsExpected.length + ' buckets + All)');

    // Tier tabs use bucket anchors (ascending); tierMinutesList still returns exact unique minutes
    const tierAttrs = (tierRowHtml.match(/data-tier="(\d+)"/g) || []).map(s => parseInt(s.match(/\d+/)[0], 10)).filter(n => n > 0);
    const passTierBuckets = JSON.stringify(tierAttrs) === JSON.stringify(tierBucketsExpected)
      && JSON.stringify(fb.tierMinutesList()) === JSON.stringify(tierMinsExact);
    ok = ok && passTierBuckets;
    console.log((passTierBuckets ? 'PASS' : 'FAIL') + '  tier tabs (data-tier buckets, ascending) = ' + JSON.stringify(tierAttrs) + ' (expected ' + JSON.stringify(tierBucketsExpected) + ')');

    // Bucket merge: ±5 min values collapse to one anchor; far values stay separate
    const passMerge1 = JSON.stringify(fb.computeTierBuckets([30, 34])) === JSON.stringify([30]);
    const passMerge2 = JSON.stringify(fb.computeTierBuckets([600, 605])) === JSON.stringify([600]);
    const passNoMerge = JSON.stringify(fb.computeTierBuckets([30, 600, 660])) === JSON.stringify([30, 600, 660]);
    const passBucketMerge = passMerge1 && passMerge2 && passNoMerge;
    ok = ok && passBucketMerge;
    console.log((passBucketMerge ? 'PASS' : 'FAIL') + '  computeTierBuckets: 30+34→[30], 600+605→[600], 30+600+660→[30,600,660]');

    // Label format: <60 -> "N min"; whole hours -> "N hr"; otherwise "Nh Mm"
    const fmtCases = [[30, '30 min'], [45, '45 min'], [600, '10 hr'], [660, '11/13 hour'], [1440, '24 hr'], [90, '1h 30m']];
    let passFmt = true;
    fmtCases.forEach(([m, expected]) => { if (fb.formatTierLabel(m) !== expected) passFmt = false; });
    ok = ok && passFmt;
    console.log((passFmt ? 'PASS' : 'FAIL') + '  formatTierLabel: ' + fmtCases.map(([m, e]) => m + '=' + JSON.stringify(fb.formatTierLabel(m)) + (fb.formatTierLabel(m) === e ? '' : ' (expected ' + e + ')')).join(', '));

    // --- Fix 1: boot populates a default target for every boss ---
    const bootTargets = JSON.parse(context.localStorage.getItem('gem-field-boss-targets') || '{}');
    const missingDefault = (bossData.bosses || []).filter(b => bootTargets[b.id] == null).length;
    const passDefaults = missingDefault === 0;
    ok = ok && passDefaults;
    console.log((passDefaults ? 'PASS' : 'FAIL') + '  every boss has a default target after boot (missing=' + missingDefault + ')');

    // --- Group B legacy phase migration: one-time, anchor-derived repair ---
    const readTargets = () => JSON.parse(context.localStorage.getItem('gem-field-boss-targets') || '{}');
    const groupBBosses = (bossData.bosses || []).filter(b => String(b.syncGroup) === 'B');
    // Group B anchor: 2026-12-19T21:00:00-05:00 (2026-12-20T02:00:00Z).
    const groupBAnchor = Date.parse('2026-12-19T21:00:00-05:00');
    const groupBPeriod = 600 * 60 * 1000;
    const migrationNow = Date.now();
    const canonicalFuture = fb.nextCanonicalGroupBTarget(migrationNow, groupBAnchor);
    const migrationTargets = readTargets();
    const validBoss = groupBBosses[0];
    const expiredValidBoss = groupBBosses[1];
    const invalidBoss = groupBBosses[2];
    const malformedBoss = groupBBosses[3];
    const beforeAnchorBoss = groupBBosses[4];
    const missingBoss = groupBBosses[5];
    migrationTargets[validBoss.id] = canonicalFuture + groupBPeriod;
    migrationTargets[expiredValidBoss.id] = groupBAnchor;
    migrationTargets[invalidBoss.id] = canonicalFuture + 1234;
    migrationTargets[malformedBoss.id] = 'not-a-number';
    migrationTargets[beforeAnchorBoss.id] = groupBAnchor - 1;
    delete migrationTargets[missingBoss.id];
    context.localStorage.setItem('gem-field-boss-targets', JSON.stringify(migrationTargets));
    context.localStorage.removeItem('gem-field-boss-group-b-migration-v1');
    const migrated = fb.migrateGroupBTargets(migrationNow);
    const migratedTargets = readTargets();
    const repairedIds = [invalidBoss, malformedBoss, beforeAnchorBoss].map(b => b.id);
    const repairedCorrectly = repairedIds.every(id => migratedTargets[id] === canonicalFuture)
      && migratedTargets[validBoss.id] === canonicalFuture + groupBPeriod
      && migratedTargets[expiredValidBoss.id] === groupBAnchor
      && migratedTargets[missingBoss.id] == null;
    const migrationMarker = context.localStorage.getItem('gem-field-boss-group-b-migration-v1') === '1';
    const passMigration = migrated && repairedCorrectly && migrationMarker;
    ok = ok && passMigration;
    console.log((passMigration ? 'PASS' : 'FAIL') + '  Group B migration repairs invalid/malformed/pre-anchor targets, preserves valid/missing/expired targets');

    const beforeSecondMigration = readTargets()[invalidBoss.id];
    const secondMigration = fb.migrateGroupBTargets(migrationNow + 1);
    const passOnce = secondMigration === false && readTargets()[invalidBoss.id] === beforeSecondMigration;
    ok = ok && passOnce;
    console.log((passOnce ? 'PASS' : 'FAIL') + '  Group B migration runs once and does not rerun');

    const resetGroupBNow = Date.now();
    fb.resetBossTimer(validBoss.id);
    const resetGroupBTarget = readTargets()[validBoss.id];
    const passResetGroupB = Math.abs(resetGroupBTarget - (resetGroupBNow + groupBPeriod)) < 5000;
    ok = ok && passResetGroupB;
    console.log((passResetGroupB ? 'PASS' : 'FAIL') + '  Group B Reset Timer remains a relative now + 600m target');

    // --- Fix 2: sync cascade — scoped to sync groups: same-group same tier exact, groups isolated ---
    const bossList = bossData.bosses || [];
    const shortest = bossList.slice().sort((a, b) => (fb.tierMs(a) || Infinity) - (fb.tierMs(b) || Infinity))[0];
    const byTier = (mins) => bossList.filter(b => fb.tierMs(b) === mins * 60000);
    const tol = 5000; // clock drift between the test's Date.now() and applySyncCascade's internal one
    const near = (actual, expected) => typeof actual === 'number' && Math.abs(actual - expected) <= tol;
    const groupOf = (b) => b.syncGroup != null ? String(b.syncGroup) : null;
    const group = (g) => bossList.filter(b => groupOf(b) === g);
    const targets0 = readTargets(); // snapshot of boot-populated defaults before any sync

    // Case A: sync a group-C (660m) boss to 10h45m -> all group-C bosses exact; groups A/B untouched
    const remA = 38700000; // 10h45m
    const nowA = Date.now();
    const bossA = byTier(660)[0];
    const targetA = bossA && fb.snapSyncTargetTime(bossA, nowA, remA);
    if (bossA) fb.applySyncCascade(bossA.id, targetA);
    const targetsA = readTargets();
    const caseA = !!bossA
      && byTier(660).every(b => targetsA[b.id] === targetA && fb.isOnFixedSlotMs(b, targetsA[b.id]));
    ok = ok && caseA;
    console.log((caseA ? 'PASS' : 'FAIL') + '  case A: Group C sync -> all 660m bosses snap to the same fixed slot');
    const caseAG = !!bossA
      && group('A').every(b => targetsA[b.id] === targets0[b.id])
      && group('B').every(b => targetsA[b.id] === targets0[b.id]);
    ok = ok && caseAG;
    console.log((caseAG ? 'PASS' : 'FAIL') + '  case A: group-C sync leaves groups A and B untouched');

    // Case B: sync a group-A (30m) boss to 25m -> all group-A bosses move; groups B/C untouched
    const remB = 1500000; // 25m
    const nowB = Date.now();
    const bossB = byTier(30)[0];
    if (bossB) fb.applySyncCascade(bossB.id, nowB + remB);
    const targetsB = readTargets();
    const caseB = !!bossB
      && byTier(30).every(b => near(targetsB[b.id], nowB + remB));
    ok = ok && caseB;
    console.log((caseB ? 'PASS' : 'FAIL') + '  case B: sync 30m boss -> all 30m bosses set to exact time');
    const caseBG = !!bossB
      && group('B').every(b => targetsB[b.id] === targetsA[b.id])
      && group('C').every(b => targetsB[b.id] === targetsA[b.id]);
    ok = ok && caseBG;
    console.log((caseBG ? 'PASS' : 'FAIL') + '  case B: group-A sync leaves groups B and C untouched');

    // Case C: sync a group-B (600m) boss -> all group-B bosses exact; groups A/C untouched
    const remC = 20000000; // 5h33m20s
    const nowC = Date.now();
    const bossC = byTier(600)[0];
    if (bossC) fb.applySyncCascade(bossC.id, nowC + remC);
    const targetsC = readTargets();
    const caseC = !!bossC
      && byTier(600).every(b => near(targetsC[b.id], nowC + remC));
    ok = ok && caseC;
    console.log((caseC ? 'PASS' : 'FAIL') + '  case C: sync 600m boss -> all 600m bosses set to exact time');
    const caseCG = !!bossC
      && group('A').every(b => targetsC[b.id] === targetsB[b.id])
      && group('C').every(b => targetsC[b.id] === targetsB[b.id]);
    ok = ok && caseCG;
    console.log((caseCG ? 'PASS' : 'FAIL') + '  case C: group-B sync leaves groups A and C untouched');

    // --- Fix 3: reset restores a future default target for that boss ---
    fb.resetBossTimer(shortest.id);
    const resetTargets = JSON.parse(context.localStorage.getItem('gem-field-boss-targets') || '{}');
    const rt = resetTargets[shortest.id];
    const passReset = typeof rt === 'number' && rt > Date.now();
    ok = ok && passReset;
    console.log((passReset ? 'PASS' : 'FAIL') + '  resetBossTimer restores a future default target (target=' + rt + ')');

    // --- Condensed alerts: grouped dynamically by matching respawnMaxMinutes ---
    window.__notifications.length = 0;
    const tierBosses = (mins) => bossList.filter(b => Number(b.respawnMaxMinutes) === mins);
    const twoSameTier = tierBosses(660).slice(0, 2);
    if (twoSameTier.length === 2) fb.announceSpawnsBatched(twoSameTier);
    const groupNotifs = window.__notifications;
    const passGroupOne = twoSameTier.length === 2 && groupNotifs.length === 1
      && groupNotifs[0].title.indexOf('spawning in 1 minute') !== -1
      && twoSameTier.every(b => (groupNotifs[0].title + ' ' + groupNotifs[0].body).indexOf(b.name) !== -1);
    ok = ok && passGroupOne;
    console.log((passGroupOne ? 'PASS' : 'FAIL') + '  same-tier spawns collapse into ONE early "spawning in 1 minute" alert (' + JSON.stringify(groupNotifs) + ')');

    window.__notifications.length = 0;
    const onePerTier = [tierBosses(30)[0], tierBosses(600)[0], tierBosses(660)[0]].filter(Boolean);
    if (onePerTier.length) fb.announceSpawnsBatched(onePerTier);
    const passGroupSplit = window.__notifications.length === onePerTier.length
      && window.__notifications.every(n => n.title.indexOf('spawning in 1 minute') !== -1);
    ok = ok && passGroupSplit;
    console.log((passGroupSplit ? 'PASS' : 'FAIL') + '  different tiers get separate alerts (got ' + window.__notifications.length + ' for ' + onePerTier.length + ' tiers)');

    // --- Sound settings: preset + volume persist, muted is safe, bad presets rejected ---
    const badRej = fb.setChimePreset('not-a-real-preset') === false;
    ok = ok && badRej;
    console.log((badRej ? 'PASS' : 'FAIL') + '  setChimePreset rejects unknown presets');
    fb.setChimePreset('crystal-bell');
    fb.setChimeVolume(50);
    const chimeRaw = context.localStorage.getItem('gemAlerts.chimePrefs');
    const chimeSaved = JSON.parse(chimeRaw || '{}');
    const chimeCur = fb.getChimePrefs();
    const passChime = chimeSaved.preset === 'crystal-bell' && chimeSaved.volume === 50
      && chimeCur.preset === 'crystal-bell' && chimeCur.volume === 50;
    ok = ok && passChime;
    console.log((passChime ? 'PASS' : 'FAIL') + '  chime preset+volume persist (' + chimeRaw + ')');
    fb.setChimeVolume(250); // out-of-range volume must clamp to 100
    const passClamp = fb.getChimePrefs().volume === 100;
    ok = ok && passClamp;
    console.log((passClamp ? 'PASS' : 'FAIL') + '  volume clamps to 100');
    fb.setChimePreset('muted');
    fb.playChime(); // must not throw (no AudioContext in this harness)
    const passMuted = fb.getChimePrefs().preset === 'muted';
    ok = ok && passMuted;
    console.log((passMuted ? 'PASS' : 'FAIL') + '  muted preset accepted and playChime() stays silent/safe');
    fb.setChimePreset('gentle-chime'); // restore default so any later code sees a sane state
    const passLeadRange = fb.setAlertLeadTime(60) === 60
      && context.localStorage.getItem('gem-alert-lead-minutes') === '60'
      && fb.setAlertLeadTime(61) === 60;
    fb.setAlertLeadTime(1);
    ok = ok && passLeadRange;
    console.log((passLeadRange ? 'PASS' : 'FAIL') + '  lead-time selector accepts 1–60 minutes and rejects out-of-range values');

    // Hidden-only boss groups must not alert; making the group visible again
    // should allow its pending lead-time alert to fire exactly once.
    const alertBossB = bossList.find(b => b.syncGroup === 'B');
    const alertBossC = bossList.find(b => b.syncGroup === 'C');
    const alertTargets = readTargets();
    const alertTarget = Date.now() + 30000;
    alertTargets[alertBossB.id] = alertTarget;
    alertTargets[alertBossC.id] = alertTarget;
    context.localStorage.setItem('gem-field-boss-targets', JSON.stringify(alertTargets));
    context.localStorage.setItem('gem-field-boss-alerted', '{}');
    context.localStorage.setItem('gem_boss_notify_prefs', JSON.stringify({
      bosses: { [alertBossB.id]: true, [alertBossC.id]: true }
    }));
    fb.setAlertLeadTime(1);
    window.gemDashboard = {
      isBossAlertEligible(id) {
        const boss = bossList.find(b => String(b.id) === String(id));
        return !boss || boss.syncGroup !== 'C';
      }
    };
    window.__notifications.length = 0;
    window.__audioNotes.length = 0;
    fb.tick();
    const hiddenGroupAlert = window.__notifications.some(n => n.title.includes(alertBossB.name))
      && !window.__notifications.some(n => n.title.includes(alertBossC.name))
      && window.__audioNotes.length > 0;
    ok = ok && hiddenGroupAlert;
    console.log((hiddenGroupAlert ? 'PASS' : 'FAIL') + '  visible boss group fires its selected chime while a hidden-only group stays silent');

    const chimeCountBeforeUnhide = window.__audioNotes.length;
    window.gemDashboard.isBossAlertEligible = () => true;
    fb.tick();
    const unhiddenGroupAlert = window.__notifications.some(n => n.title.includes(alertBossC.name))
      && window.__audioNotes.length > chimeCountBeforeUnhide;
    ok = ok && unhiddenGroupAlert;
    console.log((unhiddenGroupAlert ? 'PASS' : 'FAIL') + '  unhidden boss group fires its pending chime alert');

    // ===== v1.1.1: Group C fixed daily clock slots (07:00 / 18:00 EST) =====
    const M = 60000;
    const bossSlot = bossList.find(b => String(b.id) === '220012'); // Sunflower Pond Monkey
    const slotCfg = { times: ['07:00', '18:00'], utcOffsetHours: -5 };
    const EST = (isoDay, hh) => Date.parse(isoDay + 'T' + String(hh).padStart(2, '0') + ':00:00Z'); // 12:00Z = 07:00 EST, 23:00Z = 18:00 EST

    // Boundary: 06:59 EST -> 07:00 EST same day
    let passSlot = fb.nextFixedSlotMs({ clockSlots: slotCfg }, EST('2026-12-06', 11) + 59 * M) === EST('2026-12-06', 12);
    // 08:00 EST -> 18:00 EST same day (10 h leg)
    passSlot = passSlot && fb.nextFixedSlotMs({ clockSlots: slotCfg }, EST('2026-12-06', 13)) === EST('2026-12-06', 23);
    // 19:00 EST -> 07:00 EST next day (12 h leg)
    passSlot = passSlot && fb.nextFixedSlotMs({ clockSlots: slotCfg }, EST('2026-12-07', 0)) === EST('2026-12-07', 12);
    // 22:00 UTC (17:00 EST) -> 23:00 UTC (18:00 EST) same day
    passSlot = passSlot && fb.nextFixedSlotMs({ clockSlots: slotCfg }, EST('2026-12-07', 22)) === EST('2026-12-07', 23);
    ok = ok && passSlot;
    console.log((passSlot ? 'PASS' : 'FAIL') + '  nextFixedSlotMs: 06:59->07:00, 08:00->18:00, 19:00->07:00 next day, 17:00->18:00 (EST)');

    // Exact slot time: the slot itself is NOT upcoming (strictly after now) -> next slot
    const atSlot = EST('2026-12-06', 12);
    passSlot = fb.nextFixedSlotMs({ clockSlots: slotCfg }, atSlot) === EST('2026-12-06', 23)
      && fb.isOnFixedSlotMs({ clockSlots: slotCfg }, atSlot) === true
      && fb.isOnFixedSlotMs({ clockSlots: slotCfg }, atSlot + M) === false;
    ok = ok && passSlot;
    console.log((passSlot ? 'PASS' : 'FAIL') + '  at-slot boundary: next slot after 07:00 is 18:00; isOnFixedSlotMs true on slot, false +1m');

    // Default target of a Group C boss is the next fixed slot (not now + 660m)
    const nowSlot = Date.now();
    const tSlot = fb.defaultTargetTime(bossSlot, nowSlot);
    const passSlotDefault = Number.isFinite(tSlot) && tSlot > nowSlot
      && fb.isOnFixedSlotMs(bossSlot, tSlot)
      && tSlot === fb.nextFixedSlotMs(bossSlot, nowSlot)
      && tSlot <= nowSlot + 780 * M; // at most 13 h out
    ok = ok && passSlotDefault;
    console.log((passSlotDefault ? 'PASS' : 'FAIL') + '  Group C default target = next fixed slot (' + new Date(tSlot).toISOString() + ')');

    // Reset a Group C boss -> lands exactly on the next slot
    fb.resetBossTimer(bossSlot.id);
    const resetC = JSON.parse(context.localStorage.getItem('gem-field-boss-targets') || '{}')[bossSlot.id];
    const passResetC = Number.isFinite(resetC) && resetC > Date.now() && fb.isOnFixedSlotMs(bossSlot, resetC);
    ok = ok && passResetC;
    console.log((passResetC ? 'PASS' : 'FAIL') + '  resetBossTimer(Group C) re-aligns to a fixed slot (' + new Date(resetC).toISOString() + ')');

    // Non-slot boss (no clockSlots) is unaffected by the slot helpers
    const bossNonC = bossList.find(b => fb.tierMs(b) === 600 * M);
    passSlot = fb.nextFixedSlotMs(bossNonC, Date.now()) === null
      && fb.isOnFixedSlotMs(bossNonC, Date.now()) === false;
    ok = ok && passSlot;
    console.log((passSlot ? 'PASS' : 'FAIL') + '  slot helpers no-op for bosses without clockSlots');

    const syncNow = Date.parse('2026-12-06T21:35:00-05:00');
    const syncDuration = 9 * 60 * M + 25 * M;
    const expectedSyncTarget = Date.parse('2026-12-07T07:00:00-05:00');
    const passSyncSnap = fb.snapSyncTargetTime(bossSlot, syncNow, syncDuration) === expectedSyncTarget
      && fb.snapSyncTargetTime(bossNonC, syncNow, syncDuration) === expectedSyncTarget
      && fb.roundToWave30Min(syncNow + syncDuration) === expectedSyncTarget;
    ok = ok && passSyncSnap;
    console.log((passSyncSnap ? 'PASS' : 'FAIL') + '  sync rounds now + duration to the target wall-clock mark / nearest Group C slot');

    const staleTargets = readTargets();
    staleTargets[bossSlot.id] = Date.now() + 1234567;
    context.localStorage.setItem('gem-field-boss-targets', JSON.stringify(staleTargets));
    fb.autoRollExpired(Date.now());
    const realigned = readTargets()[bossSlot.id];
    const passRealign = fb.isOnFixedSlotMs(bossSlot, realigned) && realigned > Date.now();
    ok = ok && passRealign;
    console.log((passRealign ? 'PASS' : 'FAIL') + '  startup realignment repairs a saved Group C target that is off the fixed-slot grid');

    const futureAnchorIso = new Date(Date.now() + 3 * 3600000).toISOString();
    const tBefore = fb.defaultTargetTime({ respawnMaxMinutes: 660, anchor: futureAnchorIso }, Date.now());
    const passBeforeAnchor = tBefore === Date.parse(futureAnchorIso);
    ok = ok && passBeforeAnchor;
    console.log((passBeforeAnchor ? 'PASS' : 'FAIL') + '  clock before anchor -> spawn at the anchor (cycles clamp to -1)');

    const boss30 = bossList.find(b => fb.tierMs(b) === 30 * M);
    const epochMs = Date.parse('2024-04-16T19:00:00Z');
    const now30 = Date.now();
    const t30 = fb.defaultTargetTime(boss30, now30);
    const passEpoch30 = t30 > now30 && t30 <= now30 + 30 * M && (t30 - epochMs) % (30 * M) === 0;
    ok = ok && passEpoch30;
    console.log((passEpoch30 ? 'PASS' : 'FAIL') + '  no per-boss anchor -> falls back to shared epoch anchor (30m alignment)');

    const rCases = [
      [Date.parse('2026-12-06T21:15:00-05:00'), Date.parse('2026-12-06T21:30:00-05:00')],
      [Date.parse('2026-12-06T21:45:00-05:00'), Date.parse('2026-12-06T22:00:00-05:00')],
      [Date.parse('2026-12-06T21:30:00-05:00'), Date.parse('2026-12-06T21:30:00-05:00')],
      [Date.parse('2026-12-06T21:29:00-05:00'), Date.parse('2026-12-06T21:30:00-05:00')],
      [Date.parse('2026-12-06T21:31:00-05:00'), Date.parse('2026-12-06T21:30:00-05:00')],
    ];
    let passRound = fb.roundToWave30Min(NaN) === null;
    rCases.forEach(([i, e]) => { if (fb.roundToWave30Min(i) !== e) passRound = false; });
    ok = ok && passRound;
    console.log((passRound ? 'PASS' : 'FAIL') + '  roundToWave30Min rounds target timestamps to the nearest wall-clock half-hour');

    // Roster: only 30/600/660-min tiers, corrected Group C names and regions render
    // (total count is already asserted against gem_boss_timers.json above)
    const bossNames = bossList.map(b => b.name);
    const bossesHtml = (store['bosses'] && store['bosses'].innerHTML) || '';
    const passRoster = bossNames.includes('Mighty Victor') && bossNames.includes('Hollow Knight Footman')
      && bossList.filter(b => ['Mighty Victor', 'Hollow Knight Footman'].includes(b.name)).every(b => b.region === 'City of Auch')
      && bossList.every(b => [30, 600, 660].includes(Number(b.respawnMaxMinutes)))
      && bossesHtml.includes('Mighty Victor') && bossesHtml.includes('Hollow Knight Footman')
      && bossesHtml.includes('11/13 hour');
    ok = ok && passRoster;
    console.log((passRoster ? 'PASS' : 'FAIL') + '  roster: ' + bossList.length + ' bosses, tiers only 30/600/660, Viktor+Footman present and rendered');

    // ===== v1.1.0: Guild Order picker =====
    fb.clearOrder();
    const ogA = bossList.find(b => String(b.id) === '220001'); // Hill Giant (group A, 30m)
    const ogB = bossList.find(b => String(b.id) === '220002'); // Cerbera   (group A, 30m)
    fb.toggleOrderNumber(ogB.id); // -> #1
    fb.toggleOrderNumber(ogA.id); // -> #2
    const ord1 = fb.loadOrder();
    const passOrderAssign = ord1[String(ogB.id)] === 1 && ord1[String(ogA.id)] === 2;
    fb.toggleOrderNumber(ogA.id); // toggle off
    const ord2 = fb.loadOrder();
    const passOrderToggleOff = ord2[String(ogA.id)] == null && ord2[String(ogB.id)] === 1;
    fb.toggleOrderNumber(ogA.id); // -> #2 again
    const outsideWave = bossList.find(b => String(b.id) === '220003');
    fb.toggleOrderNumber(outsideWave.id); // -> #3, but outside the upcoming wave
    ok = ok && passOrderAssign && passOrderToggleOff;
    console.log(((passOrderAssign && passOrderToggleOff) ? 'PASS' : 'FAIL') + '  toggleOrderNumber: assigns 1,2; re-tap clears; next assignment resumes max+1');

    // Put both bosses inside the 30-min window (ogA earlier) and verify saved priority wins
    const tg = JSON.parse(context.localStorage.getItem('gem-field-boss-targets') || '{}');
    const tNow = Date.now();
    tg[ogA.id] = tNow + 10 * M;
    tg[ogB.id] = tNow + 20 * M;
    tg[outsideWave.id] = tNow + 45 * M;
    context.localStorage.setItem('gem-field-boss-targets', JSON.stringify(tg));
    const wave = fb.orderedWaveList(30 * M);
    const passWave = wave.length >= 2 && String(wave[0].boss.id) === String(ogB.id) && String(wave[1].boss.id) === String(ogA.id);
    ok = ok && passWave;
    console.log((passWave ? 'PASS' : 'FAIL') + '  orderedWaveList: saved #1 priority precedes #2 despite a later spawn; unnumbered follow');

    __clipboard = null;
    fb.copyWaveOrder('current');
    await new Promise(r => setTimeout(r, 10));
    const currentCopy = __clipboard;
    const passCurrentCopy = typeof currentCopy === 'string'
      && currentCopy.indexOf('GEM Current Wave Order') === 0
      && currentCopy.indexOf('1. ' + ogB.name) < currentCopy.indexOf('2. ' + ogA.name)
      && currentCopy.indexOf('1. ' + ogB.name) !== -1
      && !currentCopy.includes(outsideWave.name)
      && !currentCopy.includes('Silk Hat Giant');
    __clipboard = null;
    fb.copyWaveOrder('full');
    await new Promise(r => setTimeout(r, 10));
    const fullCopy = __clipboard;
    const passFullCopy = typeof fullCopy === 'string'
      && fullCopy.indexOf('GEM Full Boss Order') === 0
      && fullCopy.indexOf('1. ' + ogB.name) < fullCopy.indexOf('2. ' + ogA.name)
      && fullCopy.indexOf('2. ' + ogA.name) < fullCopy.indexOf('3. ' + outsideWave.name)
      && fullCopy.includes('3. ' + outsideWave.name + ' (in 45 min)')
      && !fullCopy.includes('Silk Hat Giant');
    ok = ok && passCurrentCopy && passFullCopy;
    console.log(((passCurrentCopy && passFullCopy) ? 'PASS' : 'FAIL') + '  Current copies selected in-window bosses re-ranked; Full copies all selected priorities (' + JSON.stringify({ currentCopy, fullCopy }) + ')');

    const priorityNow = Date.now();
    const priorityTargets = JSON.parse(context.localStorage.getItem('gem-field-boss-targets') || '{}');
    const priorityOne = bossList.find(b => String(b.id) === '220012'); // Group C, master #1, not in current wave
    const priorityFive = bossList.find(b => String(b.id) === '220005'); // Group B, master #5
    const prioritySix = bossList.find(b => String(b.id) === '220006'); // Group B, master #6
    priorityTargets[priorityOne.id] = priorityNow + 60 * M;
    priorityTargets[priorityFive.id] = priorityNow + 20 * M;
    priorityTargets[prioritySix.id] = priorityNow + 10 * M;
    priorityTargets[ogA.id] = priorityNow + 5 * M; // Active, but not selected
    context.localStorage.setItem('gem-field-boss-targets', JSON.stringify(priorityTargets));
    fb.saveOrder({
      [priorityOne.id]: 1,
      [priorityFive.id]: 5,
      [prioritySix.id]: 6,
    });
    __clipboard = null;
    fb.copyWaveOrder('current');
    await new Promise(r => setTimeout(r, 10));
    const groupCurrentCopy = __clipboard;
    const passCurrentReindex = typeof groupCurrentCopy === 'string'
      && groupCurrentCopy.indexOf('1. ' + priorityFive.name) < groupCurrentCopy.indexOf('2. ' + prioritySix.name)
      && groupCurrentCopy.includes('1. ' + priorityFive.name + ' (in 20 min)')
      && groupCurrentCopy.includes('2. ' + prioritySix.name + ' (in 10 min)')
      && !groupCurrentCopy.includes(priorityOne.name)
      && !groupCurrentCopy.includes(ogA.name);
    __clipboard = null;
    fb.copyWaveOrder('full');
    await new Promise(r => setTimeout(r, 10));
    const groupFullCopy = __clipboard;
    const passFullRanks = typeof groupFullCopy === 'string'
      && groupFullCopy.indexOf('1. ' + priorityOne.name) < groupFullCopy.indexOf('5. ' + priorityFive.name)
      && groupFullCopy.indexOf('5. ' + priorityFive.name) < groupFullCopy.indexOf('6. ' + prioritySix.name);
    ok = ok && passCurrentReindex && passFullRanks;
    console.log(((passCurrentReindex && passFullRanks) ? 'PASS' : 'FAIL') + '  Current re-ranks a selected #5 to #1 when earlier priorities are outside the wave; Full retains master numbers');

    window.renderBosses(priorityTargets, priorityNow);
    const rankHtml = (store['bosses'] && store['bosses'].innerHTML) || '';
    const cardFor = id => {
      const start = rankHtml.indexOf(`data-boss-id="${id}"`);
      if (start === -1) return '';
      const next = rankHtml.indexOf('<div class="boss-card"', start + 1);
      return rankHtml.slice(start, next === -1 ? undefined : next);
    };
    const passMainRanks = cardFor(priorityOne.id).includes('Master priority #1">#1')
      && cardFor(priorityFive.id).includes('Master priority #5">#5')
      && cardFor(prioritySix.id).includes('Master priority #6">#6')
      && !cardFor(ogA.id).includes('boss-order-badge');
    ok = ok && passMainRanks;
    console.log((passMainRanks ? 'PASS' : 'FAIL') + '  main timer portraits show each selected boss’s saved master rank, not transient wave ranks');

    fb.openOrderModal();
    const timersView = store['timers-view'];
    const guildOrderView = store['guild-order-view'];
    const gridHtml = (store['order-grid'] && store['order-grid'].innerHTML) || '';
    const waveHtml = (store['order-wave-list'] && store['order-wave-list'].innerHTML) || '';
    const portraitCount = (gridHtml.match(/class="order-portrait-btn/g) || []).length;
    const passModal = timersView.hidden === true && guildOrderView.hidden === false
      && portraitCount === bossList.length
      && gridHtml.includes('order-portrait-btn--active')
      && gridHtml.includes('src="boss_icons/220001.png"')
      && waveHtml.includes(ogB.name);
    fb.closeOrderModal();
    const passModalClose = timersView.hidden === false && guildOrderView.hidden === true;
    fb.clearOrder();
    ok = ok && passModal && passModalClose;
    console.log(((passModal && passModalClose) ? 'PASS' : 'FAIL') + '  Guild Order tab shows wave + master portrait grid and returns to Timers');

    fb.saveOrder({ [ogA.id]: 1, [ogB.id]: 2, [outsideWave.id]: 3 });
    fb.toggleOrderNumber(ogB.id);
    const compactedOrder = fb.loadOrder();
    const passCompactedOrder = compactedOrder[String(ogA.id)] === 1
      && compactedOrder[String(outsideWave.id)] === 2
      && compactedOrder[String(ogB.id)] == null;
    fb.toggleOrderNumber(ogB.id);
    const passNextOrder = fb.loadOrder()[String(ogB.id)] === 3;
    fb.clearOrder();
    ok = ok && passCompactedOrder && passNextOrder;
    console.log(((passCompactedOrder && passNextOrder) ? 'PASS' : 'FAIL') + '  removing a portrait priority compacts ranks; the next tap assigns the next sequential number');

    // ===== Import JSON: validation, merge, persistence, re-render, timer/toggle safety =====
    // Unit: isValidBoss
    const passIsValid = fb.isValidBoss({ id: 1, name: 'x' }) === true
      && fb.isValidBoss({ name: 'no id' }) === false
      && fb.isValidBoss(null) === false
      && fb.isValidBoss('nope') === false
      && fb.isValidBoss({ id: '' }) === false
      && fb.isValidBoss({}) === false;
    ok = ok && passIsValid;
    console.log((passIsValid ? 'PASS' : 'FAIL') + '  isValidBoss: id present->true; missing/empty/invalid->false');

    // Unit: mergeBossesByBase (incoming overrides same id, new ids appended, base order kept)
    const mergedM = fb.mergeBossesByBase([{ id: 1, name: 'A' }, { id: 2, name: 'B' }], [{ id: 2, name: 'B2' }, { id: 3, name: 'C' }]);
    const passMerge = JSON.stringify(mergedM) === JSON.stringify([{ id: 1, name: 'A' }, { id: 2, name: 'B2' }, { id: 3, name: 'C' }]);
    ok = ok && passMerge;
    console.log((passMerge ? 'PASS' : 'FAIL') + '  mergeBossesByBase: id-override + append + order kept (' + JSON.stringify(mergedM) + ')');

    // Integration: import a brand-new boss via a plain JSON array.
    const importTargetsBefore = JSON.parse(context.localStorage.getItem('gem-field-boss-targets') || '{}');
    const defaultBoss = bossData.bosses[0];
    const preTarget = importTargetsBefore[defaultBoss.id];
    const newBoss = {
      id: 990001, name: 'Custom Golem', region: 'Cite de Reboldeaux',
      level: 55, map: 'Cite de Reboldeaux',
      respawnMaxMinutes: 40, respawnMinMinutes: 40,
      respawnMaxHours: 0, respawnMinHours: 0,
      windowLabel: '40m', icon: 'boss_icons/990001.png',
    };
    const res1 = fb.importBossesJson(JSON.stringify([newBoss]));
    const importTargetsAfter1 = JSON.parse(context.localStorage.getItem('gem-field-boss-targets') || '{}');
    const store1 = JSON.parse(context.localStorage.getItem('gem_custom_bosses') || '[]');
    const htmlAfter1 = (store['bosses'] && store['bosses'].innerHTML) || '';
    const tierRowAfter1 = (store['boss-tier-row'] && store['boss-tier-row'].innerHTML) || '';
    const passImportNew = res1.imported === 1 && res1.customTotal === 1 && res1.newIds === 1
      && store1.some(b => String(b.id) === '990001')
      && htmlAfter1.includes('Custom Golem')
      && tierRowAfter1.includes('data-tier="40"')           // new tier tab created
      && importTargetsAfter1[defaultBoss.id] === preTarget; // existing active timer untouched
    ok = ok && passImportNew;
    console.log((passImportNew ? 'PASS' : 'FAIL') + '  import (array): new boss merged + card & tier tab rendered + existing timer unchanged (' + JSON.stringify(res1) + ')');

    // Integration: import via the { bosses: [...] } wrapper; re-import same id (dedupe)
    const res2 = fb.importBossesJson(JSON.stringify({ bosses: [newBoss] }));
    const store2 = JSON.parse(context.localStorage.getItem('gem_custom_bosses') || '[]');
    const passWrapper = res2.imported === 1 && store2.length === 1 && res2.customTotal === 1;
    ok = ok && passWrapper;
    console.log((passWrapper ? 'PASS' : 'FAIL') + '  import ({bosses:[]}) wrapper accepted + same-id dedupe keeps single entry (customTotal=' + res2.customTotal + ')');

    // Integration: importing an EXISTING default boss overrides it on top, but its
    // active timer + alert toggle stay exactly as they were.
    const preToggle = (JSON.parse(context.localStorage.getItem('gem_boss_notify_prefs') || '{}').bosses || {})[String(defaultBoss.id)];
    const res3 = fb.importBossesJson(JSON.stringify([Object.assign({}, defaultBoss, { name: 'Hill Giant (EU)' })]));
    const store3 = JSON.parse(context.localStorage.getItem('gem_custom_bosses') || '[]');
    const after3 = JSON.parse(context.localStorage.getItem('gem-field-boss-targets') || '{}');
    const toggles3 = (JSON.parse(context.localStorage.getItem('gem_boss_notify_prefs') || '{}').bosses || {});
    const passOverride = res3.imported === 1 && res3.newIds === 0
      && store3.some(b => String(b.id) === String(defaultBoss.id))
      && after3[defaultBoss.id] === importTargetsAfter1[defaultBoss.id] // active timer unchanged
      && toggles3[String(defaultBoss.id)] === preToggle; // alert toggle unchanged
    ok = ok && passOverride;
    console.log((passOverride ? 'PASS' : 'FAIL') + '  import overrides same-id boss on top; timer+toggle preserved (newIds=' + res3.newIds + ')');

    // Negative: invalid JSON -> error result, custom store unchanged
    const storeBeforeBad = context.localStorage.getItem('gem_custom_bosses');
    const resBad = fb.importBossesJson('this is not json');
    const passBadJson = resBad.error === 'invalid-json' && context.localStorage.getItem('gem_custom_bosses') === storeBeforeBad;
    ok = ok && passBadJson;
    console.log((passBadJson ? 'PASS' : 'FAIL') + '  invalid JSON rejected, custom store untouched');

    // Negative: object without a bosses array -> error result
    const storeBeforeShape = context.localStorage.getItem('gem_custom_bosses');
    const resShape = fb.importBossesJson(JSON.stringify({ nope: true }));
    const passShape = resShape.error === 'bad-shape' && context.localStorage.getItem('gem_custom_bosses') === storeBeforeShape;
    ok = ok && passShape;
    console.log((passShape ? 'PASS' : 'FAIL') + '  non-array / non-{bosses} rejected');

    // Negative: array with no valid ids -> error result
    const storeBeforeNoValid = context.localStorage.getItem('gem_custom_bosses');
    const resNoValid = fb.importBossesJson(JSON.stringify([{ name: 'no id' }, { level: 9 }]));
    const passNoValid = resNoValid.error === 'no-valid-bosses' && context.localStorage.getItem('gem_custom_bosses') === storeBeforeNoValid;
    ok = ok && passNoValid;
    console.log((passNoValid ? 'PASS' : 'FAIL') + '  array with no valid ids rejected');
  } catch (e) {
    console.error('FAIL  renderFieldBosses() threw:', e);
    ok = false;
  }
  console.log(ok ? '\nALL CHECKS PASSED' : '\nSOME CHECKS FAILED');
  process.exit(ok ? 0 : 1);
})();

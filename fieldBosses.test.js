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
};
window.window = window;

const context = {
  window,
  document,
  navigator: { platform: 'win32' },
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
    const passNoMerge = JSON.stringify(fb.computeTierBuckets([30, 600, 780])) === JSON.stringify([30, 600, 780]);
    const passBucketMerge = passMerge1 && passMerge2 && passNoMerge;
    ok = ok && passBucketMerge;
    console.log((passBucketMerge ? 'PASS' : 'FAIL') + '  computeTierBuckets: 30+34→[30], 600+605→[600], 30+600+780→[30,600,780]');

    // Label format: <60 -> "N min"; whole hours -> "N hr"; otherwise "Nh Mm"
    const fmtCases = [[30, '30 min'], [45, '45 min'], [600, '10 hr'], [780, '13 hr'], [1440, '24 hr'], [90, '1h 30m']];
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

    // --- Fix 2: sync cascade — scoped to sync groups: same-group same tier exact, groups isolated ---
    const bossList = bossData.bosses || [];
    const shortest = bossList.slice().sort((a, b) => (fb.tierMs(a) || Infinity) - (fb.tierMs(b) || Infinity))[0];
    const byTier = (mins) => bossList.filter(b => fb.tierMs(b) === mins * 60000);
    const tol = 5000; // clock drift between the test's Date.now() and applySyncCascade's internal one
    const near = (actual, expected) => typeof actual === 'number' && Math.abs(actual - expected) <= tol;
    const readTargets = () => JSON.parse(context.localStorage.getItem('gem-field-boss-targets') || '{}');
    const groupOf = (b) => b.syncGroup != null ? String(b.syncGroup) : null;
    const group = (g) => bossList.filter(b => groupOf(b) === g);
    const targets0 = readTargets(); // snapshot of boot-populated defaults before any sync

    // Case A: sync a group-C (780m) boss to 10h45m -> all group-C bosses exact; groups A/B untouched
    const remA = 38700000; // 10h45m
    const nowA = Date.now();
    const bossA = byTier(780)[0];
    if (bossA) fb.applySyncCascade(bossA.id, remA);
    const targetsA = readTargets();
    const caseA = !!bossA
      && byTier(780).every(b => near(targetsA[b.id], nowA + remA));
    ok = ok && caseA;
    console.log((caseA ? 'PASS' : 'FAIL') + '  case A: sync 780m boss -> all 780m bosses set to exact time');
    const caseAG = !!bossA
      && group('A').every(b => targetsA[b.id] === targets0[b.id])
      && group('B').every(b => targetsA[b.id] === targets0[b.id]);
    ok = ok && caseAG;
    console.log((caseAG ? 'PASS' : 'FAIL') + '  case A: group-C sync leaves groups A and B untouched');

    // Case B: sync a group-A (30m) boss to 25m -> all group-A bosses move; groups B/C untouched
    const remB = 1500000; // 25m
    const nowB = Date.now();
    const bossB = byTier(30)[0];
    if (bossB) fb.applySyncCascade(bossB.id, remB);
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
    if (bossC) fb.applySyncCascade(bossC.id, remC);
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
    const twoSameTier = tierBosses(780).slice(0, 2);
    if (twoSameTier.length === 2) fb.announceSpawnsBatched(twoSameTier);
    const groupNotifs = window.__notifications;
    const passGroupOne = twoSameTier.length === 2 && groupNotifs.length === 1
      && groupNotifs[0].title.indexOf('spawning in 1 minute') !== -1
      && twoSameTier.every(b => (groupNotifs[0].title + ' ' + groupNotifs[0].body).indexOf(b.name) !== -1);
    ok = ok && passGroupOne;
    console.log((passGroupOne ? 'PASS' : 'FAIL') + '  same-tier spawns collapse into ONE early "spawning in 1 minute" alert (' + JSON.stringify(groupNotifs) + ')');

    window.__notifications.length = 0;
    const onePerTier = [tierBosses(30)[0], tierBosses(600)[0], tierBosses(780)[0]].filter(Boolean);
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

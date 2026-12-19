/* Deterministic cross-region Group B diagnostics regression tests. */
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const code = fs.readFileSync(__dirname + '/fieldBosses.js', 'utf8');
const bossData = JSON.parse(fs.readFileSync(__dirname + '/gem_boss_timers.json', 'utf8'));

function makeContext(locale, timeZone) {
  const values = Object.create(null);
  const el = () => ({ innerHTML: '', textContent: '', value: '', style: {}, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, setAttribute() {}, querySelectorAll() { return []; }, querySelector() { return null; } });
  const document = { getElementById: () => el(), querySelector: () => el(), querySelectorAll: () => [], addEventListener() {} };
  const window = {
    gemApi: { loadBossData: async () => bossData, appVersion: '1.3.0' },
    setInterval: () => 0, clearInterval() {}, __notifications: [], __audioNotes: []
  };
  window.window = window;
  const context = {
    window, document, navigator: { language: locale, platform: 'test' },
    localStorage: { getItem: k => values[k] ?? null, setItem: (k, v) => { values[k] = String(v); }, removeItem: k => { delete values[k]; } },
    setInterval: window.setInterval, clearInterval: window.clearInterval, setTimeout, clearTimeout,
    console, Date, JSON, Math, Intl, URL, fetch: undefined
  };
  vm.createContext(context);
  vm.runInContext(code, context);
  return { context, fb: context.window.fieldBosses, values };
}

(async () => {
  const fixedNow = Date.parse('2026-12-17T00:00:00Z');
  // Group B anchor is 2026-12-19T21:00:00-05:00 (2026-12-20T02:00:00Z); at
  // fixedNow the next canonical 10h boundary is 2026-12-17T04:00:00Z.
  const expectedCanonical = Date.parse('2026-12-17T04:00:00Z');
  const zones = ['America/New_York', 'Australia/Sydney', 'Australia/Perth', 'Australia/Adelaide', 'Asia/Seoul'];
  const locales = ['en-US', 'en-AU', 'ko-KR'];

  for (const zone of zones) {
    for (const locale of locales) {
      const { fb } = makeContext(locale, zone);
      await fb.renderFieldBosses();
      const report = fb.getGroupBDiagnostics({ nowMs: fixedNow, timeZone: zone, locale });
      assert.strictEqual(report.canonicalTargetMs, expectedCanonical, `${zone}/${locale} canonical target`);
      assert.strictEqual(report.epochAnchorUtc, '2024-04-16T19:00:00.000Z');
      assert.strictEqual(report.detectedTimezone, zone);
      assert.strictEqual(report.detectedLocale, locale);
      assert.ok(report.groupBTargets.every(e => e.remainingMs > 0));
      assert.ok(report.groupBTargets.every(e => e.targetIsCanonical));
    }
  }

  // Absolute targets and countdowns are locale/time-zone independent; only
  // the localized wall-clock representation is allowed to vary.
  const { fb, values } = makeContext('en-US', 'UTC');
  await fb.renderFieldBosses();
  const targets = JSON.parse(values['gem-field-boss-targets']);
  const first = String(bossData.bosses.find(b => String(b.syncGroup) === 'B').id);
  const canonical = fb.getGroupBDiagnostics({ nowMs: fixedNow, timeZone: 'UTC', locale: 'en-US' }).canonicalTargetMs;
  targets[first] = canonical + 300 * 60000;
  values['gem-field-boss-targets'] = JSON.stringify(targets);
  values['gem-field-boss-group-b-migration-v1'] = '1';
  for (const phaseMinutes of [0, 300, 37]) {
    targets[first] = canonical + phaseMinutes * 60000;
    values['gem-field-boss-targets'] = JSON.stringify(targets);
    const report = fb.getGroupBDiagnostics({ nowMs: fixedNow, timeZone: 'UTC', locale: 'en-US' });
    const item = report.groupBTargets.find(e => e.bossId === first);
    assert.strictEqual(item.differenceFromCanonicalMinutes, phaseMinutes);
    assert.strictEqual(item.normalizedPhaseDifferenceMinutes, phaseMinutes);
  }

  // A first-run migration repairs an off-grid target, but a completed marker
  // makes later launches preserve it. Expiry rolling advances by 600 minutes
  // and therefore preserves the same phase difference.
  values['gem-field-boss-group-b-migration-v1'] = null;
  targets[first] = canonical + 300 * 60000;
  values['gem-field-boss-targets'] = JSON.stringify(targets);
  assert.strictEqual(fb.migrateGroupBTargets(fixedNow), true);
  assert.strictEqual(JSON.parse(values['gem-field-boss-targets'])[first], canonical);
  targets[first] = canonical + 300 * 60000;
  values['gem-field-boss-targets'] = JSON.stringify(targets);
  values['gem-field-boss-group-b-migration-v1'] = '1';
  assert.strictEqual(fb.migrateGroupBTargets(fixedNow), false);
  fb.autoRollExpired(fixedNow);
  assert.strictEqual(JSON.parse(values['gem-field-boss-targets'])[first], canonical + 300 * 60000);

  const us = fb.getGroupBDiagnostics({ nowMs: fixedNow, timeZone: 'America/New_York', locale: 'en-US' });
  const ko = fb.getGroupBDiagnostics({ nowMs: fixedNow, timeZone: 'Asia/Seoul', locale: 'ko-KR' });
  assert.deepStrictEqual(us.groupBTargets.map(e => e.storedTargetMs), ko.groupBTargets.map(e => e.storedTargetMs));
  assert.notStrictEqual(us.canonicalTargetLocal, ko.canonicalTargetLocal);
  console.log('PASS Group B deterministic cross-region/locale diagnostics');
  console.log('PASS Group B reports 0m, 300m, and arbitrary phase differences');
})().catch(error => { console.error('FAIL', error); process.exitCode = 1; });

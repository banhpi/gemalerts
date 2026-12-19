const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const storage = new Map();
const localStorage = {
  getItem(key) { return storage.has(key) ? storage.get(key) : null; },
  setItem(key, value) { storage.set(key, String(value)); },
  removeItem(key) { storage.delete(key); }
};
let clipboardText = '';
const scheduledChimes = [];
const scheduledToasts = [];
const scheduledNotifications = [];
const document = {
  readyState: 'loading',
  addEventListener() {}
};
const window = {
  fieldBosses: {
    getBossTargets() { return JSON.parse(localStorage.getItem('gem-field-boss-targets') || '{}'); },
    loadOrder() {
      return JSON.parse(localStorage.getItem('gem_boss_order') || '{}');
    },
    playChime() { scheduledChimes.push('played'); },
    showToast(title, body) { scheduledToasts.push({ title, body }); }
  },
  gemApi: {
    showNotification(title, body) { scheduledNotifications.push({ title, body }); }
  }
};
const context = {
  window,
  document,
  localStorage,
  navigator: { clipboard: { writeText: async text => { clipboardText = text; } } },
  console,
  Date,
  Intl,
  JSON,
  Math,
  Set,
  Map
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(`${__dirname}/dashboard.js`, 'utf8'), context, {
  filename: 'dashboard.js'
});

const dashboard = window.gemDashboard;
const event = dashboard.WORLD_EVENTS[0];
const originalPortraits = {
  'Sunflower Pond Monkey': 'boss_icons/220012.png',
  'Muertos Chief': 'boss_icons/220022.png',
  'Mighty Victor': 'boss_icons/250519.png',
  'Hollow Knight Footman': 'boss_icons/220015.png'
};
for (const group of dashboard.BOSS_GROUPS) {
  for (const boss of group.bosses) {
    if (originalPortraits[boss.name]) assert.equal(boss.icon, originalPortraits[boss.name]);
  }
}

const springNow = Date.parse('2026-03-08T12:00:00Z');
const springStart = dashboard.getScheduleOccurrence(event, springNow);
assert.equal(springStart.startsAt, Date.parse('2026-03-08T13:00:00Z'));
assert.equal(springStart.active, false);

const fallNow = Date.parse('2026-11-01T13:00:00Z');
const fallStart = dashboard.getScheduleOccurrence(event, fallNow);
assert.equal(fallStart.startsAt, Date.parse('2026-11-01T14:00:00Z'));

localStorage.setItem('gem.dashboard.factionWar', JSON.stringify({
  day: 6,
  time: '09:00',
  durationMinutes: 60
}));
const warStart = Date.parse('2026-03-14T13:00:00Z');
assert.equal(dashboard.factionWarPhase(warStart - 1).label, 'UPCOMING');
const registration = dashboard.factionWarPhase(warStart);
assert.equal(registration.label, 'REGISTRATION');
assert.equal(registration.badgeClass, 'is-registration');
assert.equal(registration.targetLabel, 'Registration closes');
assert.equal(registration.targetAt, warStart + 50 * 60_000);
const assigning = dashboard.factionWarPhase(warStart + 50 * 60_000);
assert.equal(assigning.label, 'ASSIGNING TEAMS');
assert.equal(assigning.badgeClass, 'is-assigning-teams');
assert.equal(assigning.targetLabel, 'War starts');
assert.equal(assigning.targetAt, warStart + 55 * 60_000);
const activeWar = dashboard.factionWarPhase(warStart + 55 * 60_000);
assert.equal(activeWar.label, 'WAR ACTIVE');
assert.equal(activeWar.badgeClass, 'is-war-active');
assert.equal(dashboard.factionWarPhase(warStart + 70 * 60_000).label, 'WAR ACTIVE');
assert.equal(activeWar.targetLabel, 'War ends');
assert.equal(activeWar.targetAt, warStart + 80 * 60_000);
const warEnded = dashboard.factionWarPhase(warStart + 80 * 60_000);
assert.equal(warEnded.label, 'UPCOMING');
assert.equal(warEnded.startsAt, Date.parse('2026-03-21T13:00:00Z'));

localStorage.setItem('gem_boss_order', JSON.stringify({ 220005: 1, 220001: 2 }));
localStorage.setItem('gem.dashboard.hiddenBosses', JSON.stringify(['220005']));
const route = dashboard.visibleBossRoute();
assert.equal(route[0].name, 'Hill Giant');
assert.equal(route.length, 16);
assert.equal(route.some(boss => String(boss.id) === '220005'), false);

const allBossIds = new Set(dashboard.BOSS_GROUPS.flatMap(group => group.bosses.map(boss => String(boss.id))));
const hiddenGroupA = new Set(dashboard.BOSS_GROUPS[0].bosses.map(boss => String(boss.id)));
assert.deepEqual(Array.from(dashboard.getVisibleBossGroupIds(hiddenGroupA)), ['B', 'C']);
assert.deepEqual(Array.from(dashboard.getVisibleBossGroupIds(allBossIds)), []);
assert.equal(dashboard.isBossAlertEligible(dashboard.BOSS_GROUPS[0].bosses[0].id, hiddenGroupA), false);
assert.equal(dashboard.isBossAlertEligible(dashboard.BOSS_GROUPS[1].bosses[0].id, hiddenGroupA), true);
assert.equal(dashboard.isBossAlertEligible(dashboard.BOSS_GROUPS[1].bosses[0].id, allBossIds), false);
for (const group of dashboard.BOSS_GROUPS) {
  const hiddenGroup = new Set(allBossIds);
  for (const boss of group.bosses) hiddenGroup.add(String(boss.id));
  assert.equal(dashboard.getVisibleBossGroupIds(hiddenGroup).includes(group.id), false);
  for (const boss of group.bosses) {
    assert.equal(dashboard.isBossAlertEligible(boss.id, hiddenGroup), false);
  }
  hiddenGroup.delete(String(group.bosses[0].id));
  assert.equal(dashboard.getVisibleBossGroupIds(hiddenGroup).includes(group.id), true);
}
const routeBosses = dashboard.visibleBossRoute();
assert.equal(routeBosses.find(boss => boss.name === 'Mighty Victor').level, 84);
assert.equal(routeBosses.find(boss => boss.name === 'Hollow Knight Footman').level, 82);

localStorage.setItem('gem-alert-lead-minutes', '15');
const scheduled = dashboard.getUpcomingScheduledAlerts(springNow);
assert.equal(scheduled.length, 1);
assert.equal(scheduled[0].id, event.id);
assert.equal(scheduled[0].atMs, Date.parse('2026-03-08T12:45:00Z'));
localStorage.setItem('gem.dashboard.alerts', JSON.stringify({ [event.id]: false }));
assert.equal(dashboard.getUpcomingScheduledAlerts(springNow).length, 0);

localStorage.setItem('gem.dashboard.alerts', '{}');
localStorage.setItem('gem-alert-lead-minutes', '30');
localStorage.setItem('gem.dashboard.dungeonRuns', JSON.stringify([
  { id: 'weekly-dungeon', dayOfWeek: 6, time: '11:00' }
]));
const firstDungeonAlerts = dashboard.getUpcomingScheduledAlerts(Date.parse('2026-03-07T14:00:00Z'));
const firstDungeonAlert = firstDungeonAlerts.find(alert => alert.id === 'weekly-dungeon');
assert.equal(firstDungeonAlert.title, 'Faction Dungeon');
assert.equal(firstDungeonAlert.atMs, Date.parse('2026-03-07T15:30:00Z'));
assert.equal(firstDungeonAlert.eventAtMs, Date.parse('2026-03-07T16:00:00Z'));

const nextWeekAlerts = dashboard.getUpcomingScheduledAlerts(Date.parse('2026-03-14T14:00:00Z'));
const nextWeekDungeon = nextWeekAlerts.find(alert => alert.id === 'weekly-dungeon');
assert.equal(nextWeekDungeon.atMs, Date.parse('2026-03-14T14:30:00Z'));
assert.equal(nextWeekDungeon.eventAtMs, Date.parse('2026-03-14T15:00:00Z'));

localStorage.setItem('gem.dashboard.dungeonRuns', JSON.stringify([
  { id: 'legacy-dungeon', name: 'Old name', startsAt: Date.parse('2026-03-14T15:00:00Z') }
]));
const migratedAlerts = dashboard.getUpcomingScheduledAlerts(Date.parse('2026-03-14T14:00:00Z'));
assert.equal(migratedAlerts.find(alert => alert.id === 'legacy-dungeon').eventAtMs,
  Date.parse('2026-03-14T15:00:00Z'));
assert.deepEqual(JSON.parse(localStorage.getItem('gem.dashboard.dungeonRuns')), [
  { id: 'legacy-dungeon', dayOfWeek: 6, time: '11:00' }
]);

scheduledChimes.length = 0;
scheduledToasts.length = 0;
scheduledNotifications.length = 0;
localStorage.setItem('gem.dashboard.alerts', '{}');
localStorage.setItem('gem.dashboard.alerted', '{}');
localStorage.setItem('gem-alert-lead-minutes', '15');
localStorage.setItem('gem.dashboard.factionWar', JSON.stringify({ day: 6, time: '09:05' }));
localStorage.setItem('gem.dashboard.dungeonRuns', JSON.stringify([
  { id: 'alert-dungeon', dayOfWeek: 6, time: '09:03' }
]));
const alertCheckNow = Date.parse('2026-03-14T12:50:00Z');
const registrationAlarm = dashboard.getUpcomingScheduledAlerts(Date.parse('2026-03-14T12:49:00Z'))
  .find(alert => alert.id === 'faction-war-registration');
assert.equal(registrationAlarm.atMs, Date.parse('2026-03-14T12:50:00Z'));
dashboard.checkScheduledAlerts(alertCheckNow);
assert.equal(scheduledChimes.length, 3);
assert.deepEqual(scheduledToasts.map(item => item.title).sort(), [
  'Faction Dungeon',
  'Faction War Registration',
  'Land of the Dead: Night'
]);
assert.equal(scheduledNotifications.length, 3);
dashboard.checkScheduledAlerts(alertCheckNow);
assert.equal(scheduledChimes.length, 3);

scheduledChimes.length = 0;
scheduledToasts.length = 0;
scheduledNotifications.length = 0;
localStorage.setItem('gem.dashboard.alerted', '{}');
localStorage.setItem('gem-alert-lead-minutes', '60');
dashboard.checkScheduledAlerts(Date.parse('2026-03-14T12:05:00Z'));
assert.equal(scheduledChimes.length, 3);

scheduledChimes.length = 0;
scheduledToasts.length = 0;
scheduledNotifications.length = 0;
localStorage.setItem('gem.dashboard.alerted', '{}');
localStorage.setItem('gem-alert-lead-minutes', '15');
const warStartAlarm = dashboard.getUpcomingScheduledAlerts(Date.parse('2026-03-14T13:44:00Z'))
  .find(alert => alert.id === 'faction-war-start');
assert.equal(warStartAlarm.atMs, Date.parse('2026-03-14T13:45:00Z'));
dashboard.checkScheduledAlerts(Date.parse('2026-03-14T13:45:00Z'));
assert.deepEqual(scheduledToasts.map(item => item.title), ['Faction War Start']);
assert.equal(scheduledChimes.length, 1);

scheduledChimes.length = 0;
scheduledToasts.length = 0;
scheduledNotifications.length = 0;
localStorage.setItem('gem.dashboard.alerted', '{}');
localStorage.setItem('gem-alert-lead-minutes', '1');
dashboard.checkScheduledAlerts(Date.parse('2026-03-14T12:59:00Z'));
assert.deepEqual(scheduledToasts.map(item => item.title), ['Land of the Dead: Night']);
assert.equal(scheduledChimes.length, 1);

localStorage.setItem('gem.dashboard.dungeonRuns', '[]');
localStorage.setItem('gem-alert-lead-minutes', '15');
const now = Date.now();
const targets = {};
for (const group of dashboard.BOSS_GROUPS) {
  const delay = group.id === 'A' ? 4 * 60_000 + 10_000
    : group.id === 'B' ? 20 * 60_000 + 10_000
      : 60 * 60_000;
  group.bosses.forEach(boss => { targets[boss.id] = now + delay; });
}
localStorage.setItem('gem-field-boss-targets', JSON.stringify(targets));
localStorage.setItem('gem_boss_order', JSON.stringify({ 220005: 1, 220001: 2 }));
localStorage.setItem('gem.dashboard.hiddenBosses', JSON.stringify(['220006']));
dashboard.copyGuildOrder().then(() => {
  assert.ok(clipboardText.startsWith('GEM Guild Order'));
  assert.ok(clipboardText.indexOf('1. Phobitan Chieftain') < clipboardText.indexOf('2. Hill Giant'));
  assert.match(clipboardText, /Phobitan Chieftain \(in 21 min\)/);
  assert.match(clipboardText, /Hill Giant \(in 5 min\)/);
  assert.ok(!clipboardText.includes('Pollux'));
  assert.ok(!clipboardText.includes('Sunflower Pond Monkey'));
  console.log('PASS dashboard portraits, DST recurrence, master order editor data, visible-wave copying, and configurable alerts');
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});

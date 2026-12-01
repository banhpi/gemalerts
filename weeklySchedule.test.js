/* Smoke-test harness for weeklySchedule.js (run with: node weeklySchedule.test.js) */
const fs = require('fs');
const vm = require('vm');

const code = fs.readFileSync(__dirname + '/weeklySchedule.js', 'utf8');

const window = { weeklySchedule: undefined };
window.window = window;

const context = {
  window,
  navigator: { platform: 'win32' },
  console,
  Date,
  JSON,
  Math,
};
vm.createContext(context);
vm.runInContext(code, context);

const ws = context.window.weeklySchedule;
if (!ws) { console.error('FAIL: window.weeklySchedule not exported'); process.exit(1); }

// Fixed reference: Tue 2026-11-24 20:30 (local). Friday 20:00 is 2026-11-27.
const now = new Date(2026, 10, 24, 20, 30).getTime();
let ok = true;
function check(label, pass, detail) {
  ok = ok && pass;
  console.log((pass ? 'PASS' : 'FAIL') + '  ' + label + (detail !== undefined ? '  -> ' + detail : ''));
}

// --- parseTime ---
check('parseTime("20:00")', JSON.stringify(ws.parseTime('20:00')) === '{"hour":20,"minute":0}', JSON.stringify(ws.parseTime('20:00')));
check('parseTime("25:00") is null', ws.parseTime('25:00') === null);
check('parseTime("abc") is null', ws.parseTime('abc') === null);
check('parseTime(12) is null', ws.parseTime(12) === null);

// --- nextWeeklyOccurrence ---
const fri2000 = new Date(2026, 10, 27, 20, 0).getTime();
const t1 = ws.nextWeeklyOccurrence(5, 20, 0, now);
check('weekly target is upcoming Fri 20:00', t1 === fri2000, t1);
check('weekly target is in the future', t1 > now);
check('weekly target day is Friday', new Date(t1).getDay() === 5);

// Slot already passed -> same weekday next week.
const friAfter = new Date(2026, 10, 27, 21, 0).getTime(); // Fri 21:00, after the 20:00 slot
const t2 = ws.nextWeeklyOccurrence(5, 20, 0, friAfter);
check('passed slot rolls to same weekday next week', t2 === new Date(2026, 11, 4, 20, 0).getTime(), t2);

// Exact +7-day roll: now at the Friday slot itself.
const t3 = ws.nextWeeklyOccurrence(5, 20, 0, fri2000);
check('rollover at slot time is exactly +7 days', t3 - fri2000 === 7 * 24 * 3600 * 1000, t3 - fri2000);

// Invalid input throws.
let threw = false;
try { ws.nextWeeklyOccurrence(9, 20, 0, now); } catch (e) { threw = true; }
check('invalid day throws', threw);
threw = false;
try { ws.nextWeeklyOccurrence(5, 24, 0, now); } catch (e) { threw = true; }
check('invalid hour throws', threw);

// --- nextDailyOccurrence ---
const d1 = ws.nextDailyOccurrence(21, 0, now);
check('daily target is tonight 21:00 (future)', d1 === new Date(2026, 10, 24, 21, 0).getTime(), d1);
const d2 = ws.nextDailyOccurrence(20, 0, now);
check('passed daily slot rolls +1 day', d2 === new Date(2026, 10, 25, 20, 0).getTime(), d2);

// --- formatting ---
check('formatCountdown(3671000)', ws.formatCountdown(3671000) === '01:01:11', ws.formatCountdown(3671000));
check('formatCountdown clamps negatives', ws.formatCountdown(-5000) === '00:00:00');
check('formatScheduleLabel weekly', ws.formatScheduleLabel(5, 20, 0) === 'Every Friday \u00b7 20:00', ws.formatScheduleLabel(5, 20, 0));
check('formatScheduleLabel daily', ws.formatScheduleLabel(null, 8, 5) === 'Every day \u00b7 08:05', ws.formatScheduleLabel(null, 8, 5));
check('formatEventDate', ws.formatEventDate(fri2000) === 'Fri 27/11 20:00', ws.formatEventDate(fri2000));

// --- buildTimer ---
const timer = ws.buildTimer({ name: 'Faction War', category: 'faction-war', day: 5, hour: 20, minute: 0, nowMs: now });
check('buildTimer weekly target', timer.targetTime === fri2000, timer.targetTime);
check('buildTimer weekly fields', timer.day === 5 && timer.hour === 20 && timer.minute === 0 && timer.schedule === 'weekly');
const daily = ws.buildTimer({ name: 'Faction Dungeon', category: 'faction-dungeon', hour: 21, minute: 15, nowMs: now });
check('buildTimer daily (no day) target', daily.targetTime === new Date(2026, 10, 24, 21, 15).getTime(), daily.targetTime);

// --- rollTimer (auto +7 day advance) ---
const rolled = ws.rollTimer(timer, fri2000);
check('rollTimer returns new object', rolled !== timer);
check('rollTimer keeps old target intact', timer.targetTime === fri2000);
check('rollTimer advances exactly +7 days', rolled.targetTime === fri2000 + 7 * 24 * 3600 * 1000, rolled.targetTime);
const dailyRolled = ws.rollTimer(daily, daily.targetTime);
check('rollTimer daily advances exactly +1 day', dailyRolled.targetTime === daily.targetTime + 24 * 3600 * 1000, dailyRolled.targetTime);
threw = false;
try { ws.rollTimer(null, now); } catch (e) { threw = true; }
check('rollTimer(null) throws', threw);

// --- emblems ---
const war = ws.getEmblemSvg('faction-war');
check('war emblem is inline svg', typeof war === 'string' && war.includes('<svg') && war.includes('viewBox'));
check('war emblem uses antique gold', war.includes('#d4af37'));
const dungeon = ws.getEmblemSvg('faction-dungeon');
check('dungeon emblem is inline svg', typeof dungeon === 'string' && dungeon.includes('<svg') && dungeon.includes('viewBox'));
check('dungeon emblem uses antique gold', dungeon.includes('#d4af37'));
check('unknown category -> null', ws.getEmblemSvg('boss') === null);

console.log(ok ? '\nALL CHECKS PASSED' : '\nSOME CHECKS FAILED');
process.exit(ok ? 0 : 1);
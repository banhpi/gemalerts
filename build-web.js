// build-web.js — Copy the pure-web app files into www/ so Capacitor can
// bundle them for Android. The Electron .exe build is never touched: it loads
// the ROOT index.html / dashboard.js, never www/.
//
// Run:  node build-web.js        (or: npm run build:web)
//
// What it does:
//   1. Copies the dashboard source files + boss_icons/ into www/.
//   2. Copies web/shim.js -> www/shim.js  (the Android bridge).
//   3. Rewrites www/index.html (from the clean root index.html) so it loads
//      shim.js before the app scripts — idempotently, and without ever
//      modifying the root index.html that Electron uses.
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const OUT = path.join(ROOT, 'www');

// Individual files to copy (web-facing only). index.html is handled separately
// below because it needs the shim <script> injected. Electron-only artifacts
// (main.js, preload.js, *.test.js, *.ico, package.json) are deliberately NOT
// shipped in the apk.
const FILES = [
  'styles.css',
  'dashboard.js',
  'updateChecker.js',
  'fieldBosses.js',
  'gem_boss_timers.json',
  'tray-icon.png',
  'banner.png',
];

// Directories to copy wholesale.
const DIRS = ['boss_icons'];

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function requireExists(p, kind) {
  if (!fs.existsSync(p)) throw new Error(`Missing required ${kind}: ${p}`);
}

function copyFile(srcName) {
  requireExists(path.join(ROOT, srcName), `file ${srcName}`);
  fs.copyFileSync(path.join(ROOT, srcName), path.join(OUT, path.basename(srcName)));
  console.log(`  copied ${srcName}`);
}

function copyDir(dirName) {
  requireExists(path.join(ROOT, dirName), `directory ${dirName}/`);
  fs.cpSync(path.join(ROOT, dirName), path.join(OUT, dirName), { recursive: true });
  console.log(`  copied ${dirName}/`);
}

// Idempotently inject <script src="shim.js"></script> into a <head> of an HTML
// string. Returns the modified string (unchanged if already present).
function injectShim(html) {
  const already = /<script[^>]*\bsrc=["']?shim\.js["']?[^>]*>/i.test(html);
  if (already) return { html: html, injected: false };
  const headMatch = html.match(/<head[^>]*>/i);
  if (!headMatch) {
    // No <head> tag — prepend the script right after <html ...> if present, else
    // at the very top. (Unlikely for this app, but keep it robust.)
    if (/<html[^>]*>/i.test(html)) {
      return { html: html.replace(/(<html[^>]*>)/i, '$1\n  <script src="shim.js"><\/script>\n  <script src="alarmScheduler.js"><\/script>'), injected: true };
    }
    return { html: '<script src="shim.js"></script>\n<script src="alarmScheduler.js"></script>\n' + html, injected: true };
  }
  const idx = headMatch.index + headMatch[0].length;
  const next = html.slice(idx).match(/\s*<\/head>/i);
  const insert = '<script src="shim.js"></script>\n<script src="alarmScheduler.js"></script>\n  ';
  if (next) {
    const insertAt = idx + next.index;
    return { html: html.slice(0, insertAt) + insert + html.slice(insertAt), injected: true };
  }
  return { html: html.slice(0, idx) + '\n  ' + insert + html.slice(idx), injected: true };
}

function main() {
  console.log('Building www/ for Capacitor (Android)...\n');
  ensureDir(OUT);

  // 1. Plain file + directory copies.
  for (const f of FILES) copyFile(f);
  for (const d of DIRS) copyDir(d);

  // 2. Android bridge shim + background alarm scheduler.
  const shimSrc = path.join(ROOT, 'web', 'shim.js');
  requireExists(shimSrc, 'file web/shim.js');
  fs.copyFileSync(shimSrc, path.join(OUT, 'shim.js'));
  console.log('  copied web/shim.js -> www/shim.js');
  const alarmSrc = path.join(ROOT, 'web', 'alarmScheduler.js');
  requireExists(alarmSrc, 'file web/alarmScheduler.js');
  fs.copyFileSync(alarmSrc, path.join(OUT, 'alarmScheduler.js'));
  console.log('  copied web/alarmScheduler.js -> www/alarmScheduler.js');

  // 3. index.html: start from the CLEAN root index.html and inject the shim.
  const srcHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const { html: outHtml, injected } = injectShim(srcHtml);
  fs.writeFileSync(path.join(OUT, 'index.html'), outHtml);
  console.log(injected ? '  injected <script src="shim.js"> into www/index.html'
                       : '  www/index.html already loads shim.js');

  console.log('\nwww/ is ready.');
  console.log('Next steps:');
  console.log('  npx cap sync android        # (re)bundle + copy into android/');
  console.log('  cd android ; .\\gradlew.bat assembleDebug   # produce the .apk');
}

try {
  main();
} catch (err) {
  console.error('\nbuild-web.js failed:', err.message);
  process.exit(1);
}

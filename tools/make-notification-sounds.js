// make-notification-sounds.js — Generate the Android notification sounds:
//   android/app/src/main/res/raw/gemalert.wav  (two-tone chime, A5 -> E5, ~0.8s)
//   android/app/src/main/res/raw/silent.wav    (300 ms of silence)
//
// Pure Node, zero dependencies: synthesizes 16-bit PCM WAV and writes it.
// Run:  node tools/make-notification-sounds.js
'use strict';

const fs = require('fs');
const path = require('path');

const SAMPLE_RATE = 44100;
const OUT_DIR = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'res', 'raw');

function sine(samples, freq, phase) {
  for (let i = 0; i < samples.length; i++) {
    samples[i] += Math.sin(phase + (2 * Math.PI * freq * i) / SAMPLE_RATE);
  }
}

function fadeEdge(samples, ms, dir) {
  // dir: 'in' | 'out' — linear fade over the last/first `ms` of the buffer.
  const n = Math.min(Math.floor((SAMPLE_RATE * ms) / 1000), samples.length);
  const k = samples.length - n;
  for (let i = 0; i < n; i++) {
    const t = (i + 1) / (n + 1);
    const f = dir === 'in' ? t : (1 - t);
    samples[dir === 'in' ? i : k + i] *= f;
  }
}

function makeTone(freq, ms, amp) {
  const n = Math.floor((SAMPLE_RATE * ms) / 1000);
  const s = new Float32Array(n);
  sine(s, freq, 0);
  fadeEdge(s, 25, 'in');
  fadeEdge(s, 60, 'out');
  for (let i = 0; i < n; i++) s[i] *= amp;
  return s;
}

function concat(parts) {
  const total = parts.reduce((a, s) => a + s.length, 0);
  const out = new Float32Array(total);
  let o = 0;
  for (const s of parts) { out.set(s, o); o += s.length; }
  return out;
}

function wavBuffer(samples) {
  const dataLen = samples.length * 2;
  const buf = Buffer.alloc(44 + dataLen);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataLen, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);          // fmt chunk size
  buf.writeUInt16LE(1, 20);           // PCM
  buf.writeUInt16LE(1, 22);           // mono
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32);           // block align
  buf.writeUInt16LE(16, 34);          // bits per sample
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataLen, 40);
  for (let i = 0; i < samples.length; i++) {
    let v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

function writeWav(file, samples) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const p = path.join(OUT_DIR, file);
  fs.writeFileSync(p, wavBuffer(samples));
  console.log(`  wrote ${p} (${(fs.statSync(p).size / 1024).toFixed(1)} KB)`);
}

// Two-tone chime: A5 (880 Hz) into E5 (659.25 Hz) — warm "dun-dun" gong.
const chime = concat([makeTone(880, 350, 0.42), makeTone(659.25, 450, 0.38)]);
// Silent sound (used by the vibrate-only channel).
const silence = new Float32Array((SAMPLE_RATE * 300) / 1000);

console.log('Generating notification sounds in android/app/src/main/res/raw/...');
writeWav('gemalert.wav', chime);
writeWav('silent.wav', silence);
console.log('Done.');

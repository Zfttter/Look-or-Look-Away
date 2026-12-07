// Pre-render the listener's questions to audio + word timings (run once, offline; no API key in the page).
//
//   node tools/render-audio.mjs                         # default voice
//   node tools/render-audio.mjs --voice "Zoe (Premium)" # any voice from --list
//   node tools/render-audio.mjs --list
//
// Text comes from js/script.js (the shared DIALOGUE constant), so the audio is generated from the exact
// wording all groups see. Output: audio/<id>.wav (16-bit mono PCM) + audio/manifest.json with, per line,
// the text, its SHA-256, the file's SHA-256 and the word timings TalkingHead's speakAudio needs.
// The page refuses to start if a manifest text differs from DIALOGUE.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIALOGUE } from '../js/script.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SWIFT = join(ROOT, 'tools/tts/render.swift');
const OUT = join(ROOT, 'audio');

const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };

if (argv.includes('--list')) {
  process.stdout.write(execFileSync('swift', [SWIFT, '--list'], { encoding: 'utf8' }));
  process.exit(0);
}

const VOICE = opt('--voice', 'Samantha');
const RATE = opt('--rate', null);          // AVSpeechUtterance rate; default = system default (0.5)
const TAIL_MS = 150;                       // silence kept after the last voiced sample
const SILENCE = 0.01;                      // |amplitude| below this counts as silence (float scale)

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// 16-bit mono PCM WAV
function wav(samples, sampleRate) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), i * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// Last frame in [from, to) whose amplitude exceeds SILENCE, or -1
function lastVoiced(x, from, to) {
  for (let i = Math.min(to, x.length) - 1; i >= from; i--) if (Math.abs(x[i]) > SILENCE) return i;
  return -1;
}

const tmp = mkdtempSync(join(tmpdir(), 'render-audio-'));
try {
  const lines = Object.entries(DIALOGUE).map(([id, text]) => ({ id, text }));
  writeFileSync(join(tmp, 'lines.json'), JSON.stringify(lines));
  const swiftArgs = [SWIFT, join(tmp, 'lines.json'), tmp, VOICE, ...(RATE ? [RATE] : [])];
  process.stdout.write(execFileSync('swift', swiftArgs, { encoding: 'utf8' }));
  const raw = JSON.parse(readFileSync(join(tmp, 'render-raw.json'), 'utf8'));

  mkdirSync(OUT, { recursive: true });
  const manifest = {
    generatedAt: new Date().toISOString(),
    engine: 'macOS AVSpeechSynthesizer (offline), word marks reported by the synthesizer',
    voice: { name: raw[0].voiceName, identifier: raw[0].voiceIdentifier, quality: raw[0].voiceQuality },
    rate: raw[0].rate,
    lines: {}
  };

  for (const r of raw) {
    const text = DIALOGUE[r.id];
    // decode the synthesizer's output to float mono samples
    const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', join(tmp, r.file), '-ac', '1', '-f', 'f32le', '-'],
                             { maxBuffer: 1 << 28 });
    const x = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
    const sr = r.sampleRate;
    const ms = (frames) => Math.round(frames / sr * 1000);

    const end = lastVoiced(x, 0, x.length);
    const samples = x.slice(0, Math.min(x.length, end + 1 + Math.round(TAIL_MS / 1000 * sr)));

    // words: synthesizer marks -> start frame; end = last voiced frame before the next word starts
    const marks = r.words.map(w => ({
      word: text.slice(w.location, w.location + w.length),
      start: Math.round(w.byteOffset / r.bytesPerFrame)
    }));
    const words = [], wtimes = [], wdurations = [];
    marks.forEach((m, i) => {
      const lipWord = m.word.replace(/[^\p{L}\p{N}']/gu, ''); // drop punctuation / dashes for lip-sync
      if (!lipWord) return;
      const next = i + 1 < marks.length ? marks[i + 1].start : end + 1;
      const v = lastVoiced(x, m.start, next);
      const stop = Math.max(m.start + Math.round(0.08 * sr), v + 1 + Math.round(0.02 * sr));
      words.push(lipWord);
      wtimes.push(ms(m.start));
      wdurations.push(ms(Math.min(stop, next) - m.start));
    });

    const file = `${r.id}.wav`;
    const bytes = wav(samples, sr);
    writeFileSync(join(OUT, file), bytes);
    manifest.lines[r.id] = {
      file,
      text,
      textSha256: sha256(Buffer.from(text, 'utf8')),
      fileSha256: sha256(bytes),
      sampleRate: sr,
      durationMs: ms(samples.length),
      words, wtimes, wdurations
    };
    const missing = text.split(/\s+/).filter(Boolean).length - words.length;
    console.log(`${r.id.padEnd(8)} ${String(ms(samples.length)).padStart(6)} ms  ${words.length} words` +
                (missing ? `  (${missing} tokens without a mark, e.g. dashes)` : ''));
  }

  writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`wrote ${OUT}/manifest.json`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

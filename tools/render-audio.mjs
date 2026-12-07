// Pre-render the listener's questions to audio + word timings. Run once, offline, on the researcher's
// machine; the page only ever loads the resulting files (no API key in the page, all groups hear the
// same files).
//
// ElevenLabs (default engine). Put the key in a file named .env in the project folder (git-ignored):
//     ELEVENLABS_API_KEY=...
//   node --env-file=.env tools/render-audio.mjs --list-voices            # pick a voice
//   node --env-file=.env tools/render-audio.mjs --voice <voice_id>       # render all questions
//
// macOS system voice (offline fallback, development only):
//   node tools/render-audio.mjs --engine macos [--voice Samantha]
//
// Text comes from js/script.js (the shared DIALOGUE constant). Output: audio/<id>.wav (16-bit mono PCM)
// + audio/manifest.json with, per line, the text, its SHA-256, the file's SHA-256 and the word timings
// TalkingHead's speakAudio needs. The page refuses to start if a manifest text differs from DIALOGUE.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIALOGUE } from '../js/script.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SWIFT = join(ROOT, 'tools/tts/render.swift');

const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const OUT = opt('--out', join(ROOT, 'audio')); // --out only for testing; the page loads ./audio/
const ENGINE = opt('--engine', 'elevenlabs');

// ---- ElevenLabs settings (fixed for the study; recorded in the manifest) ----
// API: POST {base}/v1/text-to-speech/{voice_id}/with-timestamps -> { audio_base64, alignment, normalized_alignment }
// Values below are the documented defaults, written out so the manifest records exactly what was used.
const ELEVEN = {
  base: process.env.ELEVENLABS_API_BASE || 'https://api.elevenlabs.io', // regional base URLs also documented
  modelId: opt('--model', 'eleven_multilingual_v2'),
  outputFormat: 'wav_24000',           // WAV container (no guessing raw PCM layout); 44.1 kHz needs Pro tier
  voiceSettings: { stability: 0.5, similarity_boost: 0.75, style: 0, use_speaker_boost: true, speed: 1 },
  seed: 20261207,                      // best-effort reproducibility (the API does not guarantee determinism)
  applyTextNormalization: 'auto'
};

const TAIL_MS = 150;     // silence kept after the last voiced sample
const SILENCE = 0.01;    // |amplitude| below this counts as silence (float scale)

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function wav(samples, sampleRate) { // 16-bit mono PCM WAV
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

// any audio file -> mono float samples at its own rate (ffmpeg)
function decode(file) {
  const rate = Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate',
                                               '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8' }).trim());
  const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
  return { x: new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4), sampleRate: rate };
}

function lastVoiced(x, from, to) {
  for (let i = Math.min(to, x.length) - 1; i >= from; i--) if (Math.abs(x[i]) > SILENCE) return i;
  return -1;
}

const lipWord = (w) => w.replace(/[^\p{L}\p{N}']/gu, ''); // drop punctuation / dashes for lip-sync

// ---------------- engine: ElevenLabs ----------------
async function eleven(path, init = {}) {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) throw new Error('ELEVENLABS_API_KEY is not set. Put it in .env and run with: node --env-file=.env tools/render-audio.mjs ...');
  const res = await fetch(ELEVEN.base + path, { ...init, headers: { 'xi-api-key': key, ...(init.headers || {}) } });
  if (!res.ok) throw new Error(`ElevenLabs ${res.status} ${res.statusText}: ${(await res.text()).slice(0, 500)}`);
  return res.json();
}

async function listVoices() {
  let token = null;
  const rows = [];
  do {
    const q = new URLSearchParams({ page_size: '100', ...(token ? { next_page_token: token } : {}) });
    const r = await eleven(`/v2/voices?${q}`);
    for (const v of r.voices) rows.push(v);
    token = r.has_more ? r.next_page_token : null;
  } while (token);
  for (const v of rows) {
    const labels = Object.entries(v.labels || {}).map(([k, val]) => `${k}=${val}`).join(' ');
    console.log(`${v.voice_id}\t${v.name}\t${v.category ?? ''}\t${labels}`);
    if (v.preview_url) console.log(`\t\tpreview: ${v.preview_url}`);
  }
}

// Words with start/end times from the per-character alignment of the ORIGINAL text
function wordsFromAlignment(text, al) {
  const chars = al.characters;
  if (chars.join('') !== text) {
    throw new Error('alignment characters do not reproduce the input text; cannot map word timings safely');
  }
  const words = [];
  for (const m of text.matchAll(/\S+/g)) {
    const idx = [];
    for (let i = m.index; i < m.index + m[0].length; i++) if (/[\p{L}\p{N}]/u.test(text[i])) idx.push(i);
    if (!idx.length) continue; // e.g. an em dash
    words.push({ word: m[0], start: al.character_start_times_seconds[idx[0]], end: al.character_end_times_seconds[idx.at(-1)] });
  }
  return words;
}

async function renderEleven(lines, tmp) {
  const voiceId = opt('--voice', null);
  if (!voiceId) throw new Error('Choose a voice: run with --list-voices, then pass --voice <voice_id>');
  const voice = await eleven(`/v2/voices?${new URLSearchParams({ voice_ids: voiceId })}`).then(r => r.voices?.[0]).catch(() => null);
  const out = [];
  for (const { id, text } of lines) {
    const r = await eleven(`/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps?output_format=${ELEVEN.outputFormat}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        model_id: ELEVEN.modelId,
        voice_settings: ELEVEN.voiceSettings,
        seed: ELEVEN.seed,
        apply_text_normalization: ELEVEN.applyTextNormalization
      })
    });
    if (!r.alignment) throw new Error(`no alignment returned for ${id}`);
    const file = join(tmp, `${id}.eleven.wav`);
    writeFileSync(file, Buffer.from(r.audio_base64, 'base64'));
    const { x, sampleRate } = decode(file);
    out.push({ id, text, x, sampleRate, words: wordsFromAlignment(text, r.alignment) });
    process.stdout.write(`  ${id} ✓\n`);
  }
  return {
    lines: out,
    meta: {
      engine: 'ElevenLabs text-to-speech with-timestamps (character alignment from the API)',
      voice: { id: voiceId, name: voice?.name ?? null, category: voice?.category ?? null, labels: voice?.labels ?? null },
      model: ELEVEN.modelId, outputFormat: ELEVEN.outputFormat, voiceSettings: ELEVEN.voiceSettings,
      seed: ELEVEN.seed, applyTextNormalization: ELEVEN.applyTextNormalization
    }
  };
}

// ---------------- engine: macOS (offline fallback) ----------------
function renderMac(lines, tmp) {
  const rate = opt('--rate', null);
  writeFileSync(join(tmp, 'lines.json'), JSON.stringify(lines));
  process.stdout.write(execFileSync('swift', [SWIFT, join(tmp, 'lines.json'), tmp, opt('--voice', 'Samantha'), ...(rate ? [rate] : [])], { encoding: 'utf8' }));
  const raw = JSON.parse(readFileSync(join(tmp, 'render-raw.json'), 'utf8'));
  const out = raw.map(r => {
    const text = DIALOGUE[r.id];
    const { x, sampleRate } = decode(join(tmp, r.file));
    const end = lastVoiced(x, 0, x.length);
    const marks = r.words.map(w => ({ word: text.slice(w.location, w.location + w.length), start: Math.round(w.byteOffset / r.bytesPerFrame) }));
    // the synthesizer reports word starts only; end = last voiced sample before the next word starts
    const words = marks.map((m, i) => {
      const next = i + 1 < marks.length ? marks[i + 1].start : end + 1;
      const v = lastVoiced(x, m.start, next);
      const stop = Math.min(next, Math.max(m.start + Math.round(0.08 * sampleRate), v + 1 + Math.round(0.02 * sampleRate)));
      return { word: m.word, start: m.start / sampleRate, end: stop / sampleRate };
    });
    return { id: r.id, text, x, sampleRate, words };
  });
  return {
    lines: out,
    meta: {
      engine: 'macOS AVSpeechSynthesizer (offline), word marks reported by the synthesizer — DEVELOPMENT PLACEHOLDER',
      voice: { name: raw[0].voiceName, id: raw[0].voiceIdentifier, quality: raw[0].voiceQuality }, rate: raw[0].rate
    }
  };
}

// ---------------- main ----------------
if (argv.includes('--list-voices')) {
  if (ENGINE === 'macos') process.stdout.write(execFileSync('swift', [SWIFT, '--list'], { encoding: 'utf8' }));
  else await listVoices();
  process.exit(0);
}

const tmp = mkdtempSync(join(tmpdir(), 'render-audio-'));
try {
  const lines = Object.entries(DIALOGUE).map(([id, text]) => ({ id, text }));
  const { lines: rendered, meta } = ENGINE === 'macos' ? renderMac(lines, tmp) : await renderEleven(lines, tmp);

  mkdirSync(OUT, { recursive: true });
  const manifest = { generatedAt: new Date().toISOString(), ...meta, lines: {} };
  for (const r of rendered) {
    const sr = r.sampleRate;
    const ms = (sec) => Math.round(sec * 1000);
    const end = lastVoiced(r.x, 0, r.x.length);
    const samples = r.x.slice(0, Math.min(r.x.length, end + 1 + Math.round(TAIL_MS / 1000 * sr)));
    const kept = r.words.map(w => ({ ...w, lip: lipWord(w.word) })).filter(w => w.lip);
    const file = `${r.id}.wav`;
    const bytes = wav(samples, sr);
    writeFileSync(join(OUT, file), bytes);
    manifest.lines[r.id] = {
      file,
      text: r.text,
      textSha256: sha256(Buffer.from(r.text, 'utf8')),
      fileSha256: sha256(bytes),
      sampleRate: sr,
      durationMs: Math.round(samples.length / sr * 1000),
      words: kept.map(w => w.lip),
      wtimes: kept.map(w => ms(w.start)),
      wdurations: kept.map(w => Math.max(1, ms(w.end) - ms(w.start)))
    };
    console.log(`${r.id.padEnd(8)} ${String(manifest.lines[r.id].durationMs).padStart(6)} ms  ${kept.length} words`);
  }
  writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`wrote ${OUT}/manifest.json  (${manifest.engine}; voice ${manifest.voice.name ?? manifest.voice.id})`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

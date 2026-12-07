// Pre-render the listener's questions to audio + word timings. Run once, offline, on the researcher's
// machine; the page only ever loads the resulting files (no API key in the page, all groups hear the
// same files).
//
// OpenAI (default engine). Put the key in a file named .env in the project folder (git-ignored):
//     OPENAI_API_KEY=...
//   node --env-file=.env tools/render-audio.mjs                    # voice marin, gpt-4o-mini-tts
//   node --env-file=.env tools/render-audio.mjs --voice cedar      # another built-in voice
// Speech: POST /v1/audio/speech. That endpoint returns no timings, so each file is then transcribed with
// whisper-1 (word timestamps) and the words are aligned to the known text for lip-sync.
// NOTE: OpenAI's docs say these TTS models shut down on 2027-01-06 and whisper-1 on 2027-02-26:
// render before then. The rendered files keep working (the page never calls OpenAI).
//
// Re-render only some lines (others keep their audio and manifest entries untouched; the engine, voice,
// model and instructions must be the same as for the existing files):
//   node --env-file=.env tools/render-audio.mjs --only B          # or --only B,C
//
// ElevenLabs: --engine elevenlabs (ELEVENLABS_API_KEY; --list-voices, --voice <voice_id>)
// macOS system voice (offline fallback, development only): --engine macos [--voice Samantha]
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
const ENGINE = opt('--engine', 'openai');
const ONLY = opt('--only', null)?.split(',').map(s => s.trim()).filter(Boolean) ?? null;

// ---- OpenAI settings (fixed for the study; recorded in the manifest) ----
const OPENAI = {
  base: process.env.OPENAI_BASE_URL || 'https://api.openai.com',
  model: opt('--model', 'gpt-4o-mini-tts-2025-12-15'), // dated snapshot = exact model for the methods section
  voice: opt('--voice', 'marin'),                       // docs: "For best quality, we recommend marin or cedar"
  instructions: "Warm, calm and gentle, like a caring listener. Speak at a relaxed, unhurried pace with soft, steady intonation.",
  responseFormat: 'wav',
  alignModel: 'whisper-1'                               // the only model with word-level timestamps
};
const OPENAI_TTS1_VOICES = ['alloy', 'ash', 'coral', 'echo', 'fable', 'onyx', 'nova', 'sage', 'shimmer'];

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

// ---------------- engine: OpenAI ----------------
async function openai(path, init) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('OPENAI_API_KEY is not set. Put it in .env and run with: node --env-file=.env tools/render-audio.mjs');
  const res = await fetch(OPENAI.base + path, { ...init, headers: { Authorization: `Bearer ${key}`, ...(init.headers || {}) } });
  if (!res.ok) throw new Error(`OpenAI ${res.status} ${res.statusText}: ${(await res.text()).slice(0, 500)}`);
  return res;
}

const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// Align Whisper's words to the known text (edit-distance alignment on normalized words). Matched and
// substituted words take Whisper's times; words Whisper dropped are spread over the gap around them.
function alignWords(text, whisperWords) {
  const ours = [...text.matchAll(/\S+/g)].map(m => m[0]).filter(w => norm(w));
  const theirs = whisperWords.map(w => ({ ...w, n: norm(w.word) })).filter(w => w.n);
  const n = ours.length, m = theirs.length;
  const D = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => i + j));
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    D[i][j] = Math.min(D[i - 1][j] + 1, D[i][j - 1] + 1, D[i - 1][j - 1] + (norm(ours[i - 1]) === theirs[j - 1].n ? 0 : 1));
  }
  const map = new Array(n).fill(null);
  const stats = { words: n, matched: 0, substituted: 0, interpolated: 0, substitutions: [] };
  for (let i = n, j = m; i > 0 || j > 0;) {
    if (i > 0 && j > 0 && D[i][j] === D[i - 1][j - 1] + (norm(ours[i - 1]) === theirs[j - 1].n ? 0 : 1)) {
      map[i - 1] = theirs[j - 1];
      if (norm(ours[i - 1]) === theirs[j - 1].n) stats.matched++;
      else { stats.substituted++; stats.substitutions.push(`${ours[i - 1]} ~ ${theirs[j - 1].word}`); }
      i--; j--;
    } else if (i > 0 && D[i][j] === D[i - 1][j] + 1) { i--; } else { j--; }
  }
  const words = [];
  for (let i = 0; i < n; i++) {
    if (map[i]) { words.push({ word: ours[i], start: map[i].start, end: map[i].end }); continue; }
    // a run of words with no Whisper counterpart: spread evenly between the neighbours
    let k = i; while (k < n && !map[k]) k++;
    const t0 = i > 0 ? words[i - 1].end : 0;
    const t1 = k < n ? map[k].start : (words[i - 1]?.end ?? 0) + 0.3 * (k - i);
    const step = Math.max(0.05, (t1 - t0) / (k - i));
    for (let q = i; q < k; q++) { words.push({ word: ours[q], start: t0 + (q - i) * step, end: t0 + (q - i + 1) * step }); stats.interpolated++; }
    i = k - 1;
  }
  return { words, stats };
}

async function renderOpenAI(lines, tmp) {
  if (OPENAI.model === 'tts-1') throw new Error('tts-1 is the low-quality model; use gpt-4o-mini-tts (default) or tts-1-hd');
  const legacy = OPENAI.model.startsWith('tts-1');
  if (legacy && !OPENAI_TTS1_VOICES.includes(OPENAI.voice)) {
    throw new Error(`voice "${OPENAI.voice}" is not available for ${OPENAI.model}; use one of ${OPENAI_TTS1_VOICES.join(', ')}`);
  }
  const out = [];
  for (const { id, text } of lines) {
    const body = { model: OPENAI.model, voice: OPENAI.voice, input: text, response_format: OPENAI.responseFormat };
    if (!legacy) body.instructions = OPENAI.instructions; // docs: instructions do not work with tts-1 / tts-1-hd
    const speech = await openai('/v1/audio/speech', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const bytes = Buffer.from(await speech.arrayBuffer());
    const file = join(tmp, `${id}.openai.wav`);
    writeFileSync(file, bytes);

    // word timings: whisper-1, verbose_json + timestamp_granularities[]=word; the known text as prompt
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'audio/wav' }), `${id}.wav`);
    form.append('model', OPENAI.alignModel);
    form.append('response_format', 'verbose_json');
    form.append('timestamp_granularities[]', 'word');
    form.append('language', 'en');
    form.append('temperature', '0');
    form.append('prompt', text);
    const tr = await (await openai('/v1/audio/transcriptions', { method: 'POST', body: form })).json();
    if (!Array.isArray(tr.words)) throw new Error(`no word timestamps returned for ${id}`);
    const { words, stats } = alignWords(text, tr.words);

    const { x, sampleRate } = decode(file);
    out.push({ id, text, x, sampleRate, words, alignment: { ...stats, whisperText: tr.text } });
    const warn = stats.matched / stats.words < 0.85 ? '  ⚠ low match: listen to this file — the voice may have misread the text' : '';
    process.stdout.write(`  ${id} ✓  aligned ${stats.matched}/${stats.words} exact, ${stats.substituted} near, ${stats.interpolated} interpolated${warn}\n`);
    if (stats.substitutions.length) process.stdout.write(`      near matches: ${stats.substitutions.join('; ')}\n`);
  }
  return {
    lines: out,
    meta: {
      engine: 'OpenAI text-to-speech (/v1/audio/speech); word timings from whisper-1 word timestamps aligned to the script',
      voice: { name: OPENAI.voice, id: OPENAI.voice },
      model: OPENAI.model,
      instructions: legacy ? null : OPENAI.instructions,
      responseFormat: OPENAI.responseFormat,
      alignmentModel: OPENAI.alignModel,
      disclosure: 'OpenAI usage policies require telling listeners the voice is AI-generated (see consent text).'
    }
  };
}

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
  else if (ENGINE === 'openai') {
    console.log('OpenAI built-in voices (API reference): alloy, ash, ballad, coral, echo, fable, onyx, nova, sage, shimmer, verse, marin, cedar');
    console.log('Docs: "For best quality, we recommend using marin or cedar." tts-1-hd supports only: ' + OPENAI_TTS1_VOICES.join(', '));
  } else await listVoices();
  process.exit(0);
}

const tmp = mkdtempSync(join(tmpdir(), 'render-audio-'));
try {
  let lines = Object.entries(DIALOGUE).map(([id, text]) => ({ id, text }));
  let previous = null;
  if (ONLY) {
    const unknown = ONLY.filter(id => !(id in DIALOGUE));
    if (unknown.length) throw new Error(`--only: no DIALOGUE line ${unknown.join(', ')}`);
    previous = JSON.parse(readFileSync(join(OUT, 'manifest.json'), 'utf8'));
    lines = lines.filter(l => ONLY.includes(l.id));
  }
  const engines = { openai: renderOpenAI, elevenlabs: renderEleven, macos: renderMac };
  if (!engines[ENGINE]) throw new Error(`--engine must be one of ${Object.keys(engines).join(', ')}`);
  const { lines: rendered, meta } = await engines[ENGINE](lines, tmp);

  mkdirSync(OUT, { recursive: true });
  let manifest = { generatedAt: new Date().toISOString(), ...meta, lines: {} };
  if (previous) {
    const { generatedAt, lines: oldLines, ...oldMeta } = previous;
    if (JSON.stringify(oldMeta) !== JSON.stringify(meta)) {
      throw new Error('--only: engine/voice/settings differ from the existing audio/manifest.json — re-render all lines instead');
    }
    manifest = { generatedAt, ...meta, lines: { ...oldLines } };
  }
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
      wdurations: kept.map(w => Math.max(1, ms(w.end) - ms(w.start))),
      ...(r.alignment ? { alignment: r.alignment } : {}),
      ...(previous ? { renderedAt: new Date().toISOString() } : {})
    };
    console.log(`${r.id.padEnd(8)} ${String(manifest.lines[r.id].durationMs).padStart(6)} ms  ${kept.length} words`);
  }
  // keep the DIALOGUE order
  manifest.lines = Object.fromEntries(Object.keys(DIALOGUE).filter(id => manifest.lines[id]).map(id => [id, manifest.lines[id]]));
  writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`wrote ${OUT}/manifest.json  (${manifest.engine}; voice ${manifest.voice.name ?? manifest.voice.id})`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

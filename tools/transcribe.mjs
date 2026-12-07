// Post-hoc transcription (option A): download every answer recording from Supabase Storage, transcribe it
// with OpenAI, and write the text to sessions.<stage>_transcript. Runs only on the researcher's machine.
//
// Keys go in .env in the project folder (git-ignored; never in the page):
//   OPENAI_API_KEY=...
//   SUPABASE_SECRET_KEY=sb_secret_...   (Supabase → Settings → API Keys → Secret keys)
//
//   cd tools && npm install                                    # once
//   node --env-file=.env tools/transcribe.mjs --dry-run        # list what would be transcribed + cost, no changes
//   node --env-file=.env tools/transcribe.mjs --limit 1        # try one session first
//   node --env-file=.env tools/transcribe.mjs                  # everything not yet transcribed
//   node --env-file=.env tools/transcribe.mjs --file audio/A1.wav   # transcribe one local file (API check only)
//
// Options: --include-test (also is_test rows), --session <uuid>, --model <id> (default gpt-transcribe)
//
// Guarantees
//  * A transcript is written only where it is still empty (and the database refuses any overwrite: write-once
//    for every role), so running the script again only fills what is missing — it never changes a transcript.
//  * One model per session: a session already transcribed with another model is skipped, not mixed.
//  * No prompt and no question text is sent with the audio, so the transcript is not steered toward the script.
//  * Every result (text, model, timing, the raw API response) is also saved locally in transcripts/<session>.json
//    (git-ignored: the repository is public).
//
// Model (checked 2026-12-07, OpenAI speech-to-text guide): "Start with gpt-transcribe. This is the recommended
// model for transcribing recorded speech in its original language." Accepts webm, files up to 25 MB.
// whisper-1 / gpt-4o-*-transcribe shut down on 2027-02-26.

import { createClient } from '@supabase/supabase-js';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUPABASE_URL, RECORDINGS_BUCKET } from '../js/config.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'transcripts');
const STAGES = [['A1', 'a1'], ['A2', 'a2'], ['B', 'b'], ['C', 'c'], ['D', 'd']];
const PRICE_PER_MIN = 0.0045; // USD, gpt-transcribe (OpenAI docs, 2026-12-07)
const MAX_BYTES = 25 * 1024 * 1024;

const argv = process.argv.slice(2);
const opt = (name, dflt = null) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const flag = (name) => argv.includes(name);
const MODEL = opt('--model', 'gpt-transcribe');
const DRY = flag('--dry-run');
const LIMIT = opt('--limit') ? Number(opt('--limit')) : Infinity;
const ONLY_SESSION = opt('--session');
const INCLUDE_TEST = flag('--include-test');
const LOCAL_FILE = opt('--file');
const OPENAI_BASE = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function need(name) {
  if (!process.env[name]) { console.error(`Missing ${name} in .env (see the top of tools/transcribe.mjs).`); process.exit(1); }
  return process.env[name];
}

// ---- OpenAI ----
async function transcribe(bytes, filename, mime) {
  const key = need('OPENAI_API_KEY');
  if (bytes.length > MAX_BYTES) throw new Error(`${filename} is ${(bytes.length / 1048576).toFixed(1)} MB (limit 25 MB)`);
  for (let attempt = 1; ; attempt++) {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: mime }), filename);
    form.append('model', MODEL);
    if (MODEL === 'gpt-transcribe') form.append('languages[]', 'en'); // gpt-transcribe: `languages` replaces `language`
    else form.append('language', 'en');
    const t0 = Date.now();
    const res = await fetch(`${OPENAI_BASE}/audio/transcriptions`, {
      method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form
    });
    const body = await res.text();
    if (res.ok) {
      const json = JSON.parse(body);
      return { text: (json.text ?? '').trim(), raw: json, ms: Date.now() - t0 };
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 6) {
      const wait = Math.min(30000, 2000 * 2 ** (attempt - 1));
      console.warn(`    OpenAI ${res.status}, retrying in ${wait / 1000}s`);
      await sleep(wait);
      continue;
    }
    throw new Error(`OpenAI ${res.status}: ${body.slice(0, 400)}`);
  }
}

// ---- local file mode: check the API call only ----
if (LOCAL_FILE) {
  const bytes = readFileSync(LOCAL_FILE);
  const mime = LOCAL_FILE.endsWith('.wav') ? 'audio/wav' : LOCAL_FILE.endsWith('.webm') ? 'audio/webm' : 'application/octet-stream';
  const r = await transcribe(bytes, basename(LOCAL_FILE), mime);
  console.log(JSON.stringify({ model: MODEL, ms: r.ms, text: r.text, raw: r.raw }, null, 2));
  process.exit(0);
}

// ---- Supabase (secret key: service_role; Storage is private, the table is not readable with the publishable key) ----
const supabase = createClient(SUPABASE_URL, need('SUPABASE_SECRET_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false }
});

const cols = ['session_id', 'is_test', 'completed', 'superseded', 'assigned_group', 'transcription_model', 'transcribed_at',
  ...STAGES.flatMap(([, p]) => [`${p}_audio_path`, `${p}_transcript`, `${p}_recording_ms`])];
let q = supabase.from('sessions').select(cols.join(',')).order('started_at');
if (!INCLUDE_TEST) q = q.eq('is_test', false);
if (ONLY_SESSION) q = q.eq('session_id', ONLY_SESSION);
const { data: rows, error } = await q;
if (error) { console.error('Could not read sessions:', error.message); process.exit(1); }

const todo = [];
let skippedModel = 0;
for (const r of rows) {
  const stages = STAGES.filter(([, p]) => r[`${p}_audio_path`] && r[`${p}_transcript`] === null);
  if (!stages.length) continue;
  if (r.transcription_model && r.transcription_model !== MODEL) {
    console.warn(`skip ${r.session_id}: already partly transcribed with ${r.transcription_model}, not mixing with ${MODEL}`);
    skippedModel++;
    continue;
  }
  todo.push({ row: r, stages });
}
const sessions = todo.slice(0, LIMIT);
const files = sessions.reduce((n, s) => n + s.stages.length, 0);
const minutes = sessions.reduce((m, s) => m + s.stages.reduce((a, [, p]) => a + (s.row[`${p}_recording_ms`] || 0), 0), 0) / 60000;

console.log(`sessions in table${INCLUDE_TEST ? '' : ' (is_test = false)'}: ${rows.length}` +
  `  (completed ${rows.filter(r => r.completed).length}, unfinished ${rows.filter(r => !r.completed).length})`);
console.log(`to transcribe now: ${sessions.length} sessions, ${files} recordings, ${minutes.toFixed(1)} min of audio` +
  `, about $${(minutes * PRICE_PER_MIN).toFixed(2)} with ${MODEL}` + (skippedModel ? `; ${skippedModel} skipped (other model)` : ''));
if (DRY) {
  for (const s of sessions) console.log(`  ${s.row.session_id}  ${s.row.assigned_group.padEnd(11)} ${s.row.completed ? 'completed ' : 'unfinished'}  ${s.stages.map(([id]) => id).join(' ')}`);
  console.log('dry run: nothing downloaded, transcribed or written.');
  process.exit(0);
}

mkdirSync(OUT, { recursive: true });
let written = 0, failed = 0;
for (const { row, stages } of sessions) {
  console.log(`\n${row.session_id}  (${row.assigned_group}${row.completed ? '' : ', unfinished'})`);
  const localPath = join(OUT, `${row.session_id}.json`);
  const local = existsSync(localPath) ? JSON.parse(readFileSync(localPath, 'utf8')) : { session_id: row.session_id, stages: {} };
  let sessionWrote = false;
  for (const [id, p] of stages) {
    const path = row[`${p}_audio_path`];
    try {
      const dl = await supabase.storage.from(RECORDINGS_BUCKET).download(path);
      if (dl.error) throw new Error(`download ${path}: ${dl.error.message}`);
      const bytes = Buffer.from(await dl.data.arrayBuffer());
      const r = await transcribe(bytes, `${row.session_id}_${id}.webm`, 'audio/webm');
      // write only if still empty; the database also refuses any overwrite
      const upd = await supabase.from('sessions').update({ [`${p}_transcript`]: r.text })
        .eq('session_id', row.session_id).is(`${p}_transcript`, null).select('session_id');
      if (upd.error) throw new Error(`write ${p}_transcript: ${upd.error.message}`);
      const stored = upd.data.length === 1;
      local.stages[id] = { audio_path: path, bytes: bytes.length, model: MODEL, transcribed_at: new Date().toISOString(),
        api_ms: r.ms, written_to_database: stored, text: r.text, raw: r.raw };
      writeFileSync(localPath, JSON.stringify(local, null, 2) + '\n');
      if (stored) { written++; sessionWrote = true; }
      const words = r.text ? r.text.split(/\s+/).length : 0;
      console.log(`  ${id.padEnd(2)} ${stored ? '✓' : '· already had a transcript, left unchanged'}  ${words} words  ${r.text.slice(0, 90)}${r.text.length > 90 ? '…' : ''}`);
    } catch (e) {
      failed++;
      console.error(`  ${id.padEnd(2)} ✗ ${e.message}`);
    }
  }
  if (sessionWrote) {
    const meta = await supabase.from('sessions').update({ transcription_model: MODEL, transcribed_at: new Date().toISOString() })
      .eq('session_id', row.session_id);
    if (meta.error) console.error(`  could not record model/time: ${meta.error.message}`);
  }
}
console.log(`\ndone: ${written} transcripts written, ${failed} failed. Local copies: transcripts/`);
if (failed) console.log('Run the same command again to retry the failed ones (finished ones are skipped).');
process.exit(failed ? 1 : 0);

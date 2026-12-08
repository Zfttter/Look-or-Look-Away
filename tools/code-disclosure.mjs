// DV1 disclosure depth: three-level intimacy coding (Altman & Taylor 1973; Kang & Gratch 2014) of every answer
// transcript, done by an LLM coder that sees only the question and the answer (never the group or session).
// Runs only on the researcher's machine; keys in .env (OPENAI_API_KEY, SUPABASE_SECRET_KEY).
//
//   node --env-file=.env tools/code-disclosure.mjs --dry-run         # what would be coded, no API calls
//   node --env-file=.env tools/code-disclosure.mjs                   # code every not-yet-coded answer (saved locally)
//   node --env-file=.env tools/code-disclosure.mjs --stability       # agreement between the 3 independent runs
//   node --env-file=.env tools/code-disclosure.mjs --reliability 10  # export a random C sample for hand coding
//   node --env-file=.env tools/code-disclosure.mjs --write           # write the coding to the database (needs 05 SQL)
//   options: --session <uuid>, --seed <n> (reliability sample, default 20261207)
//
// Scoring (done here, not by the model): the model segments the answer into units and gives each unit a level
// 0 (no disclosure content), 1 peripheral, 2 intermediate, 3 core.
//   depth      = highest level among the units (main score)
//   depth_mean = mean level of the units coded 1–3 (auxiliary)
//   both null when the answer is empty or has no unit at level 1–3 (no disclosure; never scored 0).
//
// Reproducibility: fixed model snapshot, temperature 0, no reasoning, strict JSON schema, prompt read verbatim from
// tools/disclosure_coding_prompt.md and its SHA-256 stored with every result. Answers coded with a different
// prompt or model are never mixed with new ones. Local copies: data/disclosure/ (git-ignored).

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { DIALOGUE } from '../js/script.js';
import { supabaseAdmin, analysisSample, groupCounts, toCsv } from './sample.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'data', 'disclosure');
const REL_OUT = join(ROOT, 'data', 'reliability');
const PROMPT_FILE = 'tools/disclosure_coding_prompt.md';
const PROMPT = readFileSync(join(ROOT, PROMPT_FILE), 'utf8');
const PROMPT_SHA = createHash('sha256').update(PROMPT).digest('hex');
const MODEL = 'gpt-5.5-2026-04-23';
const RUNS = 3;
const SETTINGS = { model: MODEL, temperature: 0, reasoning_effort: 'none', runs: RUNS, aggregation: 'median depth of independent runs',
  prompt_file: PROMPT_FILE, prompt_sha256: PROMPT_SHA };
const STAGES = [['A1', 'a1'], ['A2', 'a2'], ['B', 'b'], ['C', 'c'], ['D', 'd']];
const CONCURRENCY = 4;

const argv = process.argv.slice(2);
const opt = (name, dflt = null) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const flag = (name) => argv.includes(name);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['units', 'declined'],
  properties: {
    units: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['text', 'reason', 'level'],
        properties: {
          text: { type: 'string', description: 'the unit, copied exactly from the transcript' },
          reason: { type: 'string', description: 'why this level, at most 15 words' },
          level: { type: 'integer', enum: [0, 1, 2, 3] }
        }
      }
    },
    declined: { type: 'boolean', description: 'true only if the speaker explicitly says they do not want to share' }
  }
};

export const userMessage = (question, transcript) =>
  `Question the listener asked (context only, do not code it):\n"""${question}"""\n\n` +
  `Participant's answer (automatic speech-to-text transcript):\n"""${transcript}"""`;

async function callModel(question, transcript) {
  if (!process.env.OPENAI_API_KEY) { console.error('Missing OPENAI_API_KEY in .env'); process.exit(1); }
  const body = {
    model: MODEL, temperature: 0, reasoning: { effort: 'none' }, store: false,
    instructions: PROMPT, input: userMessage(question, transcript),
    text: { format: { type: 'json_schema', name: 'disclosure_coding', strict: true, schema: SCHEMA } }
  };
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const j = await res.json();
      if (!res.ok) {
        const retry = res.status === 429 || res.status >= 500;
        if (retry && attempt < 5) { await sleep(2000 * attempt); continue; }
        throw new Error(`OpenAI ${res.status}: ${j.error?.message ?? JSON.stringify(j)}`);
      }
      const msg = j.output.find(o => o.type === 'message');
      const text = msg?.content?.find(c => c.type === 'output_text')?.text;
      if (!text) throw new Error(`no output text (status ${j.status})`);
      return { parsed: JSON.parse(text), response_id: j.id, usage: j.usage };
    } catch (e) {
      if (attempt < 5 && /fetch failed|ECONNRESET|ETIMEDOUT/.test(String(e))) { await sleep(2000 * attempt); continue; }
      throw e;
    }
  }
}

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9']+/g, ' ').trim();

// How much of the transcript the units reproduce verbatim (quality check on the segmentation).
function coverage(transcript, units) {
  const t = norm(transcript);
  let covered = 0;
  const missing = [];
  for (const u of units) {
    const n = norm(u.text);
    if (!n) continue;
    if (t.includes(n)) covered += n.length; else missing.push(u.text);
  }
  return { ratio: t.length ? Math.min(1, covered / t.length) : 1, units_not_verbatim: missing };
}

function score(units) {
  const levels = units.map(u => u.level).filter(l => l >= 1);
  if (!levels.length) return { depth: null, depth_mean: null };
  return { depth: Math.max(...levels), depth_mean: Math.round(levels.reduce((a, b) => a + b, 0) / levels.length * 10000) / 10000 };
}

// Each answer is coded RUNS times independently; depth = median of the runs' depths (no disclosure counts as 0,
// so a majority of "no disclosure" gives null), depth_mean = mean of the runs' depth_means. The units shown and
// stored are those of the first run whose depth equals the final depth.
async function codeOne(question, transcript) {
  const at = new Date().toISOString();
  if (!transcript.trim()) return { status: 'empty', units: [], declined: false, depth: null, depth_mean: null, runs: [], ...SETTINGS, coded_at: at };
  const runs = [];
  for (let k = 0; k < RUNS; k++) {
    const r = await callModel(question, transcript);
    runs.push({ ...score(r.parsed.units), declined: r.parsed.declined, units: r.parsed.units, response_id: r.response_id, usage: r.usage });
  }
  const depths = runs.map(r => r.depth ?? 0).sort((a, b) => a - b);
  const med = depths[Math.floor(depths.length / 2)];
  const depth = med === 0 ? null : med;
  const means = runs.map(r => r.depth_mean).filter(m => m !== null);
  const depth_mean = depth === null || !means.length ? null : Math.round(means.reduce((a, b) => a + b, 0) / means.length * 10000) / 10000;
  const rep = runs.find(r => (r.depth ?? 0) === med);
  return {
    status: 'coded', depth, depth_mean, run_depths: runs.map(r => r.depth), runs_agree: runs.filter(r => (r.depth ?? 0) === med).length,
    units: rep.units, declined: rep.declined, coverage: coverage(transcript, rep.units), runs, ...SETTINGS, coded_at: at
  };
}

async function pool(items, worker) {
  let i = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => { while (i < items.length) await worker(items[i++]); }));
}

const localPath = (id) => join(OUT, `${id}.json`);
const loadLocal = (id) => existsSync(localPath(id)) ? JSON.parse(readFileSync(localPath(id), 'utf8')) : { session_id: id, stages: {} };
const saveLocal = (rec) => { mkdirSync(OUT, { recursive: true }); writeFileSync(localPath(rec.session_id), JSON.stringify(rec, null, 2)); };

const supabase = supabaseAdmin();
const cols = STAGES.map(([, p]) => `${p}_transcript`);
let rows = await analysisSample(supabase, cols);
if (opt('--session')) rows = rows.filter(r => r.session_id === opt('--session'));
console.log(`analysis sample: ${rows.length} sessions`, groupCounts(rows));
console.log(`model ${MODEL}, temperature 0, prompt sha256 ${PROMPT_SHA.slice(0, 16)}…`);

// ---------------------------------------------------------------- code (default)
if (!flag('--write') && !flag('--reliability') && !flag('--stability')) {
  const todo = [];
  for (const r of rows) {
    const local = loadLocal(r.session_id);
    for (const [S, p] of STAGES) {
      const t = r[`${p}_transcript`];
      if (t === null) { console.warn(`  ${r.session_id.slice(0, 8)} ${S}: no transcript yet (run transcribe.mjs first), skipped`); continue; }
      const prev = local.stages[S];
      if (prev && prev.prompt_sha256 === PROMPT_SHA && prev.model === MODEL) continue;
      if (prev) { console.warn(`  ${r.session_id.slice(0, 8)} ${S}: coded with another prompt/model; not mixing (delete data/disclosure/${r.session_id}.json to recode)`); continue; }
      todo.push({ id: r.session_id, S, transcript: t });
    }
  }
  console.log(`to code: ${todo.length} answers`);
  if (flag('--dry-run') || !todo.length) process.exit(0);
  let done = 0, failed = 0;
  await pool(todo, async ({ id, S, transcript }) => {
    try {
      const res = await codeOne(DIALOGUE[S], transcript);
      const local = loadLocal(id); local.stages[S] = res; saveLocal(local);
      done++;
      const warn = res.coverage && (res.coverage.ratio < 0.9 || res.coverage.units_not_verbatim.length) ? `  ⚠ coverage ${res.coverage.ratio.toFixed(2)}` : '';
      console.log(`  ${id.slice(0, 8)} ${S.padEnd(2)} depth ${res.depth ?? '—'}  runs ${res.run_depths?.map(d => d ?? '—').join('/') || '—'}  mean ${res.depth_mean ?? '—'}${warn}`);
    } catch (e) { failed++; console.error(`  ${id.slice(0, 8)} ${S}: ${e.message}`); }
  });
  console.log(`done: ${done} coded, ${failed} failed. Local copies: data/disclosure/`);

  // overview table of every coded answer, for checking
  const out = [];
  for (const r of rows) {
    const local = loadLocal(r.session_id);
    for (const [S, p] of STAGES) {
      const c = local.stages[S]; if (!c) continue;
      out.push([r.session_id, S, c.depth, (c.run_depths ?? []).map(d => d ?? '-').join('/'), c.depth_mean, r[`${p}_transcript`], c.units.map(u => `[${u.level}] ${u.text}`).join('  |  ')]);
    }
  }
  writeFileSync(join(OUT, '_all_coding.csv'), toCsv(['session_id', 'stage', 'depth', 'run_depths', 'depth_mean', 'transcript', 'units [level]'], out));
  console.log('overview: data/disclosure/_all_coding.csv');
}

// ---------------------------------------------------------------- agreement between the independent runs
if (flag('--stability')) {
  for (const [S] of STAGES) {
    const c = rows.map(r => loadLocal(r.session_id).stages[S]).filter(x => x?.status === 'coded');
    if (!c.length) continue;
    const all = c.filter(x => x.runs_agree === RUNS).length;
    const pairs = c.flatMap(x => { const d = x.run_depths; const o = []; for (let i = 0; i < d.length; i++) for (let j = i + 1; j < d.length; j++) o.push(d[i] === d[j]); return o; });
    console.log(`  ${S.padEnd(2)} all ${RUNS} runs identical in ${all}/${c.length} answers; pairwise run agreement ${(pairs.filter(Boolean).length / pairs.length * 100).toFixed(1)}%`);
    if (S === 'C') for (const r of rows) { const x = loadLocal(r.session_id).stages.C; if (x?.status === 'coded' && x.runs_agree < RUNS) console.log(`     ${r.session_id.slice(0, 8)} runs ${x.run_depths.join('/')} → ${x.depth}`); }
  }
}

// ---------------------------------------------------------------- random C sample for hand coding
if (flag('--reliability')) {
  const n = Number(opt('--reliability', '10'));
  const seed = Number(opt('--seed', '20261207'));
  let s = seed >>> 0;
  const rand = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  // drawn from every non-empty Stage C answer in the analysis sample (not from coding status), so the draw is
  // fixed by the sample and the seed alone
  const pool_ = rows.filter(r => r.c_transcript?.trim()).sort((a, b) => a.session_id.localeCompare(b.session_id));
  for (let i = pool_.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [pool_[i], pool_[j]] = [pool_[j], pool_[i]]; }
  const pick = pool_.slice(0, n);
  const uncoded = pick.filter(r => loadLocal(r.session_id).stages.C?.status !== 'coded');
  if (uncoded.length) { console.error(`code these first: ${uncoded.map(r => r.session_id.slice(0, 8)).join(', ')}`); process.exit(1); }
  mkdirSync(REL_OUT, { recursive: true });
  writeFileSync(join(REL_OUT, 'C_hand_coding_BLIND.csv'), toCsv(
    ['item', 'transcript (Stage C answer)', 'your_depth (1/2/3; blank = no disclosure)', 'notes'],
    pick.map((r, i) => [i + 1, r.c_transcript, '', ''])));
  writeFileSync(join(REL_OUT, 'C_hand_coding_LLM_KEY.csv'), toCsv(
    ['item', 'session_id', 'transcript (Stage C answer)', 'llm_depth', 'llm_depth_mean', 'llm_units [level] text (reason)'],
    pick.map((r, i) => { const c = loadLocal(r.session_id).stages.C;
      return [i + 1, r.session_id, r.c_transcript, c.depth, c.depth_mean, c.units.map(u => `[${u.level}] ${u.text} (${u.reason})`).join('\n')]; })));
  console.log(`reliability sample: ${pick.length} of ${pool_.length} non-empty C answers (seed ${seed})`);
  console.log('  data/reliability/C_hand_coding_BLIND.csv   ← code these yourself first, without looking at the key');
  console.log('  data/reliability/C_hand_coding_LLM_KEY.csv ← the LLM scores, for computing agreement afterwards');
}

// ---------------------------------------------------------------- write to the database
if (flag('--write')) {
  let ok = 0, skipped = 0;
  for (const r of rows) {
    const local = loadLocal(r.session_id);
    const coded = STAGES.filter(([S]) => local.stages[S]);
    if (!coded.length) { skipped++; continue; }
    if (coded.some(([S]) => local.stages[S].prompt_sha256 !== PROMPT_SHA || local.stages[S].model !== MODEL)) {
      console.warn(`  ${r.session_id.slice(0, 8)}: coded with another prompt/model, not written`); skipped++; continue;
    }
    const upd = {};
    for (const [S, p] of coded) {
      const c = local.stages[S];
      upd[`${p}_disclosure_depth`] = c.depth;
      upd[`${p}_disclosure_depth_mean`] = c.depth_mean;
      upd[`${p}_disclosure_units`] = c.units.map(({ text, level, reason }) => ({ text, level, reason }));
    }
    upd.disclosure_coding = { ...SETTINGS, stages: coded.map(([S]) => S),
      run_depths: Object.fromEntries(coded.map(([S]) => [S, local.stages[S].run_depths ?? []])),
      coded_at: coded.map(([S]) => local.stages[S].coded_at).sort().at(-1), written_at: new Date().toISOString() };
    const { error, count } = await supabase.from('sessions').update(upd, { count: 'exact' }).eq('session_id', r.session_id);
    if (error || count !== 1) { console.error(`  ${r.session_id.slice(0, 8)}: ${error?.message ?? `${count} rows updated`}`); continue; }
    ok++;
  }
  console.log(`written: ${ok} sessions; skipped (nothing coded / mixed): ${skipped}`);
}

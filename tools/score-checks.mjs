// Manipulation-check composites for the analysis sample (see tools/sample.mjs), plus the cleaning report and an
// analysis dataset export. Reverse items on the 7-point scale are recoded as 8 − raw before averaging.
//
//   mc_perceived_gaze      = mean(mc_gaze1, 8 − mc_gaze2)    "kept looking at me" / "looked away during the hardest part" (R)
//   mc_perceived_attention = mc_gaze3                         "paying close attention to me" (single item)
//   topic_emotionality     = mean(topic1, topic2, topic3)     emotion / personal / still regret
//   Distinctiveness items (mc_down1/2, mc_closed1/2) stay separate: item 1 is the intended reading, item 2 the
//   confound (guilt / not listening), compared as raw means.
//
//   node --env-file=.env tools/score-checks.mjs            # report + data/analysis_dataset(.csv|_SHARED.csv), no database change
//   node --env-file=.env tools/score-checks.mjs --write    # also write the three composites (needs 05 SQL)

import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { supabaseAdmin, analysisSample, groupCounts, toCsv, GROUP_ORDER } from './sample.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WRITE = process.argv.includes('--write');
const r4 = (x) => x === null ? null : Math.round(x * 10000) / 10000;
const mean = (xs) => xs.some(x => x === null || x === undefined) ? null : xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => { const m = mean(xs); return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1)); };
const pearson = (x, y) => { const mx = mean(x), my = mean(y); let n = 0, dx = 0, dy = 0;
  for (let i = 0; i < x.length; i++) { n += (x[i] - mx) * (y[i] - my); dx += (x[i] - mx) ** 2; dy += (y[i] - my) ** 2; } return n / Math.sqrt(dx * dy); };
const alpha = (items) => { const k = items.length, tot = items[0].map((_, i) => items.reduce((a, it) => a + it[i], 0));
  const v = (xs) => sd(xs) ** 2; return k / (k - 1) * (1 - items.reduce((a, it) => a + v(it), 0) / v(tot)); };

const RAW = ['mc_gaze1', 'mc_gaze2', 'mc_gaze3', 'mc_down1', 'mc_down2', 'mc_closed1', 'mc_closed2', 'topic1', 'topic2', 'topic3'];
const OTHER = ['prolific_pid', 'fhs_mean', 'a1_word_count', 'a2_word_count', 'b_word_count', 'c_word_count', 'd_word_count',
  'repeat_available', 'age', 'gender', 'education', 'nationality'];

const supabase = supabaseAdmin();
const rows = await analysisSample(supabase, [...RAW, ...OTHER]);

for (const r of rows) {
  r.mc_perceived_gaze = r4(mean([r.mc_gaze1, r.mc_gaze2 === null ? null : 8 - r.mc_gaze2]));
  r.mc_perceived_attention = r.mc_gaze3;
  r.topic_emotionality = r4(mean([r.topic1, r.topic2, r.topic3]));
}

// ---- cleaning report
const { data: all } = await supabase.from('sessions').select('assigned_group,completed,excluded,superseded').eq('is_test', false);
console.log(`real-participant rows: ${all.length}; not completed (returned / timed out / in progress): ${all.filter(r => !r.completed).length};` +
  ` excluded by researcher: ${all.filter(r => r.completed && r.excluded).length}; superseded: ${all.filter(r => r.superseded).length}`);
console.log('ANALYSIS SAMPLE:', rows.length, groupCounts(rows));

// ---- composites by group
const fmt = (xs) => { const v = xs.filter(x => x !== null); return v.length ? `${mean(v).toFixed(2)} (${v.length > 1 ? sd(v).toFixed(2) : '—'})` : '—'; };
console.log('\nmean (SD) by group'.padEnd(34) + GROUP_ORDER.map(g => g.padEnd(14)).join(''));
for (const k of ['mc_perceived_gaze', 'mc_perceived_attention', 'topic_emotionality', 'mc_down1', 'mc_down2', 'mc_closed1', 'mc_closed2', 'fhs_mean']) {
  console.log(`  ${k}`.padEnd(34) + GROUP_ORDER.map(g => fmt(rows.filter(r => r.assigned_group === g).map(r => r[k])).padEnd(14)).join(''));
}

// ---- internal consistency
const g1 = rows.map(r => r.mc_gaze1), g2r = rows.map(r => 8 - r.mc_gaze2);
const rg = pearson(g1, g2r);
console.log(`\nperceived gaze, 2 items: r = ${rg.toFixed(2)}, Spearman–Brown = ${(2 * rg / (1 + rg)).toFixed(2)}`);
console.log(`perceived gaze + attention, 3 items: alpha = ${alpha([g1, g2r, rows.map(r => r.mc_gaze3)]).toFixed(2)} (reference only)`);
console.log(`topic emotionality, 3 items: alpha = ${alpha([rows.map(r => r.topic1), rows.map(r => r.topic2), rows.map(r => r.topic3)]).toFixed(2)}`);

// ---- dataset export (disclosure depth from the local coding, if present)
const disc = (id, S) => { const f = join(ROOT, 'data', 'disclosure', `${id}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).stages[S] ?? null : null; };
// participant_code (P01…) follows the sample order (start time) and links the two files; the shared file has no
// Prolific / session IDs and no transcripts. Depth columns are named *_max here (database: *_disclosure_depth).
// repeat_available: the first participants had no "Hear the question again" button (database null → false).
const header = ['participant_code', 'session_id', 'prolific_pid', 'group',
  'c_disclosure_depth_max', 'c_disclosure_depth_mean', 'c_word_count', 'fhs_mean',
  'mc_perceived_gaze', 'mc_perceived_attention', 'topic_emotionality', ...RAW,
  'b_disclosure_depth_max', 'b_disclosure_depth_mean', 'd_disclosure_depth_max', 'd_disclosure_depth_mean',
  'a1_word_count', 'a2_word_count', 'b_word_count', 'd_word_count', 'repeat_available', 'age', 'gender', 'education', 'nationality'];
const out = rows.map((r, i) => {
  const c = disc(r.session_id, 'C'), b = disc(r.session_id, 'B'), d = disc(r.session_id, 'D');
  return [`P${String(i + 1).padStart(2, '0')}`, r.session_id, r.prolific_pid, r.assigned_group, c?.depth, c?.depth_mean, r.c_word_count, r.fhs_mean,
    r.mc_perceived_gaze, r.mc_perceived_attention, r.topic_emotionality, ...RAW.map(k => r[k]),
    b?.depth, b?.depth_mean, d?.depth, d?.depth_mean,
    r.a1_word_count, r.a2_word_count, r.b_word_count, r.d_word_count, r.repeat_available === true, r.age, r.gender, r.education, r.nationality];
});
mkdirSync(join(ROOT, 'data'), { recursive: true });
writeFileSync(join(ROOT, 'data', 'analysis_dataset.csv'), toCsv(header, out));
const PRIVATE = ['session_id', 'prolific_pid'].map(k => header.indexOf(k));
writeFileSync(join(ROOT, 'data', 'analysis_dataset_SHARED.csv'),
  toCsv(header.filter((_, i) => !PRIVATE.includes(i)), out.map(o => o.filter((_, i) => !PRIVATE.includes(i)))));
console.log(`\nexported data/analysis_dataset.csv and data/analysis_dataset_SHARED.csv (no IDs) — ${out.length} rows;` +
  ` disclosure depth missing for ${out.filter(o => o[4] === undefined).length}`);

// ---- write composites
if (WRITE) {
  let ok = 0;
  for (const r of rows) {
    const { error, count } = await supabase.from('sessions').update({
      mc_perceived_gaze: r.mc_perceived_gaze, mc_perceived_attention: r.mc_perceived_attention, topic_emotionality: r.topic_emotionality
    }, { count: 'exact' }).eq('session_id', r.session_id);
    if (error || count !== 1) console.error(`  ${r.session_id.slice(0, 8)}: ${error?.message ?? `${count} rows`}`); else ok++;
  }
  console.log(`composites written for ${ok}/${rows.length} sessions`);
}

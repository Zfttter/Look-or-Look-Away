import { createListener } from './listener.js';
import { GROUPS, DIALOGUE, INSTRUCTIONS, UI_TEXT, FHS, MANIPULATION_CHECK, TOPIC_CHECK, DEMOGRAPHICS,
         distinctivenessItems, materialsHash } from './script.js';
import { assignGroup, resetAssignment } from './assignment.js';
import { loadPrompts } from './prompts.js';
import { requestMicrophone, transcriptionAvailable, levelMeter, startAnswer } from './recorder.js';

// ---- URL options (testing) ----
// ?group=direct|downcast|eyes-closed  force a group (does not consume a balanced-assignment slot)
// ?debug                              researcher overlay; recordings, transcripts and session data at the end
const params = new URLSearchParams(location.search);
const DEBUG = params.has('debug');
const GROUP_OVERRIDE = params.get('group');
if (GROUP_OVERRIDE !== null && !GROUPS.includes(GROUP_OVERRIDE)) {
  throw new Error(`?group must be one of ${GROUPS.join(', ')}`);
}

// Recording keeps running this long after Send is clicked, so a last word is not cut off (all steps)
const RECORDING_TAIL_MS = 400;
// Microphone check: Continue unlocks once the input level has reached this (0..1)
const MIC_CHECK_LEVEL = 0.05;

// ---- session data (in memory; database later) ----
const session = {
  sessionId: crypto.randomUUID(),
  startedAt: new Date().toISOString(),
  materialsHash: null,
  audio: null,          // question audio: engine, voice, file hashes
  consent: null,
  microphone: null,     // permission result, device settings, transcription availability
  assignment: null,
  group: null,
  timeline: [],         // { event, t: performance.now() ms, at: ISO time, ... }
  dialogue: [],         // one record per dialogue step
  gazeTransitions: [],
  recordings: {},       // stepId -> metadata of the submitted recording (audio itself: recordingBlobs)
  transcripts: {},      // stepId -> raw automatic transcript of the submitted recording (never edited)
  questionnaire: {},
  demographics: null,
  completedAt: null
};
const recordingBlobs = {}; // stepId -> Blob (raw answer audio)
window.session = session;
window.recordings = recordingBlobs;
window.resetAssignment = resetAssignment;

function mark(event, extra = {}) {
  const e = { event, t: Math.round(performance.now()), at: new Date().toISOString(), ...extra };
  session.timeline.push(e);
  updateDebug();
  return e;
}
document.addEventListener('visibilitychange', () => mark(document.visibilityState === 'visible' ? 'page_visible' : 'page_hidden'));

// ---- DOM helpers ----
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nextPaint = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
const clicked = (el) => new Promise(r => el.addEventListener('click', r, { once: true }));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const now = () => Math.round(performance.now());

// Resolves with the key of whichever button is clicked first; removes all the listeners
function choose(buttons) {
  return new Promise(resolve => {
    const hs = [];
    for (const [key, el] of Object.entries(buttons)) {
      const h = () => { hs.forEach(([e, f]) => e.removeEventListener('click', f)); resolve(key); };
      el.addEventListener('click', h);
      hs.push([el, h]);
    }
  });
}

function showScreen(id) { // 'stage' or one of the overlay screens
  document.querySelectorAll('.overlay').forEach(s => { s.hidden = (s.id !== id); });
}

let listener = null;
let prompts = null;
let mic = null;
let currentStep = '-';
let stageCRecord = null;
let activity = '-';

function updateDebug() {
  if (!DEBUG) return;
  const c = stageCRecord;
  const lines = [
    `group: ${session.group ?? '-'}  (${session.assignment?.method ?? '-'})`,
    `step: ${currentStep}   gaze: ${listener?.state ?? '-'}   ${activity}`,
    c?.gaze ? `C: speech end→shift ${c.gaze.startedAt - c.speech.endedAt} ms, ${c.gaze.durationMs} ms` : 'C: -'
  ];
  if (c?.gazeReturn) lines.push(`C: Send→return ${c.gazeReturn.startedAt - c.sentAt} ms; posture held ${c.postureHeldMs} ms`);
  $('debug').textContent = lines.join('\n');
}

// ---- avatar + question audio: start loading immediately, behind the consent screen ----
const assetsReady = createListener($('avatar'), {
  onProgress: (ev) => {
    if (ev.lengthComputable) $('consent-status').textContent = `${UI_TEXT.consent.loading} ${Math.round(ev.loaded / ev.total * 100)}%`;
  }
}).then(async (l) => {
  listener = l;
  if (DEBUG) window.listener = l;
  const loaded = await loadPrompts(l.head.audioCtx);
  prompts = loaded.prompts;
  session.audio = loaded.info;
});

// ---- consent ----
async function consentScreen() {
  currentStep = 'consent';
  const C = UI_TEXT.consent;
  $('consent-heading').textContent = C.heading;
  $('consent-body').innerHTML = C.body.map(p => `<p>${esc(p)}</p>`).join('');
  $('consent-agree-label').textContent = C.agree;
  $('consent-crisis-label').textContent = C.notInCrisis;
  $('btn-consent').textContent = C.button;
  $('consent-status').textContent = C.loading;
  showScreen('screen-consent');

  let loaded = false;
  const refresh = () => {
    $('btn-consent').disabled = !($('consent-agree').checked && $('consent-crisis').checked && loaded);
  };
  $('consent-agree').addEventListener('change', refresh);
  $('consent-crisis').addEventListener('change', refresh);
  assetsReady.then(() => {
    loaded = true;
    $('consent-status').textContent = '';
    refresh();
    updateDebug();
  }).catch(err => {
    console.error(err);
    $('consent-status').textContent = `Error: ${err.message || err}`;
  });
  // resume audio inside the click itself (browsers only allow audio after a user action)
  $('btn-consent').addEventListener('click', () => listener?.head.audioCtx.resume(), { once: true });
  await clicked($('btn-consent'));
  session.consent = { agreed: true, notInCrisisConfirmed: true, at: new Date().toISOString() };
  mark('consent_given');
}

// ---- microphone ----
async function microphoneScreen() {
  currentStep = 'microphone';
  const M = UI_TEXT.mic;
  $('mic-heading').textContent = M.heading;
  $('mic-text').textContent = M.intro;
  $('btn-mic-allow').textContent = M.allowButton;
  $('btn-mic-continue').textContent = M.continueButton;
  showScreen('screen-mic');
  const allow = $('btn-mic-allow');
  for (;;) {
    await clicked(allow);
    allow.disabled = true;
    $('mic-error').textContent = '';
    try {
      mic = await requestMicrophone();
      break;
    } catch (err) {
      mark('microphone_failed', { reason: err.reason, message: err.message });
      $('mic-error').textContent = M.errors[err.reason] || M.errors.other;
      allow.textContent = M.retryButton;
      allow.disabled = false;
    }
  }
  session.microphone = {
    granted: true,
    label: mic.label,
    settings: mic.settings,
    transcription: transcriptionAvailable() ? 'Web Speech API (en-US)' : 'unavailable in this browser'
  };
  mark('microphone_granted');

  allow.parentElement.hidden = true;
  $('mic-text').textContent = M.check;
  $('mic-check').hidden = false;
  const btn = $('btn-mic-continue');
  let peak = 0;
  const stopMeter = levelMeter(mic.stream, (lv) => {
    peak = Math.max(peak, lv);
    $('mic-level-bar').style.width = `${Math.round(lv * 100)}%`;
    if (peak >= MIC_CHECK_LEVEL) btn.disabled = false;
  });
  await clicked(btn);
  stopMeter();
  session.microphone.checkPeakLevel = Math.round(peak * 100) / 100;
  mark('microphone_checked');
}

function stopMicrophone() {
  mic?.stream.getTracks().forEach(t => t.stop());
  mark('microphone_released');
}

// ---- dialogue ----
async function gazeTo(state, rec, key = 'gaze') {
  const r = await listener.transitionTo(state);
  rec[key] = {
    from: r.from, to: r.to, superseded: r.superseded,
    startedAt: Math.round(r.startedAt), endedAt: Math.round(r.endedAt),
    durationMs: Math.round(r.endedAt - r.startedAt),
    heldAfter: listener.liveParameters().current // read back from the library: posture actually in effect
  };
  session.gazeTransitions.push({ step: rec.id, kind: key, ...rec[key] });
  if (rec.id === 'C') stageCRecord = rec;
  mark('gaze_transition_end', { step: rec.id, to: state });
}

// ---- subtitle under her head: short phrases, shown word-synchronously while she speaks ----
// Each sentence is one phrase if it has ≤ SUB_MAX words; longer sentences are split at the comma/dash closest
// to the middle (both sides ≥ 3 words), otherwise into equal parts — no orphaned one-word tails.
const SUB_MAX = 11;
const isWordTok = (t) => /[\p{L}\p{N}]/u.test(t); // same word definition as the rendered word timings
const wordsIn = (toks) => toks.filter(isWordTok).length;

function splitPhrase(toks) {
  const n = wordsIn(toks);
  if (n <= SUB_MAX) return [toks];
  let best = -1, bestDiff = Infinity, before = 0;
  toks.forEach((t, k) => {
    if (isWordTok(t)) before++;
    if (k < toks.length - 1 && /[,;:—]$/.test(t) && before >= 3 && n - before >= 3 && Math.abs(2 * before - n) < bestDiff) {
      best = k; bestDiff = Math.abs(2 * before - n);
    }
  });
  if (best >= 0) return [...splitPhrase(toks.slice(0, best + 1)), ...splitPhrase(toks.slice(best + 1))];
  const parts = Math.ceil(n / (SUB_MAX - 1));
  const per = Math.ceil(n / parts);
  const out = [[]];
  let w = 0;
  for (const t of toks) {
    if (isWordTok(t) && w > 0 && w % per === 0 && out.at(-1).some(isWordTok)) out.push([]);
    out.at(-1).push(t);
    if (isWordTok(t)) w++;
  }
  return out;
}

function subtitleChunks(text) {
  const sentences = [[]];
  for (const tok of text.match(/\S+/g)) {
    sentences.at(-1).push(tok);
    if (/[.?!]$/.test(tok)) sentences.push([]);
  }
  const chunks = [];
  let wi = 0;
  for (const toks of sentences.filter(s => s.length).flatMap(splitPhrase)) {
    const n = wordsIn(toks);
    if (n === 0) { if (chunks.length) chunks.at(-1).text += ' ' + toks.join(' '); continue; }
    chunks.push({ text: toks.join(' '), firstWord: wi });
    wi += n;
  }
  return { wordCount: wi, chunks };
}

function subtitleFor(text, prompt) {
  const { wordCount, chunks } = subtitleChunks(text);
  if (wordCount !== prompt.words.length) console.warn(`subtitle words ${wordCount} ≠ audio words ${prompt.words.length} for ${prompt.id}`);
  const byWord = new Map(chunks.map(c => [c.firstWord, c.text]));
  const el = $('subtitle');
  return {
    onWord: (i) => { if (byWord.has(i)) { el.textContent = byWord.get(i); el.classList.add('show'); } },
    hide: () => { el.classList.remove('show'); }
  };
}

// Recognizers of earlier answers still finalizing in the background (never run two at once)
const pendingTranscripts = [];

// "I'm listening…" with the breathing dot restarted from the beginning, or the brief "Starting over…" state
function setListening(on) {
  const box = $('listening');
  box.classList.toggle('restarting', !on);
  $('listening-text').textContent = on ? UI_TEXT.answer.listening : UI_TEXT.answer.startingOver;
  if (on) {
    const dot = box.querySelector('.breath');
    dot.style.animation = 'none';
    void dot.offsetWidth; // restart the CSS animation
    dot.style.animation = '';
  }
}

// Spoken answer with Send / Re-record. No timer, no limit, no live transcript on screen.
// A re-recorded attempt is discarded (audio + transcript); only its timing is kept.
async function recordAnswer(step, rec) {
  const send = $('btn-send');
  const rerecord = $('btn-rerecord');
  rec.discardedAttempts = [];

  for (let attempt = 1; ; attempt++) {
    await Promise.all(pendingTranscripts);
    const answer = startAnswer(mic.stream, { stepId: step.id });
    setListening(true);
    if (attempt === 1) rec.recordingStartedAt = Math.round(answer.startedAt);
    activity = `listening (attempt ${attempt})`;
    send.disabled = true;
    rerecord.disabled = true;
    $('answer').hidden = false;
    mark('recording_start', { step: step.id, attempt });

    // C: shift to the assigned posture as soon as she has finished asking (first attempt only)
    if (attempt === 1 && step.afterSpeech) await step.afterSpeech(rec);

    send.disabled = false;
    rerecord.disabled = false;
    const choice = await choose({ send, rerecord });
    send.disabled = true;
    rerecord.disabled = true;

    if (choice === 'rerecord') {
      // visible feedback: the old recording is gone, a new one is about to start
      setListening(false);
      const { audioDone, transcriptDone } = answer.stop({ discard: true });
      const [a] = await Promise.all([audioDone, transcriptDone, sleep(1100)]);
      rec.discardedAttempts.push({ attempt, startedAt: a.meta.startedAt, stoppedAt: a.meta.stoppedAt, durationMs: a.meta.durationMs });
      mark('rerecord', { step: step.id, attempt });
      continue;
    }

    // Send
    rec.sentAt = mark('answer_sent', { step: step.id, attempt }).t;
    rec.attempts = attempt;
    const after = step.afterSend ? step.afterSend(rec) : null; // C: back to direct gaze immediately
    await sleep(RECORDING_TAIL_MS);
    $('answer').hidden = true;
    activity = '-';
    const { audioDone, transcriptDone } = answer.stop();
    const a = await audioDone;
    recordingBlobs[step.id] = a.blob;
    session.recordings[step.id] = { ...a.meta, attempt };
    rec.recording = { attempt, durationMs: a.meta.durationMs, sizeBytes: a.meta.sizeBytes };
    mark('recording_stop', { step: step.id, attempt, durationMs: a.meta.durationMs });
    pendingTranscripts.push(transcriptDone.then(t => {
      session.transcripts[step.id] = { attempt, ...t };
      mark('transcript_final', { step: step.id, words: t.text ? t.text.split(/\s+/).length : 0 });
    }));
    if (after) await after;
    return;
  }
}

// Step sequence:
//   text shown -> she says the question -> [record steps] spoken answer (Send / Re-record) ->
//   [other steps] Continue button -> next step.
async function dialogueStep(step) {
  currentStep = step.id;
  const rec = { id: step.id };
  const next = $('btn-next');
  next.hidden = true;
  $('answer').hidden = true;
  $('instructions').hidden = true;

  if (step.instructions) {
    $('instr-heading').textContent = step.instructions.heading;
    $('instr-body').textContent = step.instructions.body;
    $('instr-encouragement').textContent = step.instructions.encouragement;
    $('instructions').hidden = false;
    await nextPaint();
    rec.textDisplayedAt = mark('text_displayed', { step: step.id }).t;
  }

  if (step.prompt) {
    // the question appears only as a subtitle under her head, phrase by phrase as she says it,
    // and fades out when she finishes; nothing is shown while the participant answers
    activity = 'speaking';
    mark('speech_start', { step: step.id });
    const sub = subtitleFor(step.text, prompts[step.prompt]);
    const s = await listener.speak(prompts[step.prompt], { onWord: sub.onWord });
    sub.hide();
    rec.speech = {
      file: prompts[step.prompt].file,
      startedAt: Math.round(s.startedAt), endedAt: Math.round(s.endedAt),
      durationMs: Math.round(s.endedAt - s.startedAt), audioDurationMs: prompts[step.prompt].durationMs
    };
    activity = '-';
    mark('speech_end', { step: step.id });
  }

  if (step.record) {
    await recordAnswer(step, rec);
  } else {
    next.textContent = step.button || UI_TEXT.continueButton;
    next.disabled = false;
    next.hidden = false;
    await clicked(next);
    next.hidden = true;
  }
  rec.advancedAt = mark('advanced', { step: step.id }).t;
  session.dialogue.push(rec);
}

const DIALOGUE_STEPS = [
  { id: 'A1', text: DIALOGUE.A1, prompt: 'A1', record: true },
  { id: 'A2', text: DIALOGUE.A2, prompt: 'A2', record: true },
  { id: 'B',  text: DIALOGUE.B,  prompt: 'B',  record: true },
  // Core manipulation: as soon as she has finished asking C (before the participant answers), shift to the
  // assigned posture (direct = no change, same 1500 ms). When the participant clicks Send, go straight back
  // to direct gaze (1500 ms, all groups): time in the posture depends only on how long the answer takes.
  { id: 'C',  text: DIALOGUE.C,  prompt: 'C',  record: true,
    afterSpeech: (rec) => gazeTo(session.group, rec, 'gaze'),
    afterSend: async (rec) => {
      await gazeTo('direct', rec, 'gazeReturn');
      rec.postureHeldMs = rec.gazeReturn.startedAt - rec.gaze.endedAt; // fully in the posture
      rec.postureExposureMs = rec.gazeReturn.startedAt - rec.gaze.startedAt; // shift start -> return start
      updateDebug();
    } },
  { id: 'D',  text: DIALOGUE.D,  prompt: 'D',  record: true },
  { id: 'closing', text: DIALOGUE.closing, prompt: 'closing' }
];

// ---- questionnaire ----
function scaleHeader(scale) {
  const cells = [];
  for (let v = 1; v <= scale.points; v++) {
    const label = scale.labels ? scale.labels[v - 1] : (scale.anchors?.[v] ?? '');
    cells.push(`<th><span class="num">${v}</span>${label ? `<span class="anchor">${esc(label)}</span>` : ''}</th>`);
  }
  return `<thead><tr><th></th>${cells.join('')}</tr></thead>`;
}

// Progress bar on the post-conversation pages only: FHS, manipulation check, topic check, demographics
const QUESTIONNAIRE_PAGES = 4;
function setProgress(screenId, n) {
  const box = $(screenId).querySelector('.progress');
  box.querySelector('.progress-fill').style.width = `${Math.round(n / QUESTIONNAIRE_PAGES * 100)}%`;
  box.querySelector('.progress-label').textContent = UI_TEXT.progress.replace('{n}', n).replace('{total}', QUESTIONNAIRE_PAGES);
}

// rows: [{ id, label }]. Resolves with { shownAt, submittedAt, raw: { id: value } }.
async function likertPage({ prompt, rows, scale, page }) {
  setProgress('screen-questionnaire', page);
  const form = $('q-form');
  const btn = $('btn-q-next');
  $('q-prompt').textContent = prompt || '';
  $('q-prompt').hidden = !prompt;
  btn.textContent = UI_TEXT.nextButton;
  form.innerHTML = `<table class="likert">${scaleHeader(scale)}<tbody>${rows.map(r => `
    <tr><td class="item">${esc(r.label)}</td>${Array.from({ length: scale.points }, (_, i) =>
      `<td><input type="radio" name="${r.id}" value="${i + 1}" aria-label="${i + 1}"></td>`).join('')}</tr>`).join('')}
  </tbody></table>`;
  btn.disabled = true;
  form.onchange = () => {
    btn.disabled = !rows.every(r => form.querySelector(`input[name="${r.id}"]:checked`));
  };
  showScreen('screen-questionnaire');
  $('screen-questionnaire').scrollTo(0, 0);
  updateDebug();
  const shownAt = now();
  await clicked(btn);
  const raw = Object.fromEntries(rows.map(r => [r.id, Number(form.querySelector(`input[name="${r.id}"]:checked`).value)]));
  return { shownAt, submittedAt: now(), raw };
}

function scored(items, raw, points) {
  return items.map(it => ({
    id: it.id, reverse: it.reverse, raw: raw[it.id],
    recoded: it.reverse ? points + 1 - raw[it.id] : raw[it.id]
  }));
}

const FHS_STEM_PREFIX = FHS.stem.replace(/\s*\.\.\.$/, ''); // "In this conversation," + item "...I felt ..."

async function runQuestionnaire() {
  // 1) FHS (must come first)
  currentStep = 'FHS';
  const fhsPage = await likertPage({
    page: 1,
    prompt: FHS.prompt,
    rows: FHS.items.map(it => ({ id: it.id, label: `${FHS_STEM_PREFIX} ${it.text}` })),
    scale: FHS.scale
  });
  const fhsItems = scored(FHS.items, fhsPage.raw, FHS.scale.points);
  session.questionnaire.fhs = {
    shownAt: fhsPage.shownAt, submittedAt: fhsPage.submittedAt,
    items: fhsItems,
    mean: fhsItems.reduce((s, it) => s + it.recoded, 0) / fhsItems.length
  };
  mark('fhs_submitted');

  // 2) Manipulation checks: perceived gaze (all) + distinctiveness (assigned group only)
  currentStep = 'manipulation check';
  const mcItems = [...MANIPULATION_CHECK.perceivedGaze, ...distinctivenessItems(session.group)];
  const mcPage = await likertPage({
    page: 2,
    rows: mcItems.map(it => ({ id: it.id, label: it.text })),
    scale: MANIPULATION_CHECK.scale
  });
  session.questionnaire.manipulationCheck = {
    shownAt: mcPage.shownAt, submittedAt: mcPage.submittedAt,
    itemsShown: mcItems.map(it => it.id),
    items: scored(mcItems, mcPage.raw, MANIPULATION_CHECK.scale.points)
  };
  mark('manipulation_check_submitted');

  // 3) Topic emotionality check
  currentStep = 'topic check';
  const topicPage = await likertPage({
    page: 3,
    rows: TOPIC_CHECK.items.map(it => ({ id: it.id, label: it.text })),
    scale: TOPIC_CHECK.scale
  });
  session.questionnaire.topicCheck = {
    shownAt: topicPage.shownAt, submittedAt: topicPage.submittedAt,
    items: scored(TOPIC_CHECK.items, topicPage.raw, TOPIC_CHECK.scale.points)
  };
  mark('topic_check_submitted');
}

// ---- demographics ----
async function demographicsPage() {
  currentStep = 'demographics';
  const D = DEMOGRAPHICS;
  const form = $('demo-form');
  const btn = $('btn-demo-next');
  $('demo-heading').textContent = D.heading;
  $('demo-prompt').textContent = D.prompt;
  btn.textContent = UI_TEXT.continueButton;
  setProgress('screen-demographics', 4);
  const opts = (list) => list.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join('');
  form.innerHTML = D.items.map(it => {
    if (it.type === 'select') {
      return `<div class="field"><label class="q" for="demo-${it.id}">${esc(it.label)}</label>
        <select id="demo-${it.id}" name="${it.id}">
          <option value="" disabled selected>${esc(it.prompt)}</option>
          <optgroup label="${esc(it.commonLabel)}">${opts(it.common)}</optgroup>
          <optgroup label="${esc(it.allLabel)}">${opts(it.options)}</optgroup>
          ${opts(it.extra)}
        </select></div>`;
    }
    if (it.type === 'choice') {
      return `<div class="field"><span class="q">${esc(it.label)}</span><div class="options">${it.options.map(o => `
        <label><input type="radio" name="${it.id}" value="${esc(o)}"> ${esc(o)}</label>`).join('')}
        ${it.selfDescribe ? `<input type="text" name="${it.id}_self" aria-label="${esc(it.selfDescribe)}" placeholder="${esc(it.selfDescribePlaceholder)}" autocomplete="off" hidden>` : ''}
        </div></div>`;
    }
    return `<div class="field"><label class="q" for="demo-${it.id}">${esc(it.label)}</label>
      <input id="demo-${it.id}" type="${it.type}" name="${it.id}" ${it.type === 'number' ? `min="${it.min}" max="${it.max}" step="1" inputmode="numeric"` : 'autocomplete="off"'}></div>`;
  }).join('');

  const value = (it) => {
    if (it.type === 'select') return form.querySelector(`select[name="${it.id}"]`).value || null;
    if (it.type === 'choice') {
      const v = form.querySelector(`input[name="${it.id}"]:checked`)?.value ?? null;
      if (v && it.selfDescribe && v === it.selfDescribe) {
        const s = form.querySelector(`input[name="${it.id}_self"]`).value.trim();
        return s ? `${v}: ${s}` : null;
      }
      return v;
    }
    const v = form.querySelector(`input[name="${it.id}"]`).value.trim();
    if (it.type === 'number') {
      const n = Number(v);
      return v !== '' && Number.isInteger(n) && n >= it.min && n <= it.max ? n : null;
    }
    return v || null;
  };
  const refresh = () => {
    for (const it of D.items.filter(i => i.selfDescribe)) {
      const chosen = form.querySelector(`input[name="${it.id}"]:checked`)?.value;
      form.querySelector(`input[name="${it.id}_self"]`).hidden = chosen !== it.selfDescribe;
    }
    btn.disabled = !D.items.every(it => value(it) !== null);
  };
  form.oninput = refresh;
  form.onchange = refresh;
  btn.disabled = true;
  showScreen('screen-demographics');
  $('screen-demographics').scrollTo(0, 0);
  updateDebug();
  const shownAt = now();
  await clicked(btn);
  session.demographics = {
    shownAt, submittedAt: now(),
    ...Object.fromEntries(D.items.map(it => [it.id, value(it)]))
  };
  mark('demographics_submitted');
}

// ---- end page (testing view: recordings + transcripts + session JSON) ----
const EXT = { 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg' };

function renderTestingOutput() {
  const list = $('recordings-list');
  list.innerHTML = '';
  for (const [id, blob] of Object.entries(recordingBlobs)) {
    const url = URL.createObjectURL(blob);
    const ext = EXT[blob.type.split(';')[0]] || 'audio';
    const t = session.transcripts[id];
    const r = session.recordings[id];
    const div = document.createElement('div');
    div.className = 'recording';
    div.innerHTML = `<h3>${esc(id)} <small>${(r.durationMs / 1000).toFixed(1)} s · ${Math.round(blob.size / 1024)} KB · attempt ${r.attempt}</small></h3>
      <audio controls src="${url}"></audio>
      <a download="${esc(session.sessionId)}_${esc(id)}.${ext}" href="${url}">Download audio</a>
      <p>${t?.text ? esc(t.text) : '<em>(no transcript)</em>'}</p>
      ${t?.errors?.length ? `<p class="error">recognition errors: ${esc(t.errors.map(e => e.error).join(', '))}</p>` : ''}`;
    list.appendChild(div);
  }
  const json = JSON.stringify(session, null, 2);
  $('session-json').textContent = json;
  const a = $('session-download');
  a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  a.download = `${session.sessionId}_session.json`;
  $('session-dump').hidden = false;
}

// ---- flow ----
async function run() {
  if (DEBUG) $('debug').hidden = false;
  document.querySelectorAll('.eyebrow').forEach(e => { e.textContent = UI_TEXT.studyTitle; });
  session.materialsHash = await materialsHash();

  // 1) Consent (avatar + question audio keep loading behind this screen)
  await consentScreen();

  // 2) Microphone permission + check, before anything else happens
  await microphoneScreen();

  // 0) Group assignment, once the participant can actually take part
  session.assignment = GROUP_OVERRIDE
    ? { group: GROUP_OVERRIDE, method: 'override (?group=, testing)' }
    : assignGroup();
  session.group = session.assignment.group;
  mark('group_assigned', { group: session.group });

  // 3) Familiarization (shared instructions + the one standard encouragement) + dialogue
  showScreen('stage');
  $('listening-text').textContent = UI_TEXT.answer.listening;
  $('answer-hint').textContent = UI_TEXT.answer.hint;
  $('btn-send').textContent = UI_TEXT.answer.send;
  $('btn-rerecord').textContent = UI_TEXT.answer.rerecord;
  await dialogueStep({
    id: 'familiarization',
    instructions: { ...UI_TEXT.familiarization, encouragement: INSTRUCTIONS.encouragement },
    button: UI_TEXT.familiarization.button
  });
  for (const step of DIALOGUE_STEPS) {
    await dialogueStep(step);
    if (step.id === 'D') stopMicrophone(); // last answer recorded
  }

  // 4) Questionnaires, then demographics (avatar hidden behind these screens and paused)
  listener.head.stop();
  await runQuestionnaire();
  await demographicsPage();

  // 5) End / debrief
  currentStep = 'end';
  await Promise.all(pendingTranscripts);
  session.completedAt = new Date().toISOString();
  mark('completed');
  $('end-heading').textContent = UI_TEXT.end.heading;
  $('end-text').textContent = UI_TEXT.end.body;
  $('support-heading').textContent = UI_TEXT.end.supportHeading;
  $('support-text').textContent = UI_TEXT.end.support;
  if (DEBUG) renderTestingOutput();
  showScreen('screen-end');
}

run().catch(err => {
  console.error(err);
  alert(err.message || String(err));
});

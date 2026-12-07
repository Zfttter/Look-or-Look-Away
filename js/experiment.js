import { createListener } from './listener.js';
import { GROUPS, DIALOGUE, FHS, MANIPULATION_CHECK, TOPIC_CHECK, distinctivenessItems, materialsHash } from './script.js';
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

// Recording keeps running this long after Next is clicked, so a last word is not cut off (all steps)
const RECORDING_TAIL_MS = 400;
// Microphone check: Continue unlocks once the input level has reached this (0..1)
const MIC_CHECK_LEVEL = 0.05;

// Placeholder / draft screens (identical for all groups)
const PLACEHOLDER = {
  consent: "[Placeholder: informed consent information.]",
  consentAgree: "I have read the information above and agree to take part.",
  mic: "This study records your spoken answers. When you click the button below, your browser will ask for permission to use your microphone. Please choose \"Allow\".",
  micCheck: "Microphone connected. Please say a few words to check that it is working — the bar below should move. Then click Continue.",
  micErrors: {
    denied: "Microphone access was blocked. This study cannot continue without a microphone. To allow it, click the icon at the left of the address bar, set Microphone to \"Allow\", and then reload this page.",
    'no-device': "No microphone was found. Please connect a microphone and click Try again.",
    busy: "Your microphone is being used by another application. Please close that application and click Try again.",
    insecure: "This page must be opened over a secure (https) connection to use the microphone.",
    unsupported: "This browser cannot record audio. Please use the latest version of Google Chrome.",
    other: "The microphone could not be started. Please click Try again."
  },
  familiarization: "[Placeholder: interface familiarization. The listener will ask you questions out loud. When she has finished asking and the red \"Recording\" sign appears, please answer aloud. Click Next when you have finished your answer.]",
  end: "[Placeholder: end of study / debriefing.]"
};

// ---- session data (in memory; database later) ----
const session = {
  sessionId: crypto.randomUUID(),
  startedAt: new Date().toISOString(),
  materialsHash: null,
  audio: null,          // question audio: engine, voice, file hashes
  microphone: null,     // permission result, device settings, transcription availability
  assignment: null,
  group: null,
  timeline: [],         // { event, t: performance.now() ms, at: ISO time, ... }
  dialogue: [],         // one record per dialogue step
  gazeTransitions: [],
  recordings: {},       // stepId -> audio metadata (the audio itself: recordingBlobs)
  transcripts: {},      // stepId -> Web Speech transcript (draft)
  questionnaire: {},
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
const esc = (s) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nextPaint = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
const clicked = (el) => new Promise(r => el.addEventListener('click', r, { once: true }));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function showScreen(id) { // 'stage' or one of the overlay screens
  document.querySelectorAll('.overlay').forEach(s => { s.hidden = (s.id !== id); });
}

let listener = null;
let prompts = null;
let mic = null;
let currentStep = '-';
let stageCRecord = null;
let activity = '-';        // speaking / recording / ...
let liveTranscript = '';

function updateDebug() {
  if (!DEBUG) return;
  const c = stageCRecord;
  $('debug').textContent = [
    `group: ${session.group ?? '-'}  (${session.assignment?.method ?? '-'})`,
    `step: ${currentStep}   gaze: ${listener?.state ?? '-'}   ${activity}`,
    c?.gaze ? `C: speech end→transition start ${c.gaze.startedAt - c.speech.endedAt} ms, duration ${c.gaze.durationMs} ms` : 'C: -',
    `transcript: ${liveTranscript.slice(-70) || '-'}`
  ].join('\n');
}

// ---- avatar + question audio: start loading immediately, behind the consent screen ----
const assetsReady = createListener($('avatar'), {
  onProgress: (ev) => {
    if (ev.lengthComputable) $('consent-status').textContent = `Loading ${Math.round(ev.loaded / ev.total * 100)}%`;
  }
}).then(async (l) => {
  listener = l;
  if (DEBUG) window.listener = l;
  const loaded = await loadPrompts(l.head.audioCtx);
  prompts = loaded.prompts;
  session.audio = loaded.info;
});

// ---- microphone ----
async function microphoneScreen() {
  currentStep = 'microphone';
  $('mic-text').textContent = PLACEHOLDER.mic;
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
      $('mic-error').textContent = PLACEHOLDER.micErrors[err.reason] || PLACEHOLDER.micErrors.other;
      allow.textContent = 'Try again';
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

  allow.hidden = true;
  $('mic-text').textContent = PLACEHOLDER.micCheck;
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
async function gazeTo(state, rec) {
  const r = await listener.transitionTo(state);
  rec.gaze = {
    from: r.from, to: r.to, superseded: r.superseded,
    startedAt: Math.round(r.startedAt), endedAt: Math.round(r.endedAt),
    durationMs: Math.round(r.endedAt - r.startedAt),
    heldAfter: listener.liveParameters().current // read back from the library: posture actually in effect
  };
  session.gazeTransitions.push({ step: rec.id, ...rec.gaze });
  if (rec.id === 'C') stageCRecord = rec;
  mark('gaze_transition_end', { step: rec.id, to: state });
}

function setRecordingIndicator(on) {
  $('rec-indicator').hidden = !on;
}

const pendingTranscripts = [];

// Step sequence:
//   before (optional, awaited) -> text shown -> she says the question (prompt) ->
//   recording starts (record steps) + afterSpeech (optional) -> Next enabled once afterSpeech is done ->
//   click -> recording continues RECORDING_TAIL_MS, then stops -> next step.
async function dialogueStep(step) {
  currentStep = step.id;
  const rec = { id: step.id };
  const btn = $('btn-next');
  btn.disabled = true;
  setRecordingIndicator(false);

  if (step.before) await step.before(rec);

  $('line').textContent = step.text;
  await nextPaint();
  rec.textDisplayedAt = mark('text_displayed', { step: step.id }).t;

  if (step.prompt) {
    activity = 'speaking';
    const s = await listener.speak(prompts[step.prompt]);
    rec.speech = {
      file: prompts[step.prompt].file,
      startedAt: Math.round(s.startedAt), endedAt: Math.round(s.endedAt),
      durationMs: Math.round(s.endedAt - s.startedAt), audioDurationMs: prompts[step.prompt].durationMs
    };
    activity = '-';
    mark('speech_end', { step: step.id });
  }

  let answer = null;
  if (step.record) {
    await Promise.all(pendingTranscripts); // never two recognizers at once (normally long finished)
    liveTranscript = '';
    answer = startAnswer(mic.stream, {
      stepId: step.id,
      onTranscript: (t) => { liveTranscript = [...t.segments.map(s => s.text), t.interim].join(' '); updateDebug(); }
    });
    rec.recordingStartedAt = Math.round(answer.startedAt);
    activity = '● recording';
    setRecordingIndicator(true);
    mark('recording_start', { step: step.id });
  }

  if (step.afterSpeech) await step.afterSpeech(rec);

  btn.disabled = false;
  await clicked(btn);
  btn.disabled = true;
  rec.advancedAt = mark('advanced', { step: step.id }).t;

  if (answer) {
    await sleep(RECORDING_TAIL_MS);
    setRecordingIndicator(false);
    activity = '-';
    const { audioDone, transcriptDone } = answer.stop();
    const a = await audioDone;
    recordingBlobs[step.id] = a.blob;
    session.recordings[step.id] = a.meta;
    rec.recording = { durationMs: a.meta.durationMs, sizeBytes: a.meta.sizeBytes };
    mark('recording_stop', { step: step.id, durationMs: a.meta.durationMs });
    pendingTranscripts.push(transcriptDone.then(t => {
      session.transcripts[step.id] = t;
      mark('transcript_final', { step: step.id, words: t.text ? t.text.split(/\s+/).length : 0 });
    }));
  }
  session.dialogue.push(rec);
}

const DIALOGUE_STEPS = [
  { id: 'A1', text: DIALOGUE.A1, prompt: 'A1', record: true },
  { id: 'A2', text: DIALOGUE.A2, prompt: 'A2', record: true },
  { id: 'B',  text: DIALOGUE.B,  prompt: 'B',  record: true },
  // Core manipulation: as soon as she has finished asking C (before the participant answers), shift to
  // the assigned posture (direct = no change, same 1500 ms) and hold it until the end of Stage C.
  { id: 'C',  text: DIALOGUE.C,  prompt: 'C',  record: true, afterSpeech: (rec) => gazeTo(session.group, rec) },
  // Back to direct gaze first (1500 ms, all groups), then she asks D
  { id: 'D',  text: DIALOGUE.D,  prompt: 'D',  record: true, before: (rec) => { $('line').textContent = ''; return gazeTo('direct', rec); } },
  { id: 'closing', text: DIALOGUE.closing, prompt: 'closing' }
];

// ---- questionnaire ----
function scaleHeader(scale) {
  const cells = [];
  for (let v = 1; v <= scale.points; v++) {
    const label = scale.labels ? scale.labels[v - 1] : (scale.anchors?.[v] ?? '');
    cells.push(`<th><span class="num">${v}</span>${label ? `<span class="anchor">${esc(label)}</span>` : ''}</th>`);
  }
  return `<tr><th></th>${cells.join('')}</tr>`;
}

// rows: [{ id, label }]. Resolves with { shownAt, submittedAt, raw: { id: value } }.
async function likertPage({ prompt, rows, scale }) {
  const form = $('q-form');
  const btn = $('btn-q-next');
  $('q-prompt').textContent = prompt || '';
  $('q-prompt').hidden = !prompt;
  form.innerHTML = `<table class="likert">${scaleHeader(scale)}${rows.map(r => `
    <tr><td class="item">${esc(r.label)}</td>${Array.from({ length: scale.points }, (_, i) =>
      `<td><input type="radio" name="${r.id}" value="${i + 1}" aria-label="${i + 1}"></td>`).join('')}</tr>`).join('')}
  </table>`;
  btn.disabled = true;
  form.onchange = () => {
    btn.disabled = !rows.every(r => form.querySelector(`input[name="${r.id}"]:checked`));
  };
  showScreen('screen-questionnaire');
  window.scrollTo(0, 0);
  updateDebug();
  const shownAt = Math.round(performance.now());
  await clicked(btn);
  const raw = Object.fromEntries(rows.map(r => [r.id, Number(form.querySelector(`input[name="${r.id}"]:checked`).value)]));
  return { shownAt, submittedAt: Math.round(performance.now()), raw };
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
    rows: TOPIC_CHECK.items.map(it => ({ id: it.id, label: it.text })),
    scale: TOPIC_CHECK.scale
  });
  session.questionnaire.topicCheck = {
    shownAt: topicPage.shownAt, submittedAt: topicPage.submittedAt,
    items: scored(TOPIC_CHECK.items, topicPage.raw, TOPIC_CHECK.scale.points)
  };
  mark('topic_check_submitted');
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
    const div = document.createElement('div');
    div.className = 'recording';
    div.innerHTML = `<h3>${esc(id)} <small>${(session.recordings[id].durationMs / 1000).toFixed(1)} s · ${Math.round(blob.size / 1024)} KB</small></h3>
      <audio controls src="${url}"></audio>
      <a download="${esc(session.sessionId)}_${esc(id)}.${ext}" href="${url}">Download audio</a>
      <p class="transcript">${t?.text ? esc(t.text) : '<em>(no transcript)</em>'}</p>
      ${t?.errors?.length ? `<p class="transcript-errors">recognition errors: ${esc(t.errors.map(e => e.error).join(', '))}</p>` : ''}`;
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
  session.materialsHash = await materialsHash();

  // 1) Consent (avatar + question audio keep loading behind this screen)
  currentStep = 'consent';
  $('consent-text').textContent = PLACEHOLDER.consent;
  $('consent-agree-label').textContent = PLACEHOLDER.consentAgree;
  showScreen('screen-consent');
  let loaded = false;
  const refresh = () => { $('btn-consent').disabled = !($('consent-agree').checked && loaded); };
  $('consent-agree').addEventListener('change', refresh);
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
  mark('consent_given');

  // 2) Microphone permission + check, before anything else happens
  await microphoneScreen();

  // 0) Group assignment, once the participant can actually take part
  session.assignment = GROUP_OVERRIDE
    ? { group: GROUP_OVERRIDE, method: 'override (?group=, testing)' }
    : assignGroup();
  session.group = session.assignment.group;
  mark('group_assigned', { group: session.group });

  // 3) Familiarization + dialogue (avatar present throughout)
  showScreen('stage');
  await dialogueStep({ id: 'familiarization', text: PLACEHOLDER.familiarization });
  for (const step of DIALOGUE_STEPS) {
    await dialogueStep(step);
    if (step.id === 'D') stopMicrophone(); // last answer recorded
  }

  // 4) Questionnaire (avatar hidden behind the questionnaire screen and paused)
  listener.head.stop();
  await runQuestionnaire();

  // 5) End
  currentStep = 'end';
  await Promise.all(pendingTranscripts);
  session.completedAt = new Date().toISOString();
  mark('completed');
  $('end-text').textContent = PLACEHOLDER.end;
  if (DEBUG) renderTestingOutput();
  showScreen('screen-end');
}

run().catch(err => {
  console.error(err);
  alert(err.message || String(err));
});

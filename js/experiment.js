import { createListener } from './listener.js';
import { GROUPS, DIALOGUE, FHS, MANIPULATION_CHECK, TOPIC_CHECK, distinctivenessItems, materialsHash } from './script.js';
import { assignGroup, resetAssignment } from './assignment.js';

// ---- URL options (testing) ----
// ?group=direct|downcast|eyes-closed  force a group (does not consume a balanced-assignment slot)
// ?debug                              show the researcher overlay and the session data at the end
const params = new URLSearchParams(location.search);
const DEBUG = params.has('debug');
const GROUP_OVERRIDE = params.get('group');
if (GROUP_OVERRIDE !== null && !GROUPS.includes(GROUP_OVERRIDE)) {
  throw new Error(`?group must be one of ${GROUPS.join(', ')}`);
}

// Placeholder screens (identical for all groups)
const PLACEHOLDER = {
  consent: "[Placeholder: informed consent information.]",
  consentAgree: "I have read the information above and agree to take part.",
  familiarization: "[Placeholder: interface familiarization. The listener's questions will appear here. Please answer each question aloud, and click Next when you have finished.]",
  end: "[Placeholder: end of study / debriefing.]"
};

// ---- session data (in memory; database later) ----
const session = {
  sessionId: crypto.randomUUID(),
  startedAt: new Date().toISOString(),
  materialsHash: null,
  assignment: null,
  group: null,
  timeline: [],        // { event, t: performance.now() ms, at: ISO time, ... }
  dialogue: [],        // one record per dialogue step
  gazeTransitions: [],
  questionnaire: {},
  completedAt: null
};
window.session = session;
window.resetAssignment = resetAssignment;

function mark(event, extra = {}) {
  const e = { event, t: Math.round(performance.now()), at: new Date().toISOString(), ...extra };
  session.timeline.push(e);
  updateDebug();
  return e;
}

// ---- DOM helpers ----
const $ = (id) => document.getElementById(id);
const esc = (s) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nextPaint = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
const clicked = (el) => new Promise(r => el.addEventListener('click', r, { once: true }));

function showScreen(id) { // 'stage' or one of the overlay screens
  document.querySelectorAll('.overlay').forEach(s => { s.hidden = (s.id !== id); });
}

let listener = null;
let currentStep = '-';
let stageCRecord = null;

function updateDebug() {
  if (!DEBUG) return;
  const c = stageCRecord;
  $('debug').textContent = [
    `group: ${session.group ?? '-'}  (${session.assignment?.method ?? '-'})`,
    `step: ${currentStep}   gaze: ${listener?.state ?? '-'}`,
    c?.gaze ? `C: text→transition start ${c.gaze.startedAt - c.textDisplayedAt} ms, duration ${c.gaze.durationMs} ms` : 'C: -'
  ].join('\n');
}

// ---- avatar: start loading immediately, behind the consent screen ----
const listenerReady = createListener($('avatar'), {
  onProgress: (ev) => {
    if (ev.lengthComputable) $('consent-status').textContent = `Loading ${Math.round(ev.loaded / ev.total * 100)}%`;
  }
});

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

// onEnter runs as the step begins; afterDisplayed runs once the text has been painted.
// Next stays disabled until both (and any gaze transition) have finished.
async function dialogueStep(step) {
  currentStep = step.id;
  const rec = { id: step.id };
  const btn = $('btn-next');
  btn.disabled = true;

  const pending = [];
  if (step.onEnter) pending.push(step.onEnter(rec));
  $('line').textContent = step.text;
  await nextPaint();
  rec.textDisplayedAt = mark('text_displayed', { step: step.id }).t;
  if (step.afterDisplayed) pending.push(step.afterDisplayed(rec));
  await Promise.all(pending);

  btn.disabled = false;
  await clicked(btn);
  rec.advancedAt = mark('advanced', { step: step.id }).t;
  session.dialogue.push(rec);
}

const DIALOGUE_STEPS = [
  { id: 'A1', text: DIALOGUE.A1 },
  { id: 'A2', text: DIALOGUE.A2 },
  { id: 'B',  text: DIALOGUE.B },
  // Core manipulation: once C is on screen and before the participant answers, shift to the
  // assigned posture (direct = no change) and hold it until the end of Stage C.
  { id: 'C',  text: DIALOGUE.C, afterDisplayed: (rec) => gazeTo(session.group, rec) },
  { id: 'D',  text: DIALOGUE.D, onEnter: (rec) => gazeTo('direct', rec) },
  { id: 'closing', text: DIALOGUE.closing }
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

// ---- flow ----
async function run() {
  if (DEBUG) $('debug').hidden = false;
  session.materialsHash = await materialsHash();

  // 1) Consent (avatar keeps loading behind this screen)
  currentStep = 'consent';
  $('consent-text').textContent = PLACEHOLDER.consent;
  $('consent-agree-label').textContent = PLACEHOLDER.consentAgree;
  showScreen('screen-consent');
  let avatarLoaded = false;
  const refresh = () => { $('btn-consent').disabled = !($('consent-agree').checked && avatarLoaded); };
  $('consent-agree').addEventListener('change', refresh);
  listenerReady.then(l => {
    listener = l;
    avatarLoaded = true;
    $('consent-status').textContent = '';
    refresh();
    updateDebug();
  });
  await clicked($('btn-consent'));
  mark('consent_given');

  // 0) Group assignment, at the point the participant actually starts
  session.assignment = GROUP_OVERRIDE
    ? { group: GROUP_OVERRIDE, method: 'override (?group=, testing)' }
    : assignGroup();
  session.group = session.assignment.group;
  mark('group_assigned', { group: session.group });

  // 2) Familiarization + dialogue (avatar present throughout)
  showScreen('stage');
  await dialogueStep({ id: 'familiarization', text: PLACEHOLDER.familiarization });
  for (const step of DIALOGUE_STEPS) await dialogueStep(step);

  // 3) Questionnaire (avatar hidden behind the questionnaire screen and paused)
  listener.head.stop();
  await runQuestionnaire();

  // 4) End
  currentStep = 'end';
  session.completedAt = new Date().toISOString();
  mark('completed');
  $('end-text').textContent = PLACEHOLDER.end;
  if (DEBUG) {
    $('session-dump').hidden = false;
    $('session-json').textContent = JSON.stringify(session, null, 2);
  }
  showScreen('screen-end');
}

run().catch(err => {
  console.error(err);
  alert(err.message);
});

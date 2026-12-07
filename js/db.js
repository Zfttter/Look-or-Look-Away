// Supabase: anonymous sign-in, balanced slot claim, and an ordered save queue (table + Storage).
// Every write is idempotent (write-once columns accept the same value again; a re-sent upload that already
// exists counts as done), so network failures are simply retried.
import { createClient } from '@supabase/supabase-js';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, RECORDINGS_BUCKET } from './config.js';

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let uid = null;
let sessionId = null;
const state = { queued: 0, done: 0, retrying: null, failed: [] };
let onState = () => {};

export const dbState = state;
export function onSaveState(fn) { onState = fn; }

// Anonymous sign-in; the same browser keeps its anonymous user across reloads (stored by supabase-js)
export async function connect() {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (session) { uid = session.user.id; return uid; }
  const res = await supabase.auth.signInAnonymously();
  if (res.error) throw res.error;
  uid = res.data.user.id;
  return uid;
}

async function rpc(fn, args) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  return data;
}

export const studyStatus = (isTest) => rpc('study_status', { p_is_test: isTest });

// -> { status: 'assigned', session_id, group } | { status: 'full' } | { status: 'already_completed' }
export async function claimSlot({ prolificPid, studyId, sessionIdProlific, consentAt, isTest }) {
  const r = await rpc('claim_slot', {
    p_prolific_pid: prolificPid, p_study_id: studyId, p_session_id_prolific: sessionIdProlific,
    p_consent_agreed_at: consentAt, p_is_test: isTest
  });
  if (r.status === 'assigned') sessionId = r.session_id;
  return r;
}

export const completeSession = () => rpc('complete_session', { p_session_id: sessionId });

// ---- save queue: tasks run one at a time, in order ----
// Network / server errors are retried (1 s, 2 s, 4 s … max 15 s, indefinitely);
// a refusal by the database (permission, constraint, write-once) is recorded and not retried.
class Permanent extends Error {}
let chain = Promise.resolve();

function isPermanent(e) {
  if (e instanceof Permanent) return true;
  const code = String(e?.code ?? '');
  return /^[0-9A-Z]{5}$/.test(code) || code.startsWith('PGRST') || /^4\d\d$/.test(String(e?.statusCode ?? e?.status ?? ''));
}

function enqueue(label, task) {
  state.queued++;
  onState(state);
  chain = chain.then(async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        await task();
        state.done++;
        state.retrying = null;
        onState(state);
        return;
      } catch (e) {
        console.warn(`save "${label}" failed (try ${attempt + 1})`, e);
        if (isPermanent(e)) {
          state.failed.push({ label, message: e.message || String(e), code: e.code ?? e.statusCode ?? null, at: new Date().toISOString() });
          state.retrying = null;
          onState(state);
          return;
        }
        state.retrying = { label, attempt: attempt + 1 };
        onState(state);
        await sleep(Math.min(1000 * 2 ** attempt, 15000));
      }
    }
  });
  return chain;
}

// Resolves when everything queued so far has been written (or refused)
export const flush = () => chain;

// Update the participant's own row; RLS silently matching 0 rows is treated as an error
export function saveColumns(label, cols) {
  return enqueue(label, async () => {
    const { data, error } = await supabase.from('sessions').update(cols).eq('session_id', sessionId).select('session_id');
    if (error) throw error;
    if (!data || data.length !== 1) throw new Permanent(`row not updated (${data?.length ?? 0} rows)`);
  });
}

// Running log: only the latest snapshot matters, so at most one is waiting at a time
let snapshotWaiting = false;
export function saveSnapshot(getSession) {
  if (snapshotWaiting) return chain;
  snapshotWaiting = true;
  return enqueue('session_json', async () => {
    snapshotWaiting = false;
    const json = JSON.parse(JSON.stringify(getSession()));
    const { data, error } = await supabase.from('sessions').update({ session_json: json }).eq('session_id', sessionId).select('session_id');
    if (error) throw error;
    if (!data || data.length !== 1) throw new Permanent('row not updated (0 rows)');
  });
}

// Upload one answer recording; returns its storage path (known immediately, written to the row after upload)
export function recordingPath(stepId) {
  return `${uid}/${sessionId}/${stepId}.webm`;
}
export function uploadRecording(stepId, blob) {
  const path = recordingPath(stepId);
  return enqueue(`upload ${stepId}`, async () => {
    const { error } = await supabase.storage.from(RECORDINGS_BUCKET)
      .upload(path, blob, { contentType: 'audio/webm', upsert: false });
    if (error && !(String(error.statusCode) === '409' || /already exists/i.test(error.message))) throw error;
  });
}

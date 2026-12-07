// Participant answers: raw microphone audio (MediaRecorder) + live draft transcript (Web Speech API).
// The audio is the record of what was said; the transcript is only a first draft.

// Ask for the microphone once, before the experiment; the stream stays open through the dialogue
// so there is no prompt or start-up delay at each answer.
// Resolves { stream, settings, label } or rejects with { reason, message } (reason: insecure |
// unsupported | denied | no-device | busy | other).
export async function requestMicrophone() {
  if (!window.isSecureContext) {
    throw { reason: 'insecure', message: 'Page is not served over https or localhost' };
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    throw { reason: 'unsupported', message: 'getUserMedia / MediaRecorder not available' };
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
    });
    const track = stream.getAudioTracks()[0];
    return { stream, settings: track.getSettings(), label: track.label };
  } catch (e) {
    const reason = { NotAllowedError: 'denied', SecurityError: 'denied', NotFoundError: 'no-device',
                     OverconstrainedError: 'no-device', NotReadableError: 'busy' }[e.name] || 'other';
    throw { reason, message: `${e.name}: ${e.message}` };
  }
}

export const transcriptionAvailable = () => !!(window.SpeechRecognition || window.webkitSpeechRecognition);

// Live input level 0..1 for the microphone check
export function levelMeter(stream, onLevel) {
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);
  const an = ctx.createAnalyser();
  an.fftSize = 1024;
  src.connect(an);
  const data = new Float32Array(an.fftSize);
  let raf = 0;
  const tick = () => {
    an.getFloatTimeDomainData(data);
    let peak = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v));
    onLevel(Math.min(1, peak * 2));
    raf = requestAnimationFrame(tick);
  };
  tick();
  return () => { cancelAnimationFrame(raf); src.disconnect(); ctx.close(); };
}

const MIME_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
const pickMime = () => MIME_TYPES.find(t => MediaRecorder.isTypeSupported(t)) || '';

// Web Speech recognition for one answer. Chrome ends a continuous session on its own after silence or
// ~1 min, so it is restarted until stop() is called. All results are kept with their time (ms after the
// recording started).
function startTranscriber(t0, onUpdate) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const out = { available: !!SR, lang: 'en-US', segments: [], interim: '', errors: [], sessions: 0, finished: false };
  if (!SR) { out.finished = true; return { out, stop: async () => out }; }

  let active = true;
  let rec = null;
  let resolveEnd = null;
  const now = () => Math.round(performance.now() - t0);

  function begin() {
    rec = new SR();
    rec.lang = out.lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) out.segments.push({ text: r[0].transcript.trim(), confidence: r[0].confidence, atMs: now() });
        else interim += r[0].transcript;
      }
      out.interim = interim;
      onUpdate?.(out);
    };
    rec.onerror = (e) => {
      out.errors.push({ error: e.error, atMs: now() });
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'language-not-supported') active = false;
    };
    rec.onend = () => {
      if (active && out.sessions < 100) {
        setTimeout(() => { if (active) begin(); else finish(); }, 100);
      } else {
        finish();
      }
    };
    out.sessions += 1;
    try { rec.start(); } catch (e) { out.errors.push({ error: `start: ${e.message}`, atMs: now() }); finish(); }
  }
  function finish() {
    if (out.finished) return;
    out.finished = true;
    if (out.interim) out.unfinalizedInterim = out.interim; // words recognized but never finalized
    resolveEnd?.(out);
  }
  begin();

  return {
    out,
    // Let the recognizer finalize what it has heard (abort = drop it, for a discarded attempt); give up after 4 s
    stop: (abort = false) => new Promise(resolve => {
      resolveEnd = resolve;
      active = false;
      if (out.finished) return resolve(out);
      try { abort ? rec.abort() : rec.stop(); } catch { finish(); }
      setTimeout(() => { if (!out.finished) { out.errors.push({ error: 'stop-timeout', atMs: now() }); finish(); } }, 4000);
    })
  };
}

// One answer = one audio file + one transcript. start() begins both; stop() resolves with the audio
// blob and metadata as soon as the recorder has flushed, and with the transcript once recognition
// has finalized (transcriptDone). stop({ discard: true }) is for a re-recorded attempt: recognition is
// aborted rather than finalized.
export function startAnswer(stream, { stepId, onTranscript } = {}) {
  const mimeType = pickMime();
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const startedAt = performance.now();
  recorder.start(1000); // 1 s chunks, so a crash mid-answer loses at most the last second
  const transcriber = startTranscriber(startedAt, onTranscript);

  return {
    startedAt,
    get transcript() { return transcriber.out; },
    stop({ discard = false } = {}) {
      const stoppedAt = performance.now();
      const audioDone = new Promise(resolve => {
        recorder.onstop = () => {
          const blob = new Blob(chunks, { type: recorder.mimeType || mimeType });
          resolve({
            blob,
            meta: {
              stepId, mimeType: blob.type, sizeBytes: blob.size,
              startedAt: Math.round(startedAt), stoppedAt: Math.round(stoppedAt),
              durationMs: Math.round(stoppedAt - startedAt)
            }
          });
        };
        recorder.stop();
      });
      const transcriptDone = transcriber.stop(discard).then(t => ({
        ...t,
        text: t.segments.map(s => s.text).filter(Boolean).join(' ')
      }));
      return { audioDone, transcriptDone };
    }
  };
}

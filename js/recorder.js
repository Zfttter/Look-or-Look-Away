// Participant answers: raw microphone audio only (MediaRecorder). Nothing is recognized in the browser:
// recordings are transcribed after data collection by the researcher (see supabase/03_*.sql).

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

// One answer = one audio file. stop() resolves (audioDone) with the blob and its metadata as soon as the
// recorder has flushed. A re-recorded attempt is stopped the same way and its blob is simply dropped.
export function startAnswer(stream, { stepId } = {}) {
  const mimeType = pickMime();
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const startedAt = performance.now();
  recorder.start(1000); // 1 s chunks, so a crash mid-answer loses at most the last second

  return {
    startedAt,
    stop() {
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
      return { audioDone };
    }
  };
}

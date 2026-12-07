// Virtual listener: TalkingHead avatar + gaze-state engine with the finalized (frozen) parameters.
// Parameter rationale and measurements: gaze-parameters.md. Tuning bench: index.html.

import { TalkingHead } from "talkinghead";

// ============================================================
// RAPPORT baseline - 三个实验条件共用
// ============================================================
// All five go to the constructor: the head-move values are copied into the idle
// animation templates at construction time, so passing them to showAvatar() has no effect.
export const BASELINE = Object.freeze({
  modelMovementFactor:      0.13, // restrains full-body pose changes (pose is locked anyway)
  avatarIdleEyeContact:     0.90, // P(each idle gaze cycle ends in eye contact); 0.10 = eyes look away
  avatarIdleHeadMove:       0,    // library 'headmove' head turns never happen, in any state
  avatarSpeakingEyeContact: 0.80, // while she asks a question: P(gaze cycle ends in eye contact)
  avatarSpeakingHeadMove:   0     // was 0.20 while she never spoke; 0 = no 'headmove' head turns while
                                  // speaking either (one started at the end of C would run 4-8 s into the
                                  // manipulation and rotate the head ±0.2 rad)
});

// Speech: pre-rendered audio + word timings (audio/manifest.json), English lip-sync rules.
// isRaw: true skips the library's speech extras (hand gestures via speakWithHands, lookAtCamera,
// 300 ms trailing break), which would otherwise bring back the gestures we disabled.
const SPEECH_OPTIONS = Object.freeze({ lipsyncModules: ['en'], lipsyncLang: 'en' });
const SPEAK_OPTIONS = Object.freeze({ lipsyncLang: 'en', isRaw: true });
export const BASELINE_POSE = 'straight'; // random side / hip (hands-on-hips) / wide poses disabled
export const IDLE_HEAD_YAW = 0.09;       // ±rad bodyRotateY for direct + downcast (library default ±0.30)

// Same duration for every state change: the only manipulated variable is the destination posture.
export const TRANSITION_MS = 1500;

export const POSTURES = Object.freeze({
  downcast:     Object.freeze({ headPitch: 0.25, eyesDown: 0.35 }),
  eyesClosed:   Object.freeze({ upperLid: 1.00, lowerLidLift: 0.45 }),
  // Eyes-closed head motion replaces the idle head anim with a slow, tiny drift (radians)
  closedHeadAmplitude: Object.freeze({ x: 0.015, y: 0.01, z: 0.005 })
});

const STATES = {
  'direct':      { targets: {} },
  'downcast':    { targets: {
                     headRotateX: POSTURES.downcast.headPitch, eyesLookDown: POSTURES.downcast.eyesDown, eyesLookUp: 0,
                     eyeLookInLeft: 0, eyeLookOutLeft: 0, eyeLookInRight: 0, eyeLookOutRight: 0 } },
  'eyes-closed': { calmHead: true, targets: {
                     eyeBlinkLeft: POSTURES.eyesClosed.upperLid, eyeBlinkRight: POSTURES.eyesClosed.upperLid,
                     eyeSquintLeft: POSTURES.eyesClosed.lowerLidLift, eyeSquintRight: POSTURES.eyesClosed.lowerLidLift,
                     eyesLookDown: 0, eyesLookUp: 0,
                     eyeLookInLeft: 0, eyeLookOutLeft: 0, eyeLookInRight: 0, eyeLookOutRight: 0 } }
};

// Value a channel eases back to before being released to the library's idle system
const FREE_VALUE = {
  headRotateX: 0, eyesLookDown: 0.1, eyesLookUp: 0, // 0.1 = neutral/quiet mood baseline
  eyeLookInLeft: 0, eyeLookOutLeft: 0, eyeLookInRight: 0, eyeLookOutRight: 0,
  eyeBlinkLeft: 0, eyeBlinkRight: 0, eyeSquintLeft: 0, eyeSquintRight: 0
};
const BODY_CHANNELS = ['bodyRotateX', 'bodyRotateY', 'bodyRotateZ'];

function easeInOutQuad(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

export async function createListener(nodeAvatar, { avatarUrl = './avatars/brunette.glb', onProgress = null } = {}) {
  const head = new TalkingHead(nodeAvatar, { cameraView: 'upper', ...SPEECH_OPTIONS, ...BASELINE });

  // QUIET-LISTENER mood: built-in 'neutral' with the pose limited to BASELINE_POSE and head yaw narrowed
  head.animMoods['quiet'] = {
    ...head.animMoods['neutral'],
    anims: head.animMoods['neutral'].anims.map(a => {
      if (a.name === 'pose') {
        return { name: 'pose', alt: [ { delay: [5000, 30000], vs: { pose: [BASELINE_POSE] } } ] };
      }
      if (a.name === 'head') {
        return { ...a, idle: { ...a.idle, vs: { ...a.idle.vs, bodyRotateY: [[-IDLE_HEAD_YAW, IDLE_HEAD_YAW]] } } };
      }
      return a;
    })
  };

  await head.showAvatar({ url: avatarUrl, body: 'F', avatarMood: 'quiet' }, onProgress);
  head.playPose(BASELINE_POSE); // the library always starts in 'side'; ~2 s blend to the baseline pose

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') head.start(); else head.stop();
  });

  // ---- idle head anim swap (eyes-closed only) ----
  const NORMAL_HEAD_TEMPLATE = head.animMoods['quiet'].anims.find(a => a.name === 'head');
  const CALM_HEAD_TEMPLATE = (() => {
    const A = POSTURES.closedHeadAmplitude;
    return { name: 'head', delay: [0, 500], dt: [ [3000, 6000] ], vs: {
      bodyRotateX: [[0, A.x]], bodyRotateY: [[-A.y, A.y]], bodyRotateZ: [[-A.z, A.z]] } };
  })();
  let headAnimMode = 'normal';

  function setHeadAnim(mode) { // 'normal' | 'calm' | 'none'
    if (mode === headAnimMode) return;
    const q = head.animQueue;
    for (let i = q.length - 1; i >= 0; i--) {
      if (q[i].template.name === 'head') q.splice(i, 1);
    }
    if (mode === 'normal') q.push(head.animFactory(NORMAL_HEAD_TEMPLATE, -1));
    if (mode === 'calm')   q.push(head.animFactory(CALM_HEAD_TEMPLATE, -1));
    headAnimMode = mode;
  }

  function isHeld(ch) {
    const m = head.mtAvatar[ch];
    return m.fixed !== null || m.realtime !== null;
  }

  // ---- state transitions ----
  let currentState = 'direct';
  let transitionId = 0;

  // Ease every affected channel to the destination over TRANSITION_MS (mtAvatar.realtime = exact
  // per-frame value), then lock it with setFixedValue or release it to the idle system.
  // Resolves when the transition ends (also for a no-op such as direct -> direct, so all groups
  // take the same time). Timestamps are performance.now() milliseconds.
  async function transitionTo(name) {
    if (!STATES[name]) throw new Error(`Unknown gaze state: ${name}`);
    const id = ++transitionId;
    const from = currentState;
    const targets = STATES[name].targets;
    currentState = name;

    const plan = Object.keys(FREE_VALUE)
      .filter(ch => ch in targets || isHeld(ch))
      .map(ch => {
        const m = head.mtAvatar[ch];
        const v0 = m.value;
        m.realtime = v0;              // take over at the current value, then drop fixed: no jump
        head.setFixedValue(ch, null);
        return { ch, from: v0, to: (ch in targets) ? targets[ch] : FREE_VALUE[ch] };
      });

    const calm = !!STATES[name].calmHead;
    setHeadAnim(calm ? 'none' : 'normal');
    for (const ch of BODY_CHANNELS) {
      const m = head.mtAvatar[ch];
      if (calm) {
        plan.push({ ch, from: m.value, to: 0 });
        m.realtime = m.value;
      } else if (m.realtime !== null) { // left over from an interrupted eyes-closed transition
        m.realtime = null;
        m.needsUpdate = true;
      }
    }

    const startedAt = performance.now();
    await new Promise(resolve => {
      function step(now) {
        if (id !== transitionId) return resolve();
        const t = Math.min((now - startedAt) / TRANSITION_MS, 1);
        const k = easeInOutQuad(t);
        for (const p of plan) {
          const m = head.mtAvatar[p.ch];
          m.realtime = p.from + (p.to - p.from) * k;
          m.needsUpdate = true;
        }
        if (t < 1) requestAnimationFrame(step); else resolve();
      }
      requestAnimationFrame(step);
    });
    const endedAt = performance.now();

    if (id !== transitionId) return { from, to: name, startedAt, endedAt, superseded: true };

    for (const p of plan) {
      const m = head.mtAvatar[p.ch];
      head.setFixedValue(p.ch, (p.ch in targets) ? p.to : null);
      m.realtime = null;
      m.needsUpdate = true;
    }
    if (calm) setHeadAnim('calm');

    return { from, to: name, startedAt, endedAt, superseded: false };
  }

  // Say one pre-rendered prompt ({ buffer: AudioBuffer, words, wtimes, wdurations }) with lip-sync.
  // onWord(index) is called as each word is spoken (the library's subtitle callback, on the same clock as
  // the lip-sync). Resolves when the audio has finished (library leaves the speaking state). performance.now() ms.
  function speak(prompt, { onWord = null } = {}) {
    return new Promise(resolve => {
      if (head.isSpeaking) head.stopSpeaking();
      const startedAt = performance.now();
      let wordIndex = 0;
      head.speakAudio({
        audio: prompt.buffer,
        words: [...prompt.words], wtimes: [...prompt.wtimes], wdurations: [...prompt.wdurations]
      }, { ...SPEAK_OPTIONS }, onWord ? () => onWord(wordIndex++) : null);
      const poll = () => {
        if (head.isSpeaking) requestAnimationFrame(poll);
        else resolve({ startedAt, endedAt: performance.now() });
      };
      requestAnimationFrame(poll);
    });
  }

  // Read back from the library's runtime objects (not from the constants) to show what is in effect
  function liveParameters() {
    const o = head.opt;
    const eyesIdle = head.animTemplateEyes.idle.alt;
    const moodAnim = n => head.mood.anims.find(a => a.name === n);
    const held = {};
    for (const ch of [...Object.keys(FREE_VALUE), ...BODY_CHANNELS]) {
      const m = head.mtAvatar[ch];
      if (m.fixed !== null || m.realtime !== null) held[ch] = { fixed: m.fixed, realtime: m.realtime, applied: m.applied };
    }
    return {
      libraryOptions: {
        cameraView: head.viewName,
        modelMovementFactor: o.modelMovementFactor,
        avatarIdleEyeContact: o.avatarIdleEyeContact,
        avatarIdleHeadMove: o.avatarIdleHeadMove,
        avatarSpeakingEyeContact: o.avatarSpeakingEyeContact,
        avatarSpeakingHeadMove: o.avatarSpeakingHeadMove,
        lipsyncLang: o.lipsyncLang
      },
      showAvatarOverrides: Object.fromEntries(Object.keys(BASELINE)
        .filter(k => head.avatar.hasOwnProperty(k)).map(k => [k, head.avatar[k]])),
      effective: {
        idleEyeContactProbability: eyesIdle[0].p(),
        idleHeadMoveInEyeTemplates: eyesIdle.map(a => a.vs.headMove[0]),
        speakingEyeContactProbability: head.animTemplateEyes.speaking.alt[0].p(),
        speakingHeadMoveInEyeTemplates: head.animTemplateEyes.speaking.alt.map(a => a.vs.headMove.find(v => v !== null)),
        mood: head.moodName,
        pose: head.poseName,
        headYaw: moodAnim('head').idle.vs.bodyRotateY
      },
      transitionMs: TRANSITION_MS,
      current: {
        state: currentState,
        headAnimMode,
        queuedHeadAnim: head.animQueue.find(a => a.template.name === 'head')?.template,
        headTurnAnimsQueued: head.animQueue.filter(a => a.template.name === 'headmove').length,
        heldChannels: held
      }
    };
  }

  return {
    head,
    transitionTo,
    speak,
    setDirectGaze:    () => transitionTo('direct'),
    shiftToDowncast:   () => transitionTo('downcast'),
    shiftToEyesClosed: () => transitionTo('eyes-closed'),
    get state() { return currentState; },
    liveParameters
  };
}

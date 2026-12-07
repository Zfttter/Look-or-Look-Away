// Study materials — the ONE copy used by all three groups. Text is verbatim; do not edit per group.
// The only group-dependent content is which distinctiveness-check items are shown (see
// distinctivenessItems), and those items are themselves fixed text.

const deepFreeze = (o) => {
  Object.values(o).forEach(v => { if (v && typeof v === 'object') deepFreeze(v); });
  return Object.freeze(o);
};

export const GROUPS = deepFreeze(['direct', 'downcast', 'eyes-closed']);

export const DIALOGUE = deepFreeze({
  A1: "Hi, thank you for being here. Let's start with something easy — how has your day been so far?",
  A2: "That's good to hear. Before we begin, has there been any small thing lately that made you feel okay or content?",
  B: "Thank you for sharing that. Now I'd like you to think back to something you still feel a little regret about — it can be about anything, and it doesn't have to be something big. To start, could you tell me roughly what it was and around when it happened?",
  C: "Looking back now, do you ever feel that things might have turned out differently if you had done something another way? Has this experience changed how you see yourself in any way, or is there a part of it that still feels painful when you think about it now? If you're willing, feel free to tell me more about how that feels.",
  D: "Thank you for being willing to share this with me. Looking back and feeling this kind of regret is something many people experience — it's very normal. Finally, if the you of today could say one thing to your past self, what would you want to say?",
  closing: "Thank you for sharing. That's the end of our conversation. Next, please complete a few short questions."
});

// Shown once, before the conversation, identically to every participant in every group. This is the ONLY
// encouragement: there are no prompts during the conversation that depend on what (or how much) someone says.
export const INSTRUCTIONS = deepFreeze({
  encouragement: "Please share in as much detail as you feel comfortable with — there are no right or wrong answers, and you can take your time."
});

// After each spoken answer: the automatic transcript is shown, with an OPTIONAL box to correct or add to it.
// The spoken answer (audio + transcript) is the primary data; typing is never required.
export const ANSWER_REVIEW = deepFreeze({
  doneButton: "Done answering",
  transcribing: "Transcribing…",
  heading: "Here is what we heard (automatic transcript):",
  empty: "(No transcript is available for this answer.)",
  editButton: "Correct or add something (optional)",
  editHint: "You can fix any words that were misheard or add anything you'd like. This is optional — if the transcript looks fine, just click Next.",
  nextButton: "Next"
});

const LIKERT_5 =['Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree'];
const LIKERT_7 = { points: 7, anchors: { 1: 'strongly disagree', 7: 'strongly agree' } };

// Feeling Heard Scale (Roos et al., 2023). Items 3 and 6 reverse-coded; score = mean of 8 after recoding.
export const FHS = deepFreeze({
  prompt: "The following statements are about your experiences of this conversation. Please rate your agreement with each of these statements.",
  stem: "In this conversation, ...",
  scale: { points: 5, labels: LIKERT_5 },
  items: [
    { id: 'fhs1', text: "...I felt heard by the other person.", reverse: false },
    { id: 'fhs2', text: "...I could say what I really wanted to say.", reverse: false },
    { id: 'fhs3', text: "...the other person was more concerned with him/herself than with what I said.", reverse: true },
    { id: 'fhs4', text: "...the other person listened to what I said.", reverse: false },
    { id: 'fhs5', text: "...the other person tried to put him/herself in my shoes.", reverse: false },
    { id: 'fhs6', text: "...the other person was insensitive to my thoughts and feelings.", reverse: true },
    { id: 'fhs7', text: "...the other person treated me with respect.", reverse: false },
    { id: 'fhs8', text: "...we understood each other.", reverse: false }
  ]
});

export const MANIPULATION_CHECK = deepFreeze({
  scale: LIKERT_7,
  perceivedGaze: [ // all groups
    { id: 'mc_gaze1', text: "While I was speaking, the listener kept looking at me.", reverse: false },
    { id: 'mc_gaze2', text: "When I was sharing the hardest part, the listener looked away from me.", reverse: true },
    { id: 'mc_gaze3', text: "I felt the listener was paying close attention to me.", reverse: false }
  ],
  distinctiveness: {
    'direct': [],
    'downcast': [
      { id: 'mc_down1', text: "When the listener lowered their gaze, they seemed to be thinking carefully about what I said.", reverse: false },
      { id: 'mc_down2', text: "When the listener looked down, they seemed uncomfortable or guilty about what I was saying.", reverse: true }
    ],
    'eyes-closed': [
      { id: 'mc_closed1', text: "The listener closed their eyes because they were taking in what I was saying.", reverse: false },
      { id: 'mc_closed2', text: "The listener closing their eyes seemed like they were distracted / not listening.", reverse: true }
    ]
  }
});

export const TOPIC_CHECK = deepFreeze({
  scale: LIKERT_7,
  items: [
    { id: 'topic1', text: "Recalling and talking about this experience stirred up some emotion in me.", reverse: false },
    { id: 'topic2', text: "This experience is quite personal / hard to talk about for me.", reverse: false },
    { id: 'topic3', text: "Thinking back on this experience, I still feel regret.", reverse: false }
  ]
});

export function distinctivenessItems(group) {
  if (!GROUPS.includes(group)) throw new Error(`Unknown group: ${group}`);
  return MANIPULATION_CHECK.distinctiveness[group];
}

// Fingerprint of every text constant above; saved with each session so data can be tied to the exact wording.
export async function materialsHash() {
  const text = JSON.stringify({ DIALOGUE, INSTRUCTIONS, ANSWER_REVIEW, FHS, MANIPULATION_CHECK, TOPIC_CHECK });
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

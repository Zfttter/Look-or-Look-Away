// Study materials — the ONE copy used by all three groups. Text is verbatim; do not edit per group.
// The only group-dependent content is which distinctiveness-check items are shown (see
// distinctivenessItems), and those items are themselves fixed text.

import { COUNTRIES } from './countries.js';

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

// Every other participant-facing text (identical for all groups).
// Answers are spoken only: there is no typing during the conversation, no timer, no time limit.
export const UI_TEXT = deepFreeze({
  studyTitle: "Conversation Study",
  consent: {
    heading: "Consent to take part",
    body: [
      "In this study, you will have a short spoken conversation with a virtual listener and then answer some questions about the conversation and about yourself.",
      "During the conversation, the listener will ask you about your day and about something from your past that you still feel some regret about. You decide what to talk about and how much to share. Recalling a regret may bring up some uncomfortable feelings.",
      "Your spoken answers will be audio-recorded. The recordings and your answers are stored on a secure cloud server. After data collection, the recordings will be transcribed into text automatically using a service provided by OpenAI.",
      "The listener you will talk to is a computer-animated character, and its voice is AI-generated, not a human voice.",
      "We record your Prolific ID so that we can confirm your participation. We do not ask for your name.",
      "Taking part is voluntary. You can stop at any time by closing this page. If you have any questions, you can contact the researcher through Prolific's messaging system.",
      "To take part, you must be at least 18 years old and a native English speaker."
    ],
    agree: "I have read the information above and agree to take part.",
    notInCrisis: "I am not currently experiencing a serious mental health crisis or severe psychological distress.",
    button: "Continue",
    loading: "Loading…"
  },
  mic: {
    heading: "Microphone",
    intro: "This study records your spoken answers. When you click the button below, your browser will ask for permission to use your microphone. Please choose \"Allow\".",
    allowButton: "Allow microphone",
    retryButton: "Try again",
    check: "Microphone connected. Please say a few words to check that it is working — the bar below should move. Then click Continue.",
    continueButton: "Continue",
    errors: {
      denied: "Microphone access was blocked. This study cannot continue without a microphone. To allow it, click the icon at the left of the address bar, set Microphone to \"Allow\", and then reload this page.",
      'no-device': "No microphone was found. Please connect a microphone and click Try again.",
      busy: "Your microphone is being used by another application. Please close that application and click Try again.",
      insecure: "This page must be opened over a secure (https) connection to use the microphone.",
      unsupported: "This browser cannot record audio. Please use the latest version of Google Chrome.",
      other: "The microphone could not be started. Please click Try again."
    }
  },
  familiarization: {
    heading: "Before we begin",
    body: "The listener will ask you a few questions out loud. When she has finished asking, simply answer aloud. When you have finished your answer, click \"Send\". If you are not happy with an answer, you can click \"Re-record\" and say it again.",
    button: "Start the conversation"
  },
  answer: {
    listening: "I'm listening…",
    startingOver: "Starting over…",
    hint: "Take your time — there's no rush.",
    send: "Send",
    rerecord: "Re-record"
  },
  // Shown instead of the study when it cannot (or need not) be taken
  unavailable: {
    full: {
      heading: "This study is full",
      body: "Thank you for your interest. All places in this study have now been filled, so it is not possible to take part. Please close this page and return the study on Prolific."
    },
    alreadyCompleted: {
      heading: "You have already taken part",
      body: "Our records show that you have already completed this study. Thank you — you do not need to take part again."
    },
    connection: {
      heading: "Connection problem",
      body: "The study could not connect to its server. Please check your internet connection and reload this page."
    }
  },
  saving: {
    inProgress: "Saving your answers… Please keep this page open.",
    retrying: "Your answers are still being saved. Please check your internet connection and keep this page open — saving will continue automatically.",
    failed: "Something went wrong while saving your answers. Please contact the researcher through Prolific."
  },
  continueButton: "Continue",
  nextButton: "Next",
  progress: "Page {n} of {total}", // questionnaire pages only (never during the conversation)
  end: {
    heading: "Thank you",
    body: "Thank you for taking part in this study.",
    prolific: {
      text: "Please click the button below to return to Prolific. This confirms that you have completed the study.",
      button: "Return to Prolific"
    },
    supportHeading: "Support",
    support: "Talking about regrets can bring up difficult feelings. If you feel upset after this conversation, please consider talking to someone you trust, or contact a mental health professional or one of these support lines:",
    // checked against each service's official website, 2026-12-07
    resources: [
      { region: "United Kingdom and Ireland", service: "Samaritans", contact: "call 116 123" },
      { region: "United States", service: "988 Suicide & Crisis Lifeline", contact: "call or text 988" },
      { region: "Canada", service: "9-8-8 Suicide Crisis Helpline", contact: "call or text 9-8-8" },
      { region: "Australia", service: "Lifeline", contact: "call 13 11 14 or text 0477 13 11 14" },
      { region: "New Zealand", service: "Need to talk? 1737", contact: "call or text 1737" }
    ],
    emergency: "These services are available 24 hours a day. If you are in immediate danger, please call your local emergency number."
  }
});

// Demographics (after all questionnaires; control variables)
export const DEMOGRAPHICS = deepFreeze({
  heading: "About you",
  prompt: "Finally, please tell us a little about yourself.",
  items: [
    { id: 'age', type: 'number', label: "What is your age (in years)?", min: 1, max: 120 },
    { id: 'gender', type: 'choice', label: "What is your gender?",
      options: ["Woman", "Man", "Non-binary", "Prefer to self-describe", "Prefer not to say"],
      selfDescribe: "Prefer to self-describe", selfDescribePlaceholder: "Please describe" },
    { id: 'nationality', type: 'select', label: "What is your nationality?",
      prompt: "Select a country or region",
      commonLabel: "Common", common: ["United Kingdom", "United States", "Canada", "Australia", "Ireland", "New Zealand"],
      allLabel: "All countries and regions", options: COUNTRIES, extra: ["Prefer not to say"] },
    { id: 'education', type: 'choice', label: "What is the highest level of education you have completed?",
      options: ["Less than high school", "High school diploma or equivalent", "Some college, no degree",
                "Associate degree", "Bachelor's degree", "Master's degree", "Doctoral or professional degree",
                "Prefer not to say"] }
  ]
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
  const text = JSON.stringify({ DIALOGUE, INSTRUCTIONS, UI_TEXT, FHS, MANIPULATION_CHECK, TOPIC_CHECK, DEMOGRAPHICS });
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

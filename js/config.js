// ===== Testing features =====
// true  : ?debug (researcher overlay + recordings/session data on the end page) and
//         ?group=direct|downcast|eyes-closed (offline preview, nothing saved) and ?test work.
// false : all of them are ignored — set this to false for the real data collection.
export const TESTING_FEATURES = false;

// "Hear the question again" button while the participant answers (all groups identically).
// It was added on 2026-12-07 after the first 18 participants, who did not have it.
export const REPEAT_BUTTON = true;

// Supabase project. The publishable key is designed to be public (it only maps to the anon role);
// what a browser may do is decided by the grants and Row Level Security in supabase/01_schema.sql.
export const SUPABASE_URL = 'https://uoqekzywsmfmfpcdluwi.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_0Cq0JyYi5-TVXxicuQs3uw_eHYXyHeo';
export const RECORDINGS_BUCKET = 'recordings';

// Prolific completion redirect. The completion code itself is NOT here: it is stored in the database
// (study_config.completion_code) and handed out by complete_session() only to a participant whose session
// is complete. Check this base against the redirect URL Prolific shows under "Completion paths".
export const PROLIFIC_COMPLETION_URL = 'https://app.prolific.com/submissions/complete?cc=';

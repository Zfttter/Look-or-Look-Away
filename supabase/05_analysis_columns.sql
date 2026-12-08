-- =====================================================================================
-- Look, or Look away — migration 05: analysis columns (researcher-only)
-- Run ONCE in Supabase → SQL Editor (after 01–04).
--
-- 1. DV1 disclosure depth, three-level intimacy coding (1 peripheral, 2 intermediate, 3 core), per answer:
--      *_disclosure_depth       highest level reached in the answer (main score; null = empty / no disclosure)
--      *_disclosure_depth_mean  mean level over the answer's disclosure units (auxiliary)
--      *_disclosure_units       the unit-by-unit coding (text, level, reason)
--      disclosure_coding        model, prompt hash, temperature, time
--    Written by tools/code-disclosure.mjs (LLM coder, blind to group).
-- 2. Manipulation-check composites (reverse items on the 7-point scale recoded as 8 − raw):
--      mc_perceived_gaze       = mean(mc_gaze1, 8 − mc_gaze2)
--      mc_perceived_attention  = mc_gaze3
--      topic_emotionality      = mean(topic1, topic2, topic3)
--    Written by tools/score-checks.mjs.
-- The browser gets no permission on any of these columns (no grant), so participants can never write them.
-- =====================================================================================

alter table public.sessions add column if not exists a1_disclosure_depth smallint check (a1_disclosure_depth between 1 and 3);
alter table public.sessions add column if not exists a2_disclosure_depth smallint check (a2_disclosure_depth between 1 and 3);
alter table public.sessions add column if not exists b_disclosure_depth  smallint check (b_disclosure_depth  between 1 and 3);
alter table public.sessions add column if not exists c_disclosure_depth  smallint check (c_disclosure_depth  between 1 and 3);
alter table public.sessions add column if not exists d_disclosure_depth  smallint check (d_disclosure_depth  between 1 and 3);

alter table public.sessions add column if not exists a1_disclosure_depth_mean numeric;
alter table public.sessions add column if not exists a2_disclosure_depth_mean numeric;
alter table public.sessions add column if not exists b_disclosure_depth_mean  numeric;
alter table public.sessions add column if not exists c_disclosure_depth_mean  numeric;
alter table public.sessions add column if not exists d_disclosure_depth_mean  numeric;

alter table public.sessions add column if not exists a1_disclosure_units jsonb;
alter table public.sessions add column if not exists a2_disclosure_units jsonb;
alter table public.sessions add column if not exists b_disclosure_units  jsonb;
alter table public.sessions add column if not exists c_disclosure_units  jsonb;
alter table public.sessions add column if not exists d_disclosure_units  jsonb;

alter table public.sessions add column if not exists disclosure_coding jsonb;

alter table public.sessions add column if not exists mc_perceived_gaze      numeric;
alter table public.sessions add column if not exists mc_perceived_attention numeric;
alter table public.sessions add column if not exists topic_emotionality     numeric;

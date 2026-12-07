-- =====================================================================================
-- Look, or Look away — database schema (Supabase / Postgres)
-- Paste this whole file into Supabase → SQL Editor → Run. Safe to run once on a new project.
--
-- Model:
--   * One row in public.sessions = one participant attempt.
--   * Each participant signs in ANONYMOUSLY (Supabase Auth). Their auth user id (auth.uid()) owns the row.
--   * The browser can never INSERT rows directly: rows are created only by public.claim_slot(), which also
--     does the balanced group assignment, so a participant cannot pick their own group.
--   * The browser may UPDATE only its own row, only listed columns, and every answer column is
--     WRITE-ONCE (once set it can never be changed).
--   * Transcripts are NOT made in the browser. The researcher transcribes the recordings after data
--     collection (local script) and writes *_transcript once; transcripts are write-once for EVERY role,
--     so an automatic transcript can never be overwritten.
--   * The browser can read only its own row (Supabase requires a SELECT policy for UPDATE to work).
--   * Researcher-only columns (LIWC, disclosure ratings, completed, finished_at, ...) are not writable
--     from the browser at all.
-- =====================================================================================

-- ---------- Study settings (not visible to the browser) ----------
create table public.study_config (
  id              boolean primary key default true check (id),   -- exactly one row
  per_group_target integer  not null default 6,                  -- 6 per group → 18 in total
  release_after    interval not null default interval '20 minutes', -- unfinished slot is freed after this much inactivity
  completion_code  text                                           -- Prolific completion code; given only by complete_session()
);
insert into public.study_config (completion_code) values ('C1QGIRAG');

-- ---------- One row per participant attempt ----------
create table public.sessions (
  -- identification & assignment
  session_id            uuid primary key default gen_random_uuid(),
  user_id               uuid not null,                 -- auth.uid() of the anonymous participant (no FK on purpose:
                                                       -- cleaning up anonymous auth users must never delete data)
  prolific_pid          text,
  study_id              text,
  session_id_prolific   text,
  assigned_group        text not null check (assigned_group in ('direct', 'downcast', 'eyes-closed')),
  assignment_method     text not null,
  is_test               boolean not null default false, -- local test participants; balanced & counted separately
  superseded            boolean not null default false, -- set when the same person/browser starts again
  excluded              boolean not null default false, -- set by the researcher: kept, but no longer holds a slot
  exclusion_reason      text,
  repeat_available      boolean,                        -- was "Hear the question again" offered (added after the first 18)

  -- time & integrity
  consent_agreed_at     timestamptz,                   -- client clock, when both consent boxes were ticked
  started_at            timestamptz not null default now(),  -- server clock, when the slot was claimed
  last_active_at        timestamptz not null default now(),  -- server clock, bumped on every write
  finished_at           timestamptz,                   -- server clock, set by complete_session()
  completed             boolean not null default false,-- set only by complete_session()
  materials_hash        text,                          -- SHA-256 of all participant-facing text
  audio_manifest_sha256 text,                          -- fingerprint of audio/manifest.json
  user_agent            text,
  microphone            jsonb,                         -- device label + settings at mic check
  session_json          jsonb,                         -- full client-side log (timeline, gaze transitions,
                                                       -- discarded re-record durations, avatar parameters)
  transcription_model   text,                          -- filled by the researcher's transcription script
  transcribed_at        timestamptz,

  -- ===== Conversation answers (DV1 raw material). Timestamps are client clock. =====
  -- A1
  a1_transcript text, a1_audio_path text, a1_recording_ms integer, a1_rerecord_count integer, a1_attempt integer,
  a1_repeat_count integer,
  a1_word_count integer generated always as (case when a1_transcript is null then null when btrim(a1_transcript) = '' then 0
                 else array_length(regexp_split_to_array(btrim(a1_transcript), '\s+'), 1) end) stored,
  a1_speech_start_at timestamptz, a1_speech_end_at timestamptz, a1_answer_start_at timestamptz, a1_sent_at timestamptz,
  a1_liwc jsonb, a1_disclosure_rating numeric,
  -- A2
  a2_transcript text, a2_audio_path text, a2_recording_ms integer, a2_rerecord_count integer, a2_attempt integer,
  a2_repeat_count integer,
  a2_word_count integer generated always as (case when a2_transcript is null then null when btrim(a2_transcript) = '' then 0
                 else array_length(regexp_split_to_array(btrim(a2_transcript), '\s+'), 1) end) stored,
  a2_speech_start_at timestamptz, a2_speech_end_at timestamptz, a2_answer_start_at timestamptz, a2_sent_at timestamptz,
  a2_liwc jsonb, a2_disclosure_rating numeric,
  -- B
  b_transcript text, b_audio_path text, b_recording_ms integer, b_rerecord_count integer, b_attempt integer,
  b_repeat_count integer,
  b_word_count integer generated always as (case when b_transcript is null then null when btrim(b_transcript) = '' then 0
                 else array_length(regexp_split_to_array(btrim(b_transcript), '\s+'), 1) end) stored,
  b_speech_start_at timestamptz, b_speech_end_at timestamptz, b_answer_start_at timestamptz, b_sent_at timestamptz,
  b_liwc jsonb, b_disclosure_rating numeric,
  -- C (main data; gaze manipulation happens here)
  c_transcript text, c_audio_path text, c_recording_ms integer, c_rerecord_count integer, c_attempt integer,
  c_repeat_count integer,
  c_word_count integer generated always as (case when c_transcript is null then null when btrim(c_transcript) = '' then 0
                 else array_length(regexp_split_to_array(btrim(c_transcript), '\s+'), 1) end) stored,
  c_speech_start_at timestamptz, c_speech_end_at timestamptz, c_answer_start_at timestamptz, c_sent_at timestamptz,
  c_liwc jsonb, c_disclosure_rating numeric,
  c_gaze_start_at timestamptz, c_gaze_end_at timestamptz,               -- shift to the group posture (1500 ms)
  c_gaze_return_start_at timestamptz, c_gaze_return_end_at timestamptz, -- return to direct after Send
  c_posture_held_ms integer,                                            -- posture fully held: shift end → return start
  c_posture_exposure_ms integer,                                        -- shift start → return start
  -- D
  d_transcript text, d_audio_path text, d_recording_ms integer, d_rerecord_count integer, d_attempt integer,
  d_repeat_count integer,
  d_word_count integer generated always as (case when d_transcript is null then null when btrim(d_transcript) = '' then 0
                 else array_length(regexp_split_to_array(btrim(d_transcript), '\s+'), 1) end) stored,
  d_speech_start_at timestamptz, d_speech_end_at timestamptz, d_answer_start_at timestamptz, d_sent_at timestamptz,
  d_liwc jsonb, d_disclosure_rating numeric,
  -- closing line (no answer)
  closing_speech_start_at timestamptz, closing_speech_end_at timestamptz,

  -- ===== DV2: Feeling Heard Scale (raw 1–5) =====
  fhs_item_1 smallint check (fhs_item_1 between 1 and 5),
  fhs_item_2 smallint check (fhs_item_2 between 1 and 5),
  fhs_item_3 smallint check (fhs_item_3 between 1 and 5),   -- reverse-coded
  fhs_item_4 smallint check (fhs_item_4 between 1 and 5),
  fhs_item_5 smallint check (fhs_item_5 between 1 and 5),
  fhs_item_6 smallint check (fhs_item_6 between 1 and 5),   -- reverse-coded
  fhs_item_7 smallint check (fhs_item_7 between 1 and 5),
  fhs_item_8 smallint check (fhs_item_8 between 1 and 5),
  fhs_mean numeric generated always as (
    round((fhs_item_1 + fhs_item_2 + (6 - fhs_item_3) + fhs_item_4 + fhs_item_5 + (6 - fhs_item_6)
           + fhs_item_7 + fhs_item_8)::numeric / 8, 4)) stored,  -- null until all 8 answered

  -- ===== Manipulation checks (raw 1–7) =====
  mc_gaze1   smallint check (mc_gaze1   between 1 and 7),  -- kept looking at me
  mc_gaze2   smallint check (mc_gaze2   between 1 and 7),  -- looked away during hardest part (reverse)
  mc_gaze3   smallint check (mc_gaze3   between 1 and 7),  -- paying close attention to me (perceived attention)
  mc_down1   smallint check (mc_down1   between 1 and 7),  -- downcast group only
  mc_down2   smallint check (mc_down2   between 1 and 7),  -- downcast group only (reverse)
  mc_closed1 smallint check (mc_closed1 between 1 and 7),  -- eyes-closed group only
  mc_closed2 smallint check (mc_closed2 between 1 and 7),  -- eyes-closed group only (reverse)
  topic1     smallint check (topic1     between 1 and 7),
  topic2     smallint check (topic2     between 1 and 7),
  topic3     smallint check (topic3     between 1 and 7),

  -- ===== Demographics =====
  age                  integer check (age between 0 and 150),
  gender               text,
  gender_self_describe text,
  nationality          text,
  education            text,

  -- distinctiveness items exist only for their own group
  constraint down_items_only_downcast check (assigned_group = 'downcast'    or (mc_down1   is null and mc_down2   is null)),
  constraint closed_items_only_closed check (assigned_group = 'eyes-closed' or (mc_closed1 is null and mc_closed2 is null))
);

create index sessions_user_id_idx      on public.sessions (user_id);
create index sessions_prolific_pid_idx on public.sessions (prolific_pid);
create index sessions_balance_idx      on public.sessions (is_test, assigned_group);

-- ---------- Write-once guard + activity stamp (applies to browser requests only) ----------
create or replace function public.sessions_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  o jsonb := to_jsonb(old);
  n jsonb := to_jsonb(new);
  k text;
begin
  -- automatic transcripts: write-once for everyone, researcher included
  foreach k in array array['a1_transcript', 'a2_transcript', 'b_transcript', 'c_transcript', 'd_transcript'] loop
    if o->k <> 'null'::jsonb and (n->k) is distinct from (o->k) then
      raise exception 'column % is write-once and already set', k using errcode = '42501';
    end if;
  end loop;
  if current_user not in ('anon', 'authenticated') then
    return new;                      -- researcher (SQL editor / service role) may correct anything else
  end if;
  if old.completed then
    raise exception 'session % is already completed and can no longer be changed', old.session_id
      using errcode = '42501';
  end if;
  for k in select jsonb_object_keys(o) loop
    if k in ('session_json', 'last_active_at', 'fhs_mean') or k like '%\_word\_count' then
      continue;                      -- the running log may grow; last_active_at is set below;
    end if;                          -- computed columns are not written by anyone
    if o->k <> 'null'::jsonb and (n->k) is distinct from (o->k) then
      raise exception 'column % is write-once and already set', k using errcode = '42501';
    end if;
  end loop;
  new.last_active_at := now();
  return new;
end;
$$;

create trigger sessions_guard
before update on public.sessions
for each row execute function public.sessions_guard();

-- ---------- Privileges: nothing by default, then exactly what the browser needs ----------
revoke all on table public.sessions     from anon, authenticated;
revoke all on table public.study_config from anon, authenticated;

grant select on table public.sessions to authenticated;   -- row-limited by RLS to the participant's own row
grant update (
  materials_hash, audio_manifest_sha256, user_agent, microphone, session_json, repeat_available,
  a1_audio_path, a1_recording_ms, a1_rerecord_count, a1_repeat_count, a1_attempt,
  a1_speech_start_at, a1_speech_end_at, a1_answer_start_at, a1_sent_at,
  a2_audio_path, a2_recording_ms, a2_rerecord_count, a2_repeat_count, a2_attempt,
  a2_speech_start_at, a2_speech_end_at, a2_answer_start_at, a2_sent_at,
  b_audio_path, b_recording_ms, b_rerecord_count, b_repeat_count, b_attempt,
  b_speech_start_at, b_speech_end_at, b_answer_start_at, b_sent_at,
  c_audio_path, c_recording_ms, c_rerecord_count, c_repeat_count, c_attempt,
  c_speech_start_at, c_speech_end_at, c_answer_start_at, c_sent_at,
  c_gaze_start_at, c_gaze_end_at, c_gaze_return_start_at, c_gaze_return_end_at,
  c_posture_held_ms, c_posture_exposure_ms,
  d_audio_path, d_recording_ms, d_rerecord_count, d_repeat_count, d_attempt,
  d_speech_start_at, d_speech_end_at, d_answer_start_at, d_sent_at,
  closing_speech_start_at, closing_speech_end_at,
  fhs_item_1, fhs_item_2, fhs_item_3, fhs_item_4, fhs_item_5, fhs_item_6, fhs_item_7, fhs_item_8,
  mc_gaze1, mc_gaze2, mc_gaze3, mc_down1, mc_down2, mc_closed1, mc_closed2,
  topic1, topic2, topic3,
  age, gender, gender_self_describe, nationality, education
) on table public.sessions to authenticated;
-- Deliberately NOT granted: insert, delete; and updates to session_id, user_id, prolific ids, assigned_group,
-- assignment_method, is_test, superseded, consent_agreed_at, started_at, finished_at, completed,
-- *_transcript, transcription_model, transcribed_at (researcher's transcription script),
-- *_word_count / fhs_mean (computed), *_liwc, *_disclosure_rating (researcher fills these later).

-- ---------- Row Level Security ----------
alter table public.sessions     enable row level security;
alter table public.study_config enable row level security;   -- no policies → no browser access at all

create policy "participant reads own session"
  on public.sessions for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "participant updates own session"
  on public.sessions for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
-- No insert / delete policies: rows are created only by claim_slot() below.

-- =====================================================================================
-- Balanced assignment
-- A slot in a group is OCCUPIED by a row that is (not superseded, not excluded by the researcher) and either
--   * completed, or
--   * still active: last write less than study_config.release_after ago (default 20 min).
-- A new participant goes to the group with the fewest occupied slots among groups below the target
-- (ties broken at random). If no group has a free slot, the study is full.
-- Test rows (is_test) are balanced and capped separately and never touch the real counts.
-- =====================================================================================

create or replace function public.slot_counts(p_is_test boolean)
returns table (assigned_group text, completed_n integer, active_n integer)
language sql
stable
security definer
set search_path = ''
as $$
  select g.grp,
         count(s.*) filter (where s.completed)::integer,
         count(s.*) filter (where not s.completed
                              and s.last_active_at > now() - (select release_after from public.study_config))::integer
  from unnest(array['direct', 'downcast', 'eyes-closed']) as g(grp)
  left join public.sessions s
         on s.assigned_group = g.grp and s.is_test = p_is_test and not s.superseded and not s.excluded
  group by g.grp
  order by g.grp;
$$;

-- Page load: is there still room? (reveals only counts, no personal data)
create or replace function public.study_status(p_is_test boolean default false)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'full', bool_and(completed_n + active_n >= (select per_group_target from public.study_config)),
    'target_per_group', (select per_group_target from public.study_config),
    'groups', jsonb_object_agg(assigned_group, jsonb_build_object('completed', completed_n, 'active', active_n)))
  from public.slot_counts(p_is_test);
$$;

-- After consent + microphone check: claim a slot. Returns {status, session_id, group}.
--   status = 'assigned' | 'full' | 'already_completed'
create or replace function public.claim_slot(
  p_prolific_pid        text default null,
  p_study_id            text default null,
  p_session_id_prolific text default null,
  p_consent_agreed_at   timestamptz default null,
  p_is_test             boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_target integer;
  v_group  text;
  v_method text;
  v_id     uuid;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_consent_agreed_at is null then
    raise exception 'consent is required before a slot can be claimed';
  end if;

  -- one assignment at a time, so two people arriving together cannot both take the last slot
  perform pg_advisory_xact_lock(hashtext('look-or-look-away:claim_slot'));

  select per_group_target into v_target from public.study_config;

  -- a Prolific participant who already finished cannot take part again
  if p_prolific_pid is not null and exists (
       select 1 from public.sessions
       where prolific_pid = p_prolific_pid and completed and is_test = p_is_test) then
    return jsonb_build_object('status', 'already_completed');
  end if;

  -- a returning Prolific participant (reload / new browser) keeps the group they were exposed to
  if p_prolific_pid is not null then
    select assigned_group into v_group
    from public.sessions
    where prolific_pid = p_prolific_pid and is_test = p_is_test
    order by started_at
    limit 1;
    if v_group is not null then
      v_method := 'returning_participant';
    end if;
  end if;

  -- earlier unfinished attempts by this person or this browser no longer hold a slot
  update public.sessions
     set superseded = true
   where not completed and not superseded and is_test = p_is_test
     and (user_id = v_uid or (p_prolific_pid is not null and prolific_pid = p_prolific_pid));

  if v_group is null then
    select c.assigned_group into v_group
    from public.slot_counts(p_is_test) c
    where c.completed_n + c.active_n < v_target
    order by c.completed_n + c.active_n, random()
    limit 1;
    if v_group is null then
      return jsonb_build_object('status', 'full');
    end if;
    v_method := 'balanced_least_occupied_v1';
  end if;

  insert into public.sessions (user_id, prolific_pid, study_id, session_id_prolific,
                               assigned_group, assignment_method, is_test, consent_agreed_at)
  values (v_uid, p_prolific_pid, p_study_id, p_session_id_prolific,
          v_group, v_method, p_is_test, p_consent_agreed_at)
  returning session_id into v_id;

  return jsonb_build_object('status', 'assigned', 'session_id', v_id, 'group', v_group);
end;
$$;

-- End of the study: marks the session complete only if every required answer is present (recordings, not
-- transcripts: those are added after data collection). Returns {completed: true, completion_code} — the
-- Prolific code is never in the page source — or raises with the list of missing fields.
create or replace function public.complete_session(p_session_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  s public.sessions;
  missing text[] := '{}';
  v_code text := (select completion_code from public.study_config);
begin
  select * into s from public.sessions where session_id = p_session_id and user_id = auth.uid();
  if not found then
    raise exception 'session not found' using errcode = '42501';
  end if;
  if s.completed then
    return jsonb_build_object('completed', true, 'completion_code', v_code);
  end if;

  if s.a1_audio_path is null then missing := array_append(missing, 'A1'); end if;
  if s.a2_audio_path is null then missing := array_append(missing, 'A2'); end if;
  if s.b_audio_path is null then missing := array_append(missing, 'B');  end if;
  if s.c_audio_path is null then missing := array_append(missing, 'C');  end if;
  if s.d_audio_path is null then missing := array_append(missing, 'D');  end if;
  if s.fhs_mean is null then missing := array_append(missing, 'FHS'); end if;
  if s.mc_gaze1 is null or s.mc_gaze2 is null or s.mc_gaze3 is null then missing := array_append(missing, 'perceived gaze'); end if;
  if s.assigned_group = 'downcast'    and (s.mc_down1   is null or s.mc_down2   is null) then missing := array_append(missing, 'distinctiveness'); end if;
  if s.assigned_group = 'eyes-closed' and (s.mc_closed1 is null or s.mc_closed2 is null) then missing := array_append(missing, 'distinctiveness'); end if;
  if s.topic1 is null or s.topic2 is null or s.topic3 is null then missing := array_append(missing, 'topic check'); end if;
  if s.age is null or s.gender is null or s.nationality is null or s.education is null then missing := array_append(missing, 'demographics'); end if;
  if s.gender = 'Prefer to self-describe' and coalesce(btrim(s.gender_self_describe), '') = '' then missing := array_append(missing, 'gender description'); end if;

  if cardinality(missing) > 0 then
    raise exception 'session is incomplete: %', array_to_string(missing, ', ');
  end if;

  update public.sessions set completed = true, finished_at = now() where session_id = p_session_id;
  return jsonb_build_object('completed', true, 'completion_code', v_code);
end;
$$;

-- Functions: callable only by signed-in (anonymous) participants; slot_counts is internal.
revoke all on function public.slot_counts(boolean) from public, anon, authenticated;
revoke all on function public.study_status(boolean) from public, anon, authenticated;
revoke all on function public.claim_slot(text, text, text, timestamptz, boolean) from public, anon, authenticated;
revoke all on function public.complete_session(uuid) from public, anon, authenticated;
revoke all on function public.sessions_guard() from public, anon, authenticated;
grant execute on function public.study_status(boolean) to authenticated;
grant execute on function public.claim_slot(text, text, text, timestamptz, boolean) to authenticated;
grant execute on function public.complete_session(uuid) to authenticated;

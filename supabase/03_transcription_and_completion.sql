-- =====================================================================================
-- Look, or Look away — migration 03: transcription after data collection + Prolific completion code
-- Run ONCE in Supabase → SQL Editor, on the project where 01_schema.sql and 02_storage.sql were already run.
-- (A brand-new project only needs 01 and 02: they already contain everything below.)
--
-- 1. The browser no longer transcribes, and may no longer write any *_transcript column.
--    The researcher's transcription script writes them after data collection, once: transcripts are
--    write-once for every role (the researcher included), so a transcript can never be overwritten.
-- 2. complete_session() no longer requires transcripts (recordings are still required), and returns the
--    Prolific completion code, which is stored here in the database, not in the page source.
-- =====================================================================================

-- settings: 20-minute release (confirmed) + completion code
alter table public.study_config add column if not exists completion_code text;
update public.study_config set release_after = interval '20 minutes', completion_code = 'C1MHRXUA';

-- transcription bookkeeping (filled by the transcription script)
alter table public.sessions add column if not exists transcription_model text;
alter table public.sessions add column if not exists transcribed_at timestamptz;

-- the browser may not write transcripts any more
revoke update (a1_transcript, a2_transcript, b_transcript, c_transcript, d_transcript)
  on table public.sessions from authenticated;

-- write-once guard: transcripts now protected for every role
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

-- completion: recordings required, transcripts not; returns the completion code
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

revoke all on function public.complete_session(uuid) from public, anon, authenticated;
grant execute on function public.complete_session(uuid) to authenticated;

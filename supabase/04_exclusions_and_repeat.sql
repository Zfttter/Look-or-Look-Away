-- =====================================================================================
-- Look, or Look away — migration 04: researcher exclusions + "Hear the question again"
-- Run ONCE in Supabase → SQL Editor (after 01–03). A brand-new project only needs 01 and 02.
--
-- 1. sessions.excluded / exclusion_reason: a participant the researcher excludes keeps all their data but no
--    longer holds a slot, so balanced assignment recruits a replacement into the same group.
--    Only the researcher can set it (SQL editor); the browser has no permission to.
-- 2. *_repeat_count (how often "Hear the question again" was used per answer) and repeat_available
--    (whether the button was offered: the first 18 participants did not have it). Written by the page, once.
-- =====================================================================================

alter table public.sessions add column if not exists excluded boolean not null default false;
alter table public.sessions add column if not exists exclusion_reason text;
alter table public.sessions add column if not exists repeat_available boolean;
alter table public.sessions add column if not exists a1_repeat_count integer;
alter table public.sessions add column if not exists a2_repeat_count integer;
alter table public.sessions add column if not exists b_repeat_count integer;
alter table public.sessions add column if not exists c_repeat_count integer;
alter table public.sessions add column if not exists d_repeat_count integer;

grant update (repeat_available, a1_repeat_count, a2_repeat_count, b_repeat_count, c_repeat_count, d_repeat_count)
  on table public.sessions to authenticated;

-- excluded rows no longer occupy a slot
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
revoke all on function public.slot_counts(boolean) from public, anon, authenticated;

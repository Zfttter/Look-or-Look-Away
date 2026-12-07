-- =====================================================================================
-- Look, or Look away — audio storage (Supabase Storage)
-- Run AFTER 01_schema.sql, in Supabase → SQL Editor.
--
-- Bucket "recordings" is PRIVATE: no file can be read through a public URL.
-- Participants may only UPLOAD, and only into their own folder:  <auth.uid()>/<session_id>/<stage>.webm
-- There is no select / update / delete policy, so a participant cannot list, download, overwrite or delete
-- any file — not even their own. Researchers download from the dashboard (Storage → recordings).
-- =====================================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recordings', 'recordings', false, 52428800, array['audio/webm'])   -- 50 MB per file
on conflict (id) do nothing;

create policy "participant uploads own recordings"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'recordings'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    -- the second folder must be a session this participant owns (RLS on sessions limits the lookup)
    and exists (
      select 1 from public.sessions s
      where s.session_id::text = (storage.foldername(name))[2]
        and s.user_id = (select auth.uid())
        and not s.completed
    )
  );

-- Part 2: files and live updates. Run after schema.sql, in the same SQL editor.
insert into storage.buckets(id, name, public) values('assets','assets',false) on conflict(id) do nothing;
drop policy if exists nexsus_assets_read on storage.objects;
drop policy if exists nexsus_assets_write on storage.objects;
create policy nexsus_assets_read on storage.objects for select using (bucket_id = 'assets' and public.lvl_rank(public.my_level()) >= 0);
create policy nexsus_assets_write on storage.objects for insert with check (bucket_id = 'assets' and public.lvl_rank(public.my_level()) >= 1);
do $$ begin
  begin alter publication supabase_realtime add table public.docs; exception when duplicate_object then null; end;
end $$;

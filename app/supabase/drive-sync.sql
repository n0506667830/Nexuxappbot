-- Every deal is kept in Google Drive: its photos, documents, videos and a text file with its details go to the deal's folder ("address, city").
-- Every 5 minutes the database calls the function drive-sync, only when the Drive script's address is in the vault (drive_script_url) and something waits.
-- Market listings are not sent. Files that came from Drive are not sent back. Nothing is ever deleted in Drive. Needs drive-key.sql. Safe to run again.
-- To switch off:  select cron.unschedule('drive-sync');
create extension if not exists pg_net;
create extension if not exists pg_cron;

create table if not exists public.drive_files (deal text not null, asset text not null, name text not null, folder text not null, state text not null default 'sending',
  tries int not null default 1, err text, drive_id text, at timestamptz not null default now(), primary key (deal, asset));
alter table public.drive_files enable row level security;
revoke all on public.drive_files from public, anon, authenticated;
grant select, insert, update, delete on public.drive_files to service_role;

create or replace function public.drive_deal_text(d jsonb) returns text language sql immutable set search_path = '' as $$
  select string_agg(l || ': ' || v, E'\n' order by o) from (values
    (1, 'כתובת', concat_ws(', ', nullif(d->>'address', ''), nullif(d->>'city', ''))), (2, 'מחיר מבוקש', d->>'price'), (3, 'שטח במ״ר', d->>'propSqm'),
    (4, 'חדרים', coalesce(nullif(d->>'rooms', ''), d->>'qRooms')), (5, 'קומה', coalesce(nullif(d->>'floor', ''), d->>'qFloor')), (6, 'שכירות לחודש', d->>'rent'),
    (7, 'מצב', case d->>'cond' when 'standard' then 'סביר' when 'renovated' then 'משופצת' when 'fix' then 'לשיפוץ' end),
    (8, 'מתחם', d->>'compoundName'), (9, 'יזם', d->>'developer'), (10, 'סוכן', d->>'agentName'), (11, 'חסר', array_to_string(public.deal_missing(d), ', ')),
    (12, 'תיאור', d->>'summary'), (13, 'הודעה מקורית', d->>'qText')) x(o, l, v) where coalesce(btrim(v), '') not in ('', '0')
$$;

-- everything a deal should have in Drive
create or replace function public.drive_wanted() returns table(deal text, asset text, name text, folder text, body text) language sql stable set search_path = '' as $$
  with x as (select id, data d, btrim(data->>'address') || ', ' || btrim(data->>'city') folder from public.docs
    where col = 'deals' and coalesce(data->>'status', '') <> 'market' and coalesce(btrim(data->>'address'), '') <> '' and coalesce(btrim(data->>'city'), '') <> ''),
  f as (
    select id, e.v #>> '{}' asset, 'תמונה ' || lpad(e.n::text, 2, '0') name, folder, d from x, jsonb_array_elements(case when jsonb_typeof(d->'photos') = 'array' then d->'photos' else '[]' end) with ordinality e(v, n)
    union all select id, e.v->>'id', 'סרטון ' || e.n || ' - ' || coalesce(e.v->>'name', ''), folder, d from x, jsonb_array_elements(case when jsonb_typeof(d->'videos') = 'array' then d->'videos' else '[]' end) with ordinality e(v, n)
    union all select id, e.v->>'id', 'קובץ - ' || coalesce(e.v->>'name', ''), folder, d from x, jsonb_array_elements(case when jsonb_typeof(d->'qFiles') = 'array' then d->'qFiles' else '[]' end) e(v)
    union all select id, d#>>array['docs', k.k], k.n || coalesce(' - ' || nullif(d#>>array['docs', k.k || '_name'], ''), ''), folder, d from x, (values ('tabu', 'נסח טאבו'), ('condo', 'תשריט בית משותף'), ('lease', 'חוזה שכירות'),
      ('arnona', 'מחזיק ארנונה'), ('permit', 'גרמושקה והיתר בנייה'), ('danger', 'אישור מבנה מסוכן'), ('other', 'מסמך אחר')) k(k, n))
  select distinct on (id, asset) id, asset, name, folder, null::text from f where asset ~ '^[0-9a-f]{32}$' and not coalesce(d->'drvSrc' ? asset, false)
  union all
  select id, 'details:' || md5(t), 'פרטי העסקה ' || to_char(now() at time zone 'Asia/Jerusalem', 'YYYY-MM-DD'), folder, t from (select id, folder, 'מזהה עסקה: ' || id || E'\n' || public.drive_deal_text(d) t from x) z
    where not exists (select 1 from public.drive_files s where s.deal = z.id and s.asset like 'details:%' and s.asset <> 'details:' || md5(z.t) and s.state = 'ok' and s.at > now() - interval '1 day')
$$;
-- what still waits: new, stuck for 15 minutes, or failed (up to 6 tries, half an hour apart)
create or replace function public.drive_waiting() returns table(deal text, asset text, name text, folder text, body text) language sql stable set search_path = '' as $$
  select w.* from public.drive_wanted() w left join public.drive_files s on s.deal = w.deal and s.asset = w.asset
  where s.deal is null or (s.state = 'sending' and s.at < now() - interval '15 minutes' and s.tries < 6) or (s.state = 'error' and s.at < now() - interval '30 minutes' and s.tries < 6)
$$;
create or replace function public.drive_take(lim int) returns table(deal text, asset text, name text, folder text, body text) language sql security definer set search_path = '' as $$
  with w as (select * from public.drive_waiting() order by 1, 2 limit least(greatest(lim, 1), 20)),
  c as (insert into public.drive_files as s (deal, asset, name, folder) select w.deal, w.asset, w.name, w.folder from w
    on conflict (deal, asset) do update set state = 'sending', tries = s.tries + 1, at = now(), name = excluded.name, folder = excluded.folder
      where s.at < now() - interval '14 minutes' returning s.deal, s.asset)
  select w.* from w join c using (deal, asset)
$$;
create or replace function public.drive_mark(p_deal text, p_asset text, p_ok boolean, p_info text) returns void language sql security definer set search_path = '' as $$
  update public.drive_files set state = case when p_ok then 'ok' when p_info in ('too_big', 'no_asset') then 'skip' else 'error' end,
    drive_id = case when p_ok then p_info else drive_id end, err = case when p_ok then null else left(p_info, 200) end, at = now() where deal = p_deal and asset = p_asset
$$;
create or replace function public.drive_sync_ok(k text) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(length(k) > 40 and k = (select decrypted_secret from vault.decrypted_secrets where name = 'drive_sync_key'), false)
$$;
create or replace function public.drive_sync_tick() returns bigint language plpgsql security definer set search_path = '' as $$
declare k text; begin
  if not exists (select 1 from vault.decrypted_secrets where name = 'drive_script_url') or not exists (select 1 from public.drive_waiting()) then return null; end if;
  select decrypted_secret into k from vault.decrypted_secrets where name = 'drive_sync_key';
  return net.http_post(url := 'https://posozujqlvrnhefjpdze.supabase.co/functions/v1/drive-sync', body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-sync-key', k), timeout_milliseconds := 120000);
end $$;
do $$ declare f text; begin
  foreach f in array array['drive_deal_text(jsonb)', 'drive_wanted()', 'drive_waiting()', 'drive_take(int)', 'drive_mark(text,text,boolean,text)', 'drive_sync_ok(text)', 'drive_sync_tick()'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
  end loop;
  grant execute on function public.drive_take(int), public.drive_mark(text, text, boolean, text), public.drive_sync_ok(text), public.drive_wanted(), public.drive_waiting(), public.drive_deal_text(jsonb) to service_role;
  if not exists (select 1 from vault.secrets where name = 'drive_sync_key') then perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'drive_sync_key', 'Database to drive-sync function'); end if;
  perform cron.schedule('drive-sync', '*/5 * * * *', 'select public.drive_sync_tick()');
end $$;

-- NEXSUS Business World on Supabase: one documents table with the same access rules as the Claude artifact.
-- Run once in the Supabase SQL editor (Project > SQL Editor > New query > paste > Run). Safe to run again.

create extension if not exists pgcrypto;

-- every record the app keeps (deals, investors, profiles, private/..., fin/...), addressed by its path
create table if not exists public.docs(
  path text primary key,
  col text not null,
  id text not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by text
);
create index if not exists docs_col_idx on public.docs(col);
alter table public.docs replica identity full;

-- who may use the app, and at what level (the Claude Share menu, in the app)
create table if not exists public.members(
  uid uuid primary key references auth.users(id) on delete cascade,
  app_uid text unique not null,
  email text,
  name text,
  level text not null default 'view' check (level in ('none','view','interact','admin','owner')),
  created_at timestamptz not null default now()
);
create table if not exists public.invites(
  code text primary key,
  email text not null,
  level text not null check (level in ('view','interact','admin')),
  app_uid text,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.settings(key text primary key, value text);
create table if not exists public.rules(pattern text primary key, read text, write text);

-- nadav's id in the existing data, so his deals and profile stay his
insert into public.settings(key,value) values('owner_legacy_uid','u_kqqnr6lr17gCFzSag2krRQ') on conflict(key) do nothing;

-- same 15 rules as the artifact
delete from public.rules;
insert into public.rules(pattern,read,write) values
 ('deals','interact','interact'),('investors','interact','interact'),('public','view','interact'),
 ('profiles','view','admin'),('profiles/{self}',null,'interact'),
 ('private','admin','admin'),('private/{self}','interact','interact'),
 ('fin','admin','admin'),('fin/{self}','interact','interact'),
 ('compounds','interact','interact'),('xsales','interact','admin'),('xsales/{self}','interact','interact'),
 ('news','view','admin'),('changes','interact','interact'),('matches','interact','interact');

create or replace function public.lvl_rank(l text) returns int language sql immutable as $$
  select case l when 'view' then 0 when 'interact' then 1 when 'admin' then 2 when 'owner' then 3 else -1 end $$;

create or replace function public.my_app_uid() returns text language sql stable security definer set search_path=public as $$
  select app_uid from members where uid = auth.uid() $$;

-- visitors who are not signed in, and signed-in people nobody invited, get 'view' (the public storefront only)
create or replace function public.my_level() returns text language sql stable security definer set search_path=public as $$
  select coalesce((select level from members where uid = auth.uid()), 'view') $$;

-- the longest matching rule decides, as in the artifact
create or replace function public.can(p text, op text) returns boolean language plpgsql stable security definer set search_path=public as $$
declare seg text[] := string_to_array(p,'/'); me text := my_app_uid(); r record; rs text[]; need text; best int := -1; ok boolean; v text;
begin
  for r in select * from rules loop
    v := case when op='read' then r.read else r.write end;
    if v is null then continue; end if;
    rs := string_to_array(r.pattern,'/');
    if array_length(rs,1) > array_length(seg,1) then continue; end if;
    ok := true;
    for i in 1..array_length(rs,1) loop
      if rs[i] = '{self}' then
        if me is null or seg[i] is distinct from me then ok := false; exit; end if;
      elsif rs[i] <> seg[i] then ok := false; exit;
      end if;
    end loop;
    if ok and array_length(rs,1) > best then best := array_length(rs,1); need := v; end if;
  end loop;
  return need is not null and lvl_rank(my_level()) >= lvl_rank(need);
end $$;

alter table public.docs enable row level security;
drop policy if exists docs_read on public.docs;
drop policy if exists docs_ins on public.docs;
drop policy if exists docs_upd on public.docs;
drop policy if exists docs_del on public.docs;
create policy docs_read on public.docs for select using (public.can(path,'read'));
create policy docs_ins on public.docs for insert with check (public.can(path,'write') and path = col||'/'||id);
create policy docs_upd on public.docs for update using (public.can(path,'write')) with check (public.can(path,'write') and path = col||'/'||id);
create policy docs_del on public.docs for delete using (public.can(path,'write'));
grant select, insert, update, delete on public.docs to anon, authenticated;

-- shallow merge, like the artifact's update(); {"__delete__":true} removes a field
create or replace function public.doc_merge(p text, patch jsonb) returns void language plpgsql security invoker set search_path=public as $$
declare dels text[] := array(select key from jsonb_each(patch) where value = '{"__delete__":true}'::jsonb);
  clean jsonb := patch - array(select key from jsonb_each(patch) where value = '{"__delete__":true}'::jsonb);
begin
  update docs set data = (data || clean) - dels, updated_at = now(), updated_by = my_app_uid() where path = p;
  if not found then
    insert into docs(path,col,id,data,updated_by) values(p, regexp_replace(p,'/[^/]+$',''), regexp_replace(p,'^.*/',''), clean, my_app_uid());
  end if;
end $$;
grant execute on function public.doc_merge(text,jsonb) to anon, authenticated;

-- members: everyone reads their own row; the owner manages everyone
alter table public.members enable row level security;
alter table public.invites enable row level security;
alter table public.settings enable row level security;
alter table public.rules enable row level security;
drop policy if exists members_self on public.members;
create policy members_self on public.members for select using (uid = auth.uid());
grant select on public.members to authenticated;

create or replace function public.member_names(ids text[]) returns table(app_uid text, name text) language sql stable security definer set search_path=public as $$
  select m.app_uid, m.name from members m where m.app_uid = any(ids) and lvl_rank(my_level()) >= 1 $$;
create or replace function public.list_members() returns setof public.members language plpgsql stable security definer set search_path=public as $$
begin if my_level() <> 'owner' then raise exception 'owner only'; end if; return query select * from members order by created_at; end $$;
create or replace function public.list_invites() returns setof public.invites language plpgsql stable security definer set search_path=public as $$
begin if my_level() <> 'owner' then raise exception 'owner only'; end if; return query select * from invites order by created_at desc; end $$;
create or replace function public.set_member(target text, new_level text, new_name text default null) returns void language plpgsql security definer set search_path=public as $$
begin
  if my_level() <> 'owner' then raise exception 'owner only'; end if;
  if new_level not in ('none','view','interact','admin','owner') then raise exception 'bad level'; end if;
  if target = my_app_uid() and new_level <> 'owner' then raise exception 'cannot demote yourself'; end if;
  update members set level = new_level, name = coalesce(new_name, name) where app_uid = target;
end $$;
create or replace function public.create_invite(inv_email text, inv_level text, inv_app_uid text default null) returns text language plpgsql security definer set search_path=public as $$
declare c text := upper(substr(encode(gen_random_bytes(6),'hex'),1,8));
begin
  if my_level() <> 'owner' then raise exception 'owner only'; end if;
  insert into invites(code,email,level,app_uid) values(c, lower(trim(inv_email)), inv_level, nullif(inv_app_uid,''));
  return c;
end $$;
grant execute on function public.member_names(text[]), public.list_members(), public.list_invites(), public.set_member(text,text,text), public.create_invite(text,text,text), public.my_level(), public.my_app_uid() to authenticated;
grant execute on function public.my_level(), public.can(text,text) to anon, authenticated;

-- a new account gets its level from its invite code; the very first account becomes the owner (nadav)
create or replace function public.on_new_user() returns trigger language plpgsql security definer set search_path=public as $$
declare inv invites; lvl text := 'view'; au text := null; icode text := upper(coalesce(new.raw_user_meta_data->>'invite',''));
begin
  if not exists(select 1 from members where level = 'owner') then
    lvl := 'owner'; au := (select value from settings where key = 'owner_legacy_uid');
  else
    select * into inv from invites i where i.code = icode and i.used_at is null and lower(i.email) = lower(new.email);
    if found then lvl := inv.level; au := inv.app_uid; update invites set used_at = now() where invites.code = inv.code; end if;
  end if;
  insert into members(uid, app_uid, email, name, level)
    values(new.id, coalesce(au, 'u_' || substr(replace(gen_random_uuid()::text,'-',''),1,22)), lower(new.email), coalesce(nullif(new.raw_user_meta_data->>'name',''), split_part(new.email,'@',1)), lvl);
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.on_new_user();
-- Part 2: files and live updates. Run after schema.sql, in the same SQL editor.
insert into storage.buckets(id, name, public) values('assets','assets',false) on conflict(id) do nothing;
drop policy if exists nexsus_assets_read on storage.objects;
drop policy if exists nexsus_assets_write on storage.objects;
create policy nexsus_assets_read on storage.objects for select using (bucket_id = 'assets' and public.lvl_rank(public.my_level()) >= 0);
create policy nexsus_assets_write on storage.objects for insert with check (bucket_id = 'assets' and public.lvl_rank(public.my_level()) >= 1);
do $$ begin
  begin alter publication supabase_realtime add table public.docs; exception when duplicate_object then null; end;
end $$;

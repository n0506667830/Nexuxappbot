-- room_agent(code): the agent shown in a personal room link (#s-<code>).
-- Returns only what the room page needs, for one exact code. Null for an empty or unknown code and for a disconnected agent.
-- Run once in the SQL editor, before the page that calls it is deployed. Safe to run again.
create or replace function public.room_agent(code text)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare r record; b jsonb;
begin
  if code is null or code !~ '^[a-z0-9]{6,32}$' then return null; end if;
  select d.id, d.data into r from public.docs d
   where d.col = 'profiles' and left(d.id, 1) <> '_' and d.data->>'code' = room_agent.code
   order by d.path limit 1;
  if not found then return null; end if;
  select d.data->'ids' into b from public.docs d where d.path = 'profiles/_blocked';
  if jsonb_typeof(b) = 'array' and b ? r.id then return null; end if;
  return jsonb_build_object(
    'name', coalesce(r.data->>'name', ''),
    'phone', coalesce(r.data->>'phone', ''),
    'roomHide', case when jsonb_typeof(r.data->'roomHide') = 'array' then r.data->'roomHide' else '[]'::jsonb end,
    'roomNotes', case when jsonb_typeof(r.data->'roomNotes') = 'object' then r.data->'roomNotes' else '{}'::jsonb end);
end $$;
revoke all on function public.room_agent(text) from public;
grant execute on function public.room_agent(text) to anon, authenticated;

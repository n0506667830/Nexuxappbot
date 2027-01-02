-- What is missing in a deal becomes one task for the deal's agent (docs tasks/auto_<deal id>), shown in the app's own task list and home screen.
-- The task follows the deal: its text shrinks as details arrive, and it closes by itself when nothing is missing, or when the deal is sold, irrelevant or deleted.
-- A task that a person closed stays closed. Market listings get none. Deals entered before the date in deal_task_sync get none.
-- Runs in the database, so deals from the app and from the WhatsApp bot are treated the same. Safe to run again.
-- To switch off:  drop trigger deal_task on public.docs;

create or replace function public.deal_missing(d jsonb) returns text[] language sql immutable set search_path = '' as $$
  select array_remove(array[
    case when coalesce(btrim(d->>'address'), '') = '' or d->>'address' like '%כתובת חסרה%' then 'כתובת' when d->>'address' !~ '[0-9]' then 'מספר בית' end,
    case when coalesce(btrim(d->>'city'), '') = '' then 'עיר' end,
    case when not n.price then 'מחיר מבוקש' end,
    case when not n.sqm then 'שטח הדירה' end,
    case when not n.rooms and n.txt !~ '[0-9]\s*חד(רים|׳|'')' then 'מספר חדרים' end,
    case when coalesce(btrim(d->>'floor'), '') = '' and coalesce(d->>'qFloor', '') in ('', '0') and n.txt !~ 'קומ(ה|ת)\s*ה?([0-9]|קרקע|ראשונה|שנייה|שניה|שלישית|רביעית|חמישית)' then 'קומה' end,
    case when coalesce(d->>'kind', '') <> 'new' and not n.rent then 'שכירות משוערת' end,
    case when jsonb_typeof(d->'photos') is distinct from 'array' or d->'photos' = '[]'::jsonb then 'תמונות' end,
    case when n.need_tabu then 'נסח טאבו' end, case when n.need_condo then 'תשריט בית משותף' end,
    case when n.need_arnona then 'מחזיק ארנונה' end, case when n.need_permit then 'גרמושקה והיתר בנייה' end], null)
  from (select
    coalesce(d->>'price', '') ~ '[1-9]' price, coalesce(d->>'propSqm', '') ~ '[1-9]' sqm, coalesce(d->>'rent', '') ~ '[1-9]' rent,
    coalesce(d->>'rooms', '') ~ '[1-9]' or coalesce(d->>'qRooms', '') ~ '[1-9]' rooms,
    concat_ws(E'\n', d->>'summary', d->>'aSummary', d->>'valueReason', d->>'qText') txt,
    coalesce(d#>>'{docs,tabu}', '') = '' and coalesce(d#>>'{docs,tabu_na}', '') <> 'true' need_tabu,
    coalesce(d#>>'{docs,condo}', '') = '' and coalesce(d#>>'{docs,condo_na}', '') <> 'true' need_condo,
    coalesce(d#>>'{docs,arnona}', '') = '' and coalesce(d#>>'{docs,arnona_na}', '') <> 'true' need_arnona,
    coalesce(d#>>'{docs,permit}', '') = '' and coalesce(d#>>'{docs,permit_na}', '') <> 'true' need_permit) n
$$;

create or replace function public.deal_task_sync() returns trigger language plpgsql security definer set search_path = '' as $$
declare since constant bigint := (extract(epoch from timestamptz '2027-01-02 18:00+00') * 1000)::bigint;
  d jsonb; t jsonb; p text; miss text[]; what text; ms bigint := (extract(epoch from now()) * 1000)::bigint; entry jsonb; who text;
begin
  if tg_op = 'DELETE' then d := old.data; p := 'tasks/auto_' || old.id; else d := new.data; p := 'tasks/auto_' || new.id; end if;
  select data into t from public.docs where path = p for update;
  if tg_op = 'DELETE' or coalesce(d->>'flow', '') in ('sold', 'irrelevant') or coalesce(d->>'soldPrice', '') ~ '[1-9]' or d->>'status' = 'market' then miss := '{}';
  else miss := public.deal_missing(d); end if;
  who := coalesce(d->>'ownerId', '');
  if t is null then
    if cardinality(miss) = 0 or who = '' or coalesce(d->>'createdAt', '') !~ '^[0-9]{13}$' or (d->>'createdAt')::bigint < since then return null; end if;
  elsif t->>'status' = 'done' and (coalesce(t->>'autoClosed', '') <> 'true' or cardinality(miss) = 0) then return null;
  end if;
  what := 'להשלים בעסקה: ' || array_to_string(miss, ', ') || '.';
  entry := jsonb_build_object('by', 'auto', 'byName', 'המערכת', 'at', ms);
  if t is null then
    insert into public.docs(path, col, id, data, updated_at, updated_by) values (p, 'tasks', substr(p, 7), jsonb_build_object(
      'ref', jsonb_build_object('t', 'deal', 'id', new.id, 'title', 'עסקה · ' || concat_ws(', ', nullif(btrim(d->>'address'), ''), nullif(btrim(d->>'city'), ''))),
      'who', who, 'whoName', coalesce((select data->>'name' from public.docs where path = 'profiles/' || who), d->>'agentName', ''),
      'what', what, 'due', to_char((now() at time zone 'Asia/Jerusalem') + interval '3 days', 'YYYY-MM-DD'),
      'ret', 'ממלאים בתוך העסקה. המשימה נסגרת לבד כשהכול הושלם. מסמך שלא צריך מסמנים "לא רלוונטי"',
      'status', 'open', 'by', 'auto', 'byName', 'המערכת', 'auto', true, 'at', ms, 'updatedAt', ms, 'log', jsonb_build_array(entry || '{"a":"open"}')), now(), 'auto-task');
  elsif cardinality(miss) = 0 then
    update public.docs set data = t || jsonb_build_object('status', 'done', 'autoClosed', true, 'updatedAt', ms, 'log', coalesce(t->'log', '[]') || (entry || '{"a":"done"}')), updated_at = now(), updated_by = 'auto-task' where path = p;
  elsif t->>'status' = 'done' then
    update public.docs set data = (t - 'autoClosed') || jsonb_build_object('status', 'open', 'what', what, 'who', who, 'updatedAt', ms, 'log', coalesce(t->'log', '[]') || (entry || '{"a":"open"}')), updated_at = now(), updated_by = 'auto-task' where path = p;
  elsif t->>'what' is distinct from what or (who <> '' and who is distinct from t->>'who') then
    update public.docs set data = t || jsonb_build_object('what', what, 'who', who, 'whoName', coalesce((select data->>'name' from public.docs where path = 'profiles/' || who), t->>'whoName'), 'updatedAt', ms), updated_at = now(), updated_by = 'auto-task' where path = p;
  end if;
  return null;
exception when others then raise warning 'deal_task_sync: %', sqlerrm; return null; -- a task must never stop a deal from being saved
end $$;
revoke all on function public.deal_task_sync() from public, anon, authenticated;
create or replace trigger deal_task after insert or update on public.docs for each row when (new.col = 'deals') execute function public.deal_task_sync();
create or replace trigger deal_task_del after delete on public.docs for each row when (old.col = 'deals') execute function public.deal_task_sync();

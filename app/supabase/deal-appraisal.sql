-- The office's AI appraiser: an internal appraisal on every deal, with the documents it asks the agent for.
-- It writes one field, aiAppraisal, and never touches prices or plans. Server side only (service role), never for the app's users.
-- Safe to run again. share_get here replaces the one in share-get-plans.sql (same function, one more hidden field).

-- fingerprint of what the appraisal relies on: it changes when the flat's details, the comparable sales or the uploaded documents change
create or replace function public.appraisal_sig(d jsonb) returns text language sql immutable set search_path = '' as $$
  select md5(coalesce((select jsonb_object_agg(k, d->k order by k)::text from unnest(array['price','propSqm','rooms','qRooms','floor','qFloor','city','address','cond','split','kind','comps',
    'compoundName','developer','stage','newValue','addSqm','balconySqm','gardenSqm','attParking','attStorage','attRoof','docs']) k where d ? k), ''))
$$;

-- deals never appraised, or changed since. Waits while the Tax Authority pull is pending (up to a day). No names, phones or client data
create or replace function public.appraisal_queue(lim int default 10) returns table(id text, sig text, deal jsonb) language sql stable set search_path = '' as $$
  select x.id, public.appraisal_sig(x.data),
    (select jsonb_object_agg(k, x.data->k) from unnest(array['address','city','status','kind','assetType','price','propSqm','rooms','qRooms','floor','qFloor','cond','split','rent','market','comps','compsAt',
      'compoundName','developer','stage','newValue','addSqm','balconySqm','gardenSqm','attParking','attStorage','attRoof']) k where x.data ? k)
    || jsonb_build_object('docKinds', (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(case when jsonb_typeof(x.data->'docs') = 'object' then x.data->'docs' else '{}'::jsonb end) k))
  from public.docs x
  where x.col = 'deals' and coalesce(x.data->>'address', '') <> '' and coalesce((x.data->>'soldPrice')::numeric, 0) = 0
    and (not x.data ? 'compsReq' or x.updated_at < now() - interval '1 day')
    and public.appraisal_sig(x.data) is distinct from x.data#>>'{aiAppraisal,sig}'
  order by x.updated_at desc limit least(greatest(lim, 1), 50)
$$;

-- a: {value, low, high, pps, sqm, n, conf: high|mid|low, newValue, docs: [{k, why}], notes: [text]}. value 0 = no value yet, only the document request.
-- s: the sig the queue gave. If the deal changed meanwhile nothing is written and the answer is false; the deal stays in the queue
create or replace function public.appraisal_put(deal text, s text, a jsonb) returns boolean language plpgsql set search_path = '' as $$
declare v numeric := coalesce((a->>'value')::numeric, 0); lo numeric := coalesce((a->>'low')::numeric, 0); hi numeric := coalesce((a->>'high')::numeric, 0); nt jsonb; dc jsonb;
begin
  if v < 0 or v > 100000000 or (v > 0 and not (lo > 0 and lo <= v and v <= hi)) then raise exception 'bad value'; end if;
  if coalesce(a->>'conf', '') not in ('high', 'mid', 'low') then raise exception 'bad conf'; end if;
  select jsonb_agg(left(btrim(t), 400) order by i) into nt from (select t, i from jsonb_array_elements_text(coalesce(a->'notes', '[]'::jsonb)) with ordinality u(t, i) where btrim(t) <> '' order by i limit 8) q;
  select jsonb_agg(jsonb_build_object('k', left(btrim(e->>'k'), 60), 'why', left(btrim(coalesce(e->>'why', '')), 160)) order by i) into dc
    from (select e, i from jsonb_array_elements(coalesce(a->'docs', '[]'::jsonb)) with ordinality u(e, i) where btrim(coalesce(e->>'k', '')) <> '' order by i limit 10) q;
  if nt is null then raise exception 'no notes'; end if;
  update public.docs d set data = jsonb_set(d.data, '{aiAppraisal}', jsonb_build_object('at', (extract(epoch from now()) * 1000)::bigint, 'by', 'appraiser', 'sig', s,
      'value', v, 'low', lo, 'high', hi, 'pps', coalesce((a->>'pps')::numeric, 0), 'sqm', coalesce((a->>'sqm')::numeric, 0), 'n', coalesce((a->>'n')::int, 0),
      'conf', a->>'conf', 'newValue', coalesce((a->>'newValue')::numeric, 0), 'docs', coalesce(dc, '[]'::jsonb), 'notes', nt)), updated_at = now()
  where d.path = 'deals/' || deal and public.appraisal_sig(d.data) = s;
  return found;
end $$;

revoke all on function public.appraisal_sig(jsonb), public.appraisal_queue(int), public.appraisal_put(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.appraisal_sig(jsonb), public.appraisal_queue(int), public.appraisal_put(text, text, jsonb) to service_role;

-- the client page never gets the internal appraisal
create or replace function public.share_get(tok text)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public'
as $function$
declare s jsonb; d jsonb;
begin
  if tok !~ '^[a-z0-9]{20,64}$' then return null; end if;
  select data into s from docs where path='shares/'||tok;
  if s is null or coalesce((s->>'off')::boolean,false) then return null; end if;
  select data into d from docs where path='deals/'||(s->>'dealId');
  if d is null then return null; end if;
  if jsonb_typeof(s->'ver')='object' then d := d || ((s->'ver') - array['ownerId','photos','docs','videos','id']); end if;
  d := d - array['agentName','agentPhone','agreeNote','ownerId','marketLink','approved','flowLog','soldPrice','buyerInv','coopName','coopPhone','coopFee',
                 'qText','qPhone','qFiles','compsReq','compsOff','groupName','reviewBy','reviewNote','visibility',
                 'sxPlans','sxMainN','autoPlan','aiReview','aiAppraisal','drvDocs','drvSrc'];
  if jsonb_typeof(d->'hotRec')='object' then d := jsonb_set(d,'{hotRec}',(d->'hotRec') - 'by'); end if;
  return jsonb_build_object('deal', d || jsonb_build_object('id', s->>'dealId'), 'agent', coalesce(s->'agent','{}'::jsonb), 'at', s->'at');
end $function$;

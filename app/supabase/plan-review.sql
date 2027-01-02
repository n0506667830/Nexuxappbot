-- Notes of the office's AI appraiser on automatic business plans. Comments only: the functions write one field, aiReview.
-- For the server side only (service role), never for the app's users. Run at release, after share-get-plans.sql.

-- fingerprint of what the appraiser checks: it changes when the plan, the comparable sales or the flat's details change
create or replace function public.plan_sig(d jsonb) returns text language sql immutable set search_path = '' as $$
  select md5(coalesce(jsonb_object_agg(k, d->k order by k)::text, '')) from unnest(array['price','propSqm','rooms','floor','city','address','cond','rent','reno','broker','lawyer','advisor','other',
    'taxKind','ltv','rate','term','sLoan','sRate','sTerm','s1p','s1m','s2p','s2m','s3p','s3m','comps','sxPlans']) k where d ? k
$$;

-- deals whose automatic plan was never reviewed, or changed since. Waits while the Tax Authority pull is still pending (up to a day)
create or replace function public.plan_review_queue(lim int default 10) returns table(id text, sig text, deal jsonb) language sql stable set search_path = '' as $$
  select x.id, public.plan_sig(x.data), x.data - array['ownerId','agentName','agentPhone','qPhone','qText','qFiles','coopName','coopPhone','buyerInv','photos','docs','videos']
  from public.docs x
  where x.col = 'deals' and jsonb_typeof(x.data->'autoPlan') = 'object'
    and (not x.data ? 'compsReq' or x.updated_at < now() - interval '1 day')
    and public.plan_sig(x.data) is distinct from x.data#>>'{aiReview,sig}'
  order by x.updated_at desc limit least(greatest(lim, 1), 50)
$$;

-- s: the sig the queue gave. If the plan changed meanwhile nothing is written and the answer is false; the deal stays in the queue
create or replace function public.plan_review_put(deal text, s text, notes text[]) returns boolean language plpgsql set search_path = '' as $$
declare n jsonb;
begin
  select jsonb_agg(left(btrim(t), 400) order by i) into n from (select t, i from unnest(notes) with ordinality u(t, i) where btrim(coalesce(t, '')) <> '' order by i limit 8) q;
  if n is null then raise exception 'no notes'; end if;
  update public.docs d set data = jsonb_set(d.data, '{aiReview}', jsonb_build_object('at', (extract(epoch from now()) * 1000)::bigint, 'by', 'appraiser', 'sig', s, 'notes', n)), updated_at = now()
  where d.path = 'deals/' || deal and jsonb_typeof(d.data->'autoPlan') = 'object' and public.plan_sig(d.data) = s;
  return found;
end $$;

revoke all on function public.plan_sig(jsonb), public.plan_review_queue(int), public.plan_review_put(text, text, text[]) from public, anon, authenticated;
grant execute on function public.plan_sig(jsonb), public.plan_review_queue(int), public.plan_review_put(text, text, text[]) to service_role;

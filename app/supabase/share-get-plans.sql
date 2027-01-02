-- Client page: also keep the team's working data out of the shared deal
-- (other plans, automatic-plan marks, the AI appraiser's notes). Run before the simple view is released.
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
                 'sxPlans','sxMainN','autoPlan','aiReview','aiAppraisal','apprReq','drvDocs','drvSrc'];
  if jsonb_typeof(d->'hotRec')='object' then d := jsonb_set(d,'{hotRec}',(d->'hotRec') - 'by'); end if;
  return jsonb_build_object('deal', d || jsonb_build_object('id', s->>'dealId'), 'agent', coalesce(s->'agent','{}'::jsonb), 'at', s->'at');
end $function$;

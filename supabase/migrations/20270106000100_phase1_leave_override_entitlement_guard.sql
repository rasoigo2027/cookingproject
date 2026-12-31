begin;

create or replace function public.override_cook_leave(
  p_leave_id uuid,
  p_actor uuid,
  p_reason text,
  p_capacity_snapshot jsonb
)
returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare
  request public.cook_leave_requests%rowtype;
  preview jsonb;
  shortage_found boolean := false;
  allocation record;
  item record;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Leave changes require read committed isolation';
  end if;
  if p_actor is null or p_reason is null or char_length(btrim(p_reason)) < 10
    or char_length(p_reason)>500 or jsonb_typeof(p_capacity_snapshot) is distinct from 'object'
  then raise exception 'Provide an authorized admin, a documented reason and the affected capacity';
  end if;
  if not exists(select 1 from auth.users where id=p_actor) then
    raise exception 'Admin actor not found';
  end if;
  select * into request from public.cook_leave_requests where id=p_leave_id;
  if not found then raise exception 'Leave request not found'; end if;
  perform 1 from public.cook_profiles where id=request.cook_id for update;
  perform 1 from public.cook_leave_requests
    where request_group_id=request.request_group_id order by id for update;
  if exists(select 1 from public.cook_leave_requests
    where request_group_id=request.request_group_id and status<> 'pending')
  then raise exception 'Only a pending leave request can be overridden';
  end if;

  preview := public.preview_cook_leave(p_leave_id);
  if jsonb_array_length(preview->'conflicts') > 0 then
    insert into public.cook_leave_audit(leave_id,actor_id,action,note,details)
      values(p_leave_id,p_actor,'override_blocked',btrim(p_reason),
        preview || jsonb_build_object('capacity_snapshot',p_capacity_snapshot,
          'block_reason','confirmed_booking_or_assignment_conflict'));
    return jsonb_build_object('saved',false,'preview',preview,
      'reason','Confirmed booking or assignment conflicts cannot be overridden');
  end if;

  select exists(
    select 1 from jsonb_array_elements(preview->'impact') row
    where (row->>'shortage_after')::numeric>0
  ) into shortage_found;
  if not shortage_found then
    insert into public.cook_leave_audit(leave_id,actor_id,action,note,details)
      values(p_leave_id,p_actor,'override_blocked',btrim(p_reason),
        preview || jsonb_build_object('capacity_snapshot',p_capacity_snapshot,
          'block_reason','no_capacity_shortage'));
    return jsonb_build_object('saved',false,'preview',preview,
      'reason','No capacity shortage is present to override');
  end if;
  if exists(
    select 1 from jsonb_array_elements(preview->'entitlement') allocation
    where (allocation->>'days')::numeric<=0
  ) then
    insert into public.cook_leave_audit(leave_id,actor_id,action,note,details)
      values(p_leave_id,p_actor,'override_blocked',btrim(p_reason),
        preview || jsonb_build_object('capacity_snapshot',p_capacity_snapshot,
          'block_reason','invalid_leave_entitlement'));
    return jsonb_build_object('saved',false,'preview',preview,
      'reason','Leave entitlement could not be classified; no override was applied');
  end if;

  for allocation in select value from jsonb_array_elements(preview->'entitlement') loop
    update public.cook_leave_requests set leave_days=(allocation->>'days')::numeric,
      paid_days=(allocation->>'paid')::numeric,unpaid_days=(allocation->>'unpaid')::numeric,
      entitlement_status='classified' where id=(allocation->>'id')::uuid;
  end loop;
  update public.cook_leave_requests set status='approved',reviewed_by=p_actor,
    reviewed_at=clock_timestamp(),
    review_note='Capacity shortage override: '||btrim(p_reason)
    where request_group_id=request.request_group_id;
  for item in select * from public.cook_leave_requests where request_group_id=request.request_group_id loop
    insert into public.cook_leave_audit(leave_id,actor_id,action,note,details)
      values(item.id,p_actor,'capacity_override_approved',btrim(p_reason),
        preview || jsonb_build_object('capacity_snapshot',p_capacity_snapshot,
          'paid',item.paid_days,'unpaid',item.unpaid_days,'days',item.leave_days));
  end loop;
  return jsonb_build_object('saved',true,'preview',preview);
end;
$$;

revoke all on function public.override_cook_leave(uuid,uuid,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.override_cook_leave(uuid,uuid,text,jsonb)
  to service_role;

commit;

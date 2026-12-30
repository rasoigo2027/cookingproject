begin;

create table public.financial_approval_control (
  id boolean primary key default true check (id),
  status text not null default 'NOT_APPROVED'
    check (status in ('NOT_APPROVED', 'APPROVED', 'REVOKED')),
  effective_at timestamptz,
  revision integer not null default 0 check (revision >= 0),
  check (status <> 'APPROVED' or effective_at is not null)
);

insert into public.financial_approval_control (id) values (true);

create table public.financial_approval_events (
  id bigint generated always as identity primary key,
  event_type text not null check (event_type in (
    'approval_granted', 'approval_revoked', 'collection_verification_blocked',
    'collection_verification_permitted', 'payout_blocked', 'payout_permitted',
    'payout_percentage_changed', 'approval_change_denied'
  )),
  request_id uuid,
  actor_id uuid not null references auth.users(id) on delete restrict,
  target_id uuid,
  reason text not null check (char_length(btrim(reason)) between 1 and 500),
  approver_identity text,
  approval_reference text,
  effective_at timestamptz,
  expected_revision integer,
  previous_value numeric,
  new_value numeric,
  created_at timestamptz not null default clock_timestamp()
);

create unique index financial_approval_change_request_key
  on public.financial_approval_events (request_id)
  where event_type in ('approval_granted', 'approval_revoked');

alter table public.financial_approval_control enable row level security;
alter table public.financial_approval_events enable row level security;
revoke all on public.financial_approval_control, public.financial_approval_events
  from public, anon, authenticated, service_role;
grant select on public.financial_approval_control, public.financial_approval_events to service_role;
revoke insert, update, delete on public.cook_payouts from service_role;

create trigger financial_approval_events_immutable before update or delete
on public.financial_approval_events for each row
execute function public.reject_occurrence_assignment_event_changes();

create function public.admin_change_financial_approval(
  p_request_id uuid, p_action text, p_expected_revision integer,
  p_effective_at timestamptz, p_approver_identity text, p_reference text,
  p_reason text, p_actor uuid
)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  control public.financial_approval_control%rowtype;
  existing public.financial_approval_events%rowtype;
  event_name text;
begin
  if p_request_id is null or p_action is null or p_action not in ('approve', 'revoke')
    or p_expected_revision is null or p_expected_revision < 0
    or p_actor is null or not exists (select 1 from auth.users where id = p_actor)
    or p_reason is null or char_length(btrim(p_reason)) not between 10 and 500
    or (p_action = 'approve' and (
      p_effective_at is null or p_approver_identity is null
      or char_length(btrim(p_approver_identity)) not between 2 and 200
      or p_reference is null or char_length(btrim(p_reference)) not between 2 and 200
    ))
    or (p_action = 'revoke' and (
      p_effective_at is not null or p_approver_identity is not null or p_reference is not null
    ))
  then raise exception 'Invalid approval details'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 0));
  event_name := case when p_action = 'approve' then 'approval_granted' else 'approval_revoked' end;
  select * into existing from public.financial_approval_events
    where request_id = p_request_id and event_type in ('approval_granted', 'approval_revoked');
  if found then
    if existing.event_type is distinct from event_name or existing.actor_id is distinct from p_actor
      or existing.reason is distinct from btrim(p_reason)
      or existing.approver_identity is distinct from nullif(btrim(p_approver_identity), '')
      or existing.approval_reference is distinct from nullif(btrim(p_reference), '')
      or existing.effective_at is distinct from p_effective_at
      or existing.expected_revision is distinct from p_expected_revision
    then raise exception 'Request ID already used for a different approval change'; end if;
    return 'recorded';
  end if;

  select * into strict control from public.financial_approval_control where id for update;
  if control.revision <> p_expected_revision then
    raise exception 'Financial approval changed; refresh and try again';
  end if;
  if p_action = 'approve' and control.status = 'APPROVED' then
    raise exception 'Financial approval is already recorded';
  end if;
  if p_action = 'revoke' and control.status <> 'APPROVED' then
    raise exception 'There is no approval to revoke';
  end if;
  update public.financial_approval_control
    set status = case when p_action = 'approve' then 'APPROVED' else 'REVOKED' end,
        effective_at = case when p_action = 'approve' then p_effective_at else control.effective_at end,
        revision = revision + 1
    where id;
  insert into public.financial_approval_events
    (event_type, request_id, actor_id, reason, approver_identity, approval_reference, effective_at, expected_revision)
  values (event_name, p_request_id, p_actor, btrim(p_reason),
    nullif(btrim(p_approver_identity), ''), nullif(btrim(p_reference), ''), p_effective_at, p_expected_revision);
  return 'recorded';
end;
$$;
revoke all on function public.admin_change_financial_approval(uuid,text,integer,timestamptz,text,text,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_change_financial_approval(uuid,text,integer,timestamptz,text,text,text,uuid)
  to service_role;

create function public.admin_record_financial_approval_denial(p_actor uuid)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if p_actor is null or not exists (select 1 from auth.users where id = p_actor) then
    raise exception 'An authenticated actor is required';
  end if;
  insert into public.financial_approval_events (event_type, actor_id, reason)
  values ('approval_change_denied', p_actor, 'Actor is not an authorized financial approver');
end;
$$;
revoke all on function public.admin_record_financial_approval_denial(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_record_financial_approval_denial(uuid) to service_role;

create function public.admin_financial_approval_status()
returns table (status text, effective_at timestamptz, revision integer, active boolean)
language sql stable security definer set search_path = ''
as $$
  select c.status, c.effective_at, c.revision,
    c.status = 'APPROVED' and c.effective_at <= statement_timestamp()
  from public.financial_approval_control c where c.id;
$$;
revoke all on function public.admin_financial_approval_status()
  from public, anon, authenticated, service_role;
grant execute on function public.admin_financial_approval_status() to service_role;

create function public.admin_financial_approval_history()
returns table (
  id bigint, event_type text, actor_id uuid, target_id uuid, reason text,
  approver_identity text, approval_reference text, effective_at timestamptz,
  previous_value numeric, new_value numeric, created_at timestamptz
)
language sql stable security definer set search_path = ''
as $$
  select e.id, e.event_type, e.actor_id, e.target_id, e.reason, e.approver_identity,
    e.approval_reference, e.effective_at, e.previous_value, e.new_value, e.created_at
  from public.financial_approval_events e order by e.id desc;
$$;
revoke all on function public.admin_financial_approval_history()
  from public, anon, authenticated, service_role;
grant execute on function public.admin_financial_approval_history() to service_role;

alter function public.admin_review_manual_customer_collection(uuid,uuid,text,bigint,text,text,boolean,boolean,uuid)
  rename to admin_review_manual_customer_collection_without_approval;
revoke all on function public.admin_review_manual_customer_collection_without_approval(uuid,uuid,text,bigint,text,text,boolean,boolean,uuid)
  from public, anon, authenticated, service_role;

create function public.admin_review_manual_customer_collection(
  p_request_id uuid, p_collection_id uuid, p_action text, p_amount_paise bigint,
  p_refund_reference text, p_reason text, p_bank_review_attested boolean,
  p_post_payout_reviewed boolean, p_actor uuid
)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  control public.financial_approval_control%rowtype;
  result text;
begin
  if p_action is distinct from 'verified' then
    return public.admin_review_manual_customer_collection_without_approval(
      p_request_id, p_collection_id, p_action, p_amount_paise, p_refund_reference,
      p_reason, p_bank_review_attested, p_post_payout_reviewed, p_actor);
  end if;
  if p_request_id is null or p_collection_id is null or p_actor is null
    or not exists (select 1 from auth.users where id = p_actor)
    or p_reason is null or char_length(btrim(p_reason)) not between 10 and 500
    or p_bank_review_attested is distinct from true
    or p_amount_paise is not null or p_refund_reference is not null
  then raise exception 'Invalid review details'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 0));
  if exists (select 1 from public.manual_customer_collection_events
    where request_id = p_request_id and event_type = 'verified') then
    return public.admin_review_manual_customer_collection_without_approval(
      p_request_id, p_collection_id, p_action, p_amount_paise, p_refund_reference,
      p_reason, p_bank_review_attested, p_post_payout_reviewed, p_actor);
  end if;
  select * into strict control from public.financial_approval_control where id for share;
  if control.status <> 'APPROVED' or control.effective_at > clock_timestamp() then
    raise log 'Financial approval blocked collection verification: actor %, request %', p_actor, p_request_id;
    insert into public.financial_approval_events (event_type, request_id, actor_id, target_id, reason)
    values ('collection_verification_blocked', p_request_id, p_actor, p_collection_id,
      'Financial approval is not active');
    return 'approval_required';
  end if;
  result := public.admin_review_manual_customer_collection_without_approval(
    p_request_id, p_collection_id, p_action, p_amount_paise, p_refund_reference,
    p_reason, p_bank_review_attested, p_post_payout_reviewed, p_actor);
  insert into public.financial_approval_events (event_type, request_id, actor_id, target_id, reason)
  values ('collection_verification_permitted', p_request_id, p_actor, p_collection_id, btrim(p_reason));
  return result;
end;
$$;
revoke all on function public.admin_review_manual_customer_collection(uuid,uuid,text,bigint,text,text,boolean,boolean,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_review_manual_customer_collection(uuid,uuid,text,bigint,text,text,boolean,boolean,uuid)
  to service_role;

alter function public.record_confirmed_cook_payout_for_visits(uuid,numeric,text,text,uuid,uuid[],boolean)
  rename to record_confirmed_cook_payout_without_approval;
revoke all on function public.record_confirmed_cook_payout_without_approval(uuid,numeric,text,text,uuid,uuid[],boolean)
  from public, anon, authenticated, service_role;

create function public.record_confirmed_cook_payout_for_visits(
  p_cook_id uuid, p_amount numeric, p_period_label text, p_reference_note text,
  p_recorded_by uuid, p_visit_ids uuid[], p_transfer_confirmed boolean
)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  control public.financial_approval_control%rowtype;
  payout_id uuid;
begin
  if p_recorded_by is null or not exists (select 1 from auth.users where id = p_recorded_by)
    or p_transfer_confirmed is distinct from true or p_reference_note is null
    or char_length(btrim(p_reference_note)) not between 1 and 500
  then raise exception 'Transfer confirmation and evidence are required'; end if;
  select * into strict control from public.financial_approval_control where id for share;
  if control.status <> 'APPROVED' or control.effective_at > clock_timestamp() then
    raise log 'Financial approval blocked payout recording: actor %, cook %', p_recorded_by, p_cook_id;
    insert into public.financial_approval_events (event_type, actor_id, target_id, reason)
    values ('payout_blocked', p_recorded_by, p_cook_id, 'Financial approval is not active');
    return null;
  end if;
  payout_id := public.record_confirmed_cook_payout_without_approval(
    p_cook_id, p_amount, p_period_label, p_reference_note, p_recorded_by, p_visit_ids, p_transfer_confirmed);
  insert into public.financial_approval_events (event_type, actor_id, target_id, reason)
  values ('payout_permitted', p_recorded_by, payout_id, btrim(p_reference_note));
  return payout_id;
end;
$$;
revoke all on function public.record_confirmed_cook_payout_for_visits(uuid,numeric,text,text,uuid,uuid[],boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.record_confirmed_cook_payout_for_visits(uuid,numeric,text,text,uuid,uuid[],boolean)
  to service_role;

create function public.audit_cook_payout_percentage_change()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.updated_by is null then raise exception 'An actor is required for payout settings'; end if;
  insert into public.financial_approval_events (event_type, actor_id, reason, previous_value, new_value)
  values ('payout_percentage_changed', new.updated_by, 'Cook payout percentage updated',
    old.numeric_value, new.numeric_value);
  return new;
end;
$$;
revoke all on function public.audit_cook_payout_percentage_change() from public, anon, authenticated, service_role;
create trigger audit_cook_payout_percentage_change after update on public.platform_settings
for each row when (new.key = 'cook_payout_percentage')
execute function public.audit_cook_payout_percentage_change();

commit;

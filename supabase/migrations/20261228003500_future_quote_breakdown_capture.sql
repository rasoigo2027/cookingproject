begin;

create table public.quote_breakdown_capture_policy (
  id boolean primary key default true check (id),
  starts_at timestamptz not null
);
insert into public.quote_breakdown_capture_policy (id, starts_at) values (true, clock_timestamp());
alter table public.quote_breakdown_capture_policy enable row level security;
revoke all on public.quote_breakdown_capture_policy from public, anon, authenticated, service_role;
create trigger quote_breakdown_capture_policy_immutable before update or delete
on public.quote_breakdown_capture_policy for each row
execute function public.reject_occurrence_assignment_event_changes();

create table public.quote_breakdown_observations (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  booking_id uuid not null references public.booking_quotes(booking_id) on delete restrict,
  claimed_tax_paise bigint not null check (claimed_tax_paise between 0 and 1000000000000),
  claimed_discount_paise bigint not null check (claimed_discount_paise between 0 and 1000000000000),
  claimed_rasoigo_subsidy_paise bigint not null check (
    claimed_rasoigo_subsidy_paise between 0 and claimed_discount_paise
  ),
  source_note text not null check (char_length(btrim(source_note)) between 10 and 500),
  verification_status text not null default 'unverified' check (verification_status = 'unverified'),
  actor_id uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp()
);
alter table public.quote_breakdown_observations enable row level security;
revoke all on public.quote_breakdown_observations from public, anon, authenticated, service_role;
grant select on public.quote_breakdown_observations to service_role;
create trigger quote_breakdown_observations_immutable before update or delete
on public.quote_breakdown_observations for each row
execute function public.reject_occurrence_assignment_event_changes();

create function public.admin_record_quote_breakdown_observation(
  p_request_id uuid, p_booking_id uuid, p_tax_paise bigint, p_discount_paise bigint,
  p_subsidy_paise bigint, p_source_note text, p_actor uuid
)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  quote public.booking_quotes%rowtype;
  booking public.customer_bookings%rowtype;
  existing public.quote_breakdown_observations%rowtype;
  result_id uuid;
begin
  if p_request_id is null or p_booking_id is null or p_actor is null
    or not exists (select 1 from auth.users where id = p_actor)
    or p_tax_paise is null or p_tax_paise not between 0 and 1000000000000
    or p_discount_paise is null or p_discount_paise not between 0 and 1000000000000
    or p_subsidy_paise is null or p_subsidy_paise not between 0 and p_discount_paise
    or p_source_note is null or char_length(btrim(p_source_note)) not between 10 and 500
  then raise exception 'Invalid breakdown observation'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 0));
  select * into existing from public.quote_breakdown_observations where request_id = p_request_id;
  if found then
    if existing.booking_id is distinct from p_booking_id or existing.claimed_tax_paise is distinct from p_tax_paise
      or existing.claimed_discount_paise is distinct from p_discount_paise
      or existing.claimed_rasoigo_subsidy_paise is distinct from p_subsidy_paise
      or existing.source_note is distinct from btrim(p_source_note) or existing.actor_id is distinct from p_actor
    then raise exception 'Request ID already used for a different breakdown'; end if;
    return existing.id;
  end if;
  select * into booking from public.customer_bookings where id = p_booking_id for update;
  select * into quote from public.booking_quotes where booking_id = p_booking_id;
  if not found or booking.id is null or booking.schedule_type <> 'one_time'
    or quote.frequency <> 'one_time' or quote.customer_id is distinct from booking.customer_id
    or quote.confirmed_at < (select starts_at from public.quote_breakdown_capture_policy where id)
  then raise exception 'A future one-time quote is required'; end if;
  insert into public.quote_breakdown_observations (
    request_id, booking_id, claimed_tax_paise, claimed_discount_paise,
    claimed_rasoigo_subsidy_paise, source_note, actor_id
  ) values (p_request_id, booking.id, p_tax_paise, p_discount_paise, p_subsidy_paise, btrim(p_source_note), p_actor)
  returning id into result_id;
  return result_id;
end;
$$;
revoke all on function public.admin_record_quote_breakdown_observation(uuid,uuid,bigint,bigint,bigint,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_record_quote_breakdown_observation(uuid,uuid,bigint,bigint,bigint,text,uuid)
  to service_role;

create function public.admin_quote_breakdown_observations()
returns table (
  id uuid, booking_id uuid, quoted_total_paise bigint, claimed_tax_paise bigint,
  claimed_discount_paise bigint, claimed_rasoigo_subsidy_paise bigint,
  source_note text, actor_id uuid, created_at timestamptz
)
language sql stable security definer set search_path = ''
as $$
  select o.id, o.booking_id, q.total::bigint * 100, o.claimed_tax_paise,
    o.claimed_discount_paise, o.claimed_rasoigo_subsidy_paise, o.source_note, o.actor_id, o.created_at
  from public.quote_breakdown_observations o
  join public.booking_quotes q on q.booking_id = o.booking_id
  order by o.created_at desc, o.id;
$$;
revoke all on function public.admin_quote_breakdown_observations()
  from public, anon, authenticated, service_role;
grant execute on function public.admin_quote_breakdown_observations() to service_role;

commit;

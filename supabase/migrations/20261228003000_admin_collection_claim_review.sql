begin;

create function public.admin_pending_customer_collection_claims()
returns table (
  id uuid, booking_id uuid, customer_id uuid, provider text, provider_event_id text,
  provider_transaction_id text, claimed_status text, amount_paise bigint, recorded_at timestamptz
)
language sql stable security definer set search_path = ''
as $$
  select c.id, c.booking_id, c.customer_id, c.provider, c.provider_event_id,
    c.provider_transaction_id, c.claimed_status, c.amount_paise, c.recorded_at
  from public.customer_financial_event_claims c
  where c.event_type = 'collection' and c.verification_status = 'unverified'
  order by c.recorded_at desc, c.id;
$$;
revoke all on function public.admin_pending_customer_collection_claims()
  from public, anon, authenticated, service_role;
grant execute on function public.admin_pending_customer_collection_claims() to service_role;

commit;

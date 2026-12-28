begin;

create function public.require_manual_collection_payout_review()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if new.event_type in ('refund', 'reversed') and new.post_payout_reviewed is not true then
    raise exception 'A post-payout review is required';
  end if;
  return new;
end;
$$;
revoke all on function public.require_manual_collection_payout_review()
  from public, anon, authenticated, service_role;
create trigger require_manual_collection_payout_review
before insert on public.manual_customer_collection_events
for each row execute function public.require_manual_collection_payout_review();

commit;

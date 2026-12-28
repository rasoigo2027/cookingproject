begin;

create function public.guard_unique_active_receipt_allocation()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if new.event_type = 'allocated' and exists (
    select 1 from public.occurrence_receipt_allocation_events a
    where a.event_type = 'allocated' and a.collection_id = new.collection_id
      and a.occurrence_id = new.occurrence_id
      and a.amount_paise > coalesce((select sum(r.amount_paise)
        from public.occurrence_receipt_allocation_events r
        where r.event_type = 'released' and r.allocation_id = a.id), 0)
  ) then raise exception 'An active allocation already exists for this receipt and visit'; end if;
  return new;
end;
$$;
revoke all on function public.guard_unique_active_receipt_allocation()
  from public, anon, authenticated, service_role;
create trigger unique_active_receipt_allocation
before insert on public.occurrence_receipt_allocation_events
for each row execute function public.guard_unique_active_receipt_allocation();

commit;

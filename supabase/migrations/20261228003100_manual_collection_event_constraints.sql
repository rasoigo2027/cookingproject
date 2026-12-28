begin;

alter table public.manual_customer_collection_events
  add constraint manual_collection_event_detail_required check (
    (event_type in ('verified', 'rejected') and amount_paise is null and refund_reference is null)
    or (event_type = 'refund' and amount_paise is not null and amount_paise > 0
      and refund_reference is not null and char_length(btrim(refund_reference)) between 1 and 120)
    or (event_type = 'reversed' and amount_paise is not null and amount_paise > 0 and refund_reference is null)
  );

commit;

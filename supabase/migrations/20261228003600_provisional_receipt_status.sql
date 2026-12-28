begin;

alter table public.occurrence_receipt_allocation_events
  add column recognition_status text not null default 'provisional'
    check (recognition_status = 'provisional');

commit;

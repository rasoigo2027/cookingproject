# Database and local Supabase

## Local services

Start Docker Desktop, then run `pnpm supabase:start` from the repository root. Supabase CLI starts local PostgreSQL and its Auth, Storage, Studio, and email-capture services. The database listens at `127.0.0.1:54322`; the API listens at `127.0.0.1:54321`; Studio is at `http://127.0.0.1:54323`.

Use `pnpm db:status` to see local connection values. Copy only the local API URL and anon key into `.env.local` as `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`. These are machine-local values. Never commit `.env.local` or place a service-role key in a `NEXT_PUBLIC_` variable.

## Migrations and development seed

- `pnpm db:migrate` applies pending migrations to the running local database.
- `pnpm db:reset` drops/recreates the local database, applies every migration, and loads `supabase/seed.sql`.
- `pnpm db:seed` is an alias for the same full reset-and-seed operation; it is not a non-destructive seed-only command.
- `pnpm supabase:stop` stops local services without deleting the database volume.

Seeded Pune service-area rows are inactive examples for development. They do not claim RasoiGo currently serves those areas. Activate or replace them only when real service coverage has been confirmed.

## Schema notes

Occurrence-backed recurring bookings use occurrence IDs for assignment and
revalidation. Trusted original source dates distinguish converted visits from
retained legacy dates. Booking/date reassignment remains available on those
retained dates; untouched historical nullable-source adapters retain their
previous conservative compatibility restrictions. Legacy history is not migrated.
The existing recurring job can check individual planned and scheduled occurrences
within its 28-day horizon and report missing or ineligible cooks to admins, but
recurring revalidation remains operationally disabled.
Reassignment requires the previously displayed cook ID, rechecks eligibility
under lock, and records the administrator and reason. Occurrence-backed
bookings with legacy assignment records require manual review before a parent
change that would otherwise delete those records.

For matching and workforce reporting, individual occurrence intervals replace
the parent reservation on a date with occurrences when the booking has no
legacy visit, booking/date assignment or assignment audit, or open legacy
revalidation exception. On unrepresented dates, and for recurring searches
whose full series cannot be established, the parent remains a conservative
reservation. Mixed or unresolved history is also retained. Planned unassigned
occurrences count as unassigned workforce demand but do not reserve a
particular cook. The existing leave, locality, travel, actual-visit and workforce
reserve checks remain in effect. No historical records are reconciled by this
rule.

### Phase 4 occurrence scheduling

Migration `20270102000100_occurrence_scheduling_integration.sql` integrates the
existing SQL allocator, composed occurrence matcher and Phase 2 day-capacity
authority; it does not add another scheduler.

- Quoted one-time and weekly/anchored-monthly creation materialize visits only
  after the menu and approved duration are finalized. Creation is atomic; an
  allocation conflict rolls back the new booking. One-time visits use their
  actual future date; recurring visits cover India today through today + 27.
- Existing bookings convert only after an authorized admin previews and
  confirms the parent/horizon signature with a reason. Original cooks are
  preserved. Protected execution, legacy assignments/audit and open legacy
  exceptions are reported as per-date conflicts, not silently changed.
  Confirmations record created/skipped/conflicting dates in existing parent
  events. Partial retries preserve successful dates and skip duplicate sources.
- Nullable original source date/time fields are immutable after initialization,
  with a unique source-slot index. No historical backfill runs in the migration.
  Cancelled source visits are not recreated. Admin-only individual rescheduling
  checks the displayed snapshot, preserves duration/parent/siblings, locks cooks
  in a stable order and records schedule changes in existing assignment events.
  Exact audited allocation/reassignment/rescheduling retries are no-ops.
- Request-specific bookability includes documents, cuisine/dietary eligibility,
  locality, dated split windows, weekly offs, approved leave, directional
  between-visit travel, configured buffers and the 480-minute daily cap.
  Cooking, each between-visit travel leg and each visit buffer are counted once.
  The 20% reserve remains exclusively a staffing calculation.
- Trusted hybrid bookings retain legacy reservations/history by original date.
  Independent normalized siblings are never removed by a legacy parent
  exclusion. Customer/cook projections suppress represented source dates, not
  rescheduled actual dates or entire trusted parents. Protected legacy execution
  remains usable; an authorized read-only reservation check prevents customer
  code preparation from inserting shadow legacy history on unmaterialized dates.
  History deletion protection and all existing financial safety gates remain
  unchanged, including conservative same-actual-day legacy payout blocking.
- Existing admin booking/subscription cards show coverage, assignment/schedule
  audit, replacement capacity/conflicts and stale/missing revalidation results.
  Recent parent audit is explicitly limited to 100 events across displayed
  bookings. Coverage inspection detects missing future visits and bounded
  recent missed refreshes without creating past visits.
- Rolling-horizon refresh is manual in this phase. No cron job is enabled or
  executed. Future automation must invoke the same guarded materializer and
  retain retry/error visibility. Missed past visits require explicit review,
  not retroactive automatic allocation. Availability, leave, locality, travel,
  document, booking and occurrence changes invalidate the existing revalidation
  cache; the worker produces exceptions without cancelling confirmed bookings.

`supabase/tests/phase4_occurrence_scheduling.test.sql` permits worker execution
only in the explicitly authorized owned synthetic fixture, with the database
marker `phase4-occurrences` and cron launch disabled. The deterministic
`tests/integration/phase4-scheduling-concurrency.mjs` additionally verifies the
session label, no-network container and absence of published ports. Never run
these fixtures or the revalidation worker against staging, development or
production. PostgreSQL fixture results do not establish staging conformance.

Known retained regression gaps: the old split-window SQL suite calls a revoked
unquoted booking creator; do not restore that grant. The historical parent
cancellation fixture also fails when automatic cleanup tries to delete protected
legacy history; this is reproduced on the unchanged Phase 3 baseline and is not
worked around by removing retention guards.

Occurrence history uses the occurrence ID and the existing execution record;
legacy history remains separate and possible same-day overlaps are flagged,
not linked. Admin payout review reports incomplete, inconsistent, paid and
blocked individual visits. Development policy 1.0 records a 70/30 split when
the assigned cook explicitly accepts an occurrence. A completed or qualifying
customer-cancelled occurrence can produce an immutable blocked ledger entry,
but no amount is accrued or payable without verified financial sources.
Occurrence payouts remain disabled. The legacy percentage is unchanged.
A confirmed quote alone does not establish a cook payout. Legacy-only payouts
remain available; ambiguous legacy/occurrence
overlaps require manual review and cannot be paid or reconciled through the
legacy path. No correction or automatic historical reconciliation is performed.
New offline legacy payout records require an administrator's confirmation that
the transfer completed and a reference; existing payout records are unchanged.
This confirmation is an admin attestation, not a bank integration.

There is no customer payment-provider confirmation or promotion-funding
integration. `customer_financial_event_claims` and `booking_discount_claims`
are append-only, unverified-only schemas: neither authenticated users nor the
service role can insert them, and a claimed success is not a verified
collection or funded subsidy. No claim contributes to accrued or payable
earnings. `admin_occurrence_financial_blockers` reports missing verification
dependencies for blocked ledger entries; it is service-role-only. A future
provider integration must establish trusted event verification, idempotency,
refund handling and funding evidence before enabling writes or settlement.

Manual customer collections are recorded as pending against an existing booking;
the customer is derived from the booking. An authorized admin must attest to
checking the actual bank transaction before verifying a receipt. A reference,
customer claim or screenshot alone is not proof. Reviews, refunds and recording
reversals are immutable events with an actor and reason; refund recording
requires confirmation of the actual bank transaction, and post-payout changes
require explicit review. Every refund or reversal requires payout-history review
because older payout records may not be linked to visits. These records do not transfer money or change legacy
payouts. Occurrence earnings remain blocked because verified tax/discount
components and per-occurrence receipt allocation are not yet established.

Admins can record provisional gross-receipt references, in paise, against
explicitly identified occurrences of a matching one-time quote. These are
not verified eligible-service allocations, revenue or earnings; their eligible
service cap is unknown. Database locks and immutable reference and release
events enforce only receipt and gross quote caps. Refunds or reversals can leave
a reference above the remaining receipt; the admin view flags that discrepancy
and requires an audited release rather than changing history automatically.
Recurring and monthly bookings are blocked from this provisional path.

Quotes now have nullable tax, customer-discount and RasoiGo-subsidy fields,
which the current checkout does not populate or verify. Null means unknown,
not zero; the verification flag cannot yet be set. Admins may append explicitly
unverified source reports for new one-time quotes created after the capture
cutover; these do not alter the quote or establish subsidy funding. A trusted
breakdown and subsidy source, allocation-to-earnings posting and refund
reconciliation are still required before completed or cancelled occurrence
earnings can accrue.

Admin pages use a server-only service-role client. Explicit `SELECT` grants
allow it to read customer profiles, addresses, bookings, cook profiles, and
service areas; these grants do not change anonymous or authenticated access.

Financial approval defaults to `NOT_APPROVED`. An active, explicitly recorded
approval is required to verify a new manual collection or record a legacy
payout; blocked attempts and permitted operations are audited. Approval and
revocation require an authenticated admin whose verified email is separately
listed in `FINANCIAL_APPROVER_EMAILS`, plus a reason. Approval also requires
the reported CA/legal approver identity, evidence reference and effective time.
The application records the reference; it does not independently validate
external approval. Leave the allowlist empty until authorized approvers are
designated. Refunds, reversals, rejections and audited corrections remain
available under their existing checks. Occurrence earnings and payouts remain
blocked regardless of this control. Approval changes and financial operations
lock the same control row, so revocation serializes with in-flight operations.

The customer Test Mode payment page is
`/customer/bookings/<booking-id>/payment`. It reads the customer's saved
one-time quote and opens Razorpay Checkout only after an explicit button press.
The existing server actions create the order and verify the provider response;
the browser callback alone is never payment confirmation. Saved verified
payments and unresolved reviews prevent reopening checkout. Missing Test Mode
credentials leave the booking summary visible with checkout unavailable.
Recurring bookings and monthly packages are not enabled for checkout. This
page does not release compensation, create payables, or change financial
approval. Taxes and fees remain unfinalized; this is not a live payment page.

Migration `20261229000500_test_payment_recovery_and_expiry.sql` adds prospective
two-minute Test Mode holds. Its policy defaults to **disabled**; historical
quotes and recurring bookings receive no holds. Enable the policy explicitly
in AWS staging only, after deploying the recovery UI and scheduling
`select public.run_razorpay_test_booking_expiry()` with pg_cron every five
seconds. Do not enable it in the original development or production databases.
An unpaid hold ends exactly 120 seconds after quote creation; the next cron
tick cancels the parent booking and its unstarted occurrences, clearing their
cook assignments. Page loads, order requests and payment verification also
enforce the deadline. The scheduler processes up to 100 due bookings per tick;
monitor cron failures/backlog, as availability release depends on its operation.
Disabling new holds does not disable expiry of existing holds.

Expiry and capture recording lock the parent booking before the hold. A capture
verified before the deadline retains the booking; a capture recorded after
expiry is kept for review and cannot revive a released reservation. Expiry has
an explicit `system_payment_expiry` audit actor, never an impersonated customer.
Unpaid held visits cannot start. Unexpected execution history blocks automatic
release and puts the hold into review rather than rewriting service history.
Existing visit and verification history is retained when a held booking expires.
No expiry path issues refunds, payables, payouts or transfers.

Returning to checkout, reconnecting, or selecting "Check payment status"
recovers the stored order through authenticated, customer-scoped server reads
and trusted Razorpay Test Mode lookups. A correctly signed captured/paid webhook
uses the same provider reconciliation before the existing event processor.
Transient provider failures remain pending and webhooks return 503 for retry;
they do not automatically become permanent review flags. Existing immutable
reviews are not cleared automatically. No browser callback, query parameter,
local storage value or page-unload handler establishes payment success.
Razorpay Dashboard webhook registration/delivery must be configured separately.

The admin Payments page includes a **Customer payments** tab at
`/admin/payments?view=customer`, showing paginated Test Mode orders, customer
names, amounts, booking/order references and server-verified payment references.
The existing payout and offline collection tools remain under
**Payouts & collections** at `/admin/payments`.
Admin, customer and cook booking/visit-history views display the same read-only
payment remark. **Paid · Test Mode** requires exactly one saved verified payment
and no unresolved review; an order alone never establishes payment success.
Expired holds, conflicting payments and review flags are not labelled paid.
Bookings without an online payment show **No verified online payment**, which
does not make a claim about offline collections. Server-only batch reads are
restricted to booking IDs already returned by each portal's authorized booking
or visit queries. No payment references are written into editable booking notes,
and no financial approval, collection, payout or provider state is changed.

The first migration creates `public.service_areas` with public read access limited to active rows; anonymous/authenticated clients cannot write service-area configuration. Customer registration creates a row in `public.customer_profiles` through an Auth user trigger. Row-level security lets authenticated customers read and update only their own profile name; profile creation is restricted to the trigger. Account email remains in Supabase Auth. The customer address book stores multiple addresses per user, with at most one optional default address and row-level policies restricting each customer to their own rows. PIN codes are validated for six-digit format; they are not checked against the separate `service_areas` table.

The booking migration adds `public.cook_profiles` and `public.customer_bookings`. Cook profiles are inactive by default, and the migration/seed data inserts no cook records. The cook-onboarding migration adds private `cook_applications`: phone OTP registration creates a pending application from validated form metadata, and applicants can read only their own status. Legacy applications retain optional email and email-verification data; new applications are approved only after the Auth phone is confirmed. Admin approval/rejection runs through a service-role-only database function and atomically creates the active cook profile. Admin pages and actions additionally enforce the server-side `ADMIN_PHONES` allowlist for OTP sessions, with a temporary email allowlist fallback for existing accounts. Cook RLS permits an approved cook to read only confirmed bookings assigned to their Auth user ID and the addresses referenced by those bookings. Customers can read active profiles but cannot write either table directly. `find_available_cooks` exposes profiles matching the signed-in customer's address and requested time across all supported cuisines; it also excludes overlapping confirmed bookings. `find_available_cooks_for_reschedule` excludes the booking being moved while checking the remaining schedule. New bookings do not record a cuisine preference, while existing bookings retain their stored cuisine. Customers choose a party size from one to eight; the database stores it and derives a 60-, 90-, 120-, or 150-minute booking duration for availability checks. `create_customer_booking_with_menu_and_party_size` revalidates active dish/extra IDs and stores a name-and-dietary snapshot in `customer_bookings.selected_items`. Auto-assignment orders eligible cooks by their count of confirmed bookings and stable profile ID. Customer cancellation retains the booking row with `status = 'cancelled'`; cancellation and rescheduling are restricted to at least two hours before the next scheduled visit in Asia/Kolkata. Rescheduling applies to the whole recurring series, rechecks cook availability atomically, and keeps the existing cook when available. Live payment processing is not enabled; one-time Test Mode checkout is described above.

Approved cooks must confirm two daily availability windows in the cook portal
before receiving new bookings. Morning is between 6 am and 4 pm, evening is
between 4 pm and 9 pm, and their combined duration is at most eight hours.
The same windows apply on each selected working day, and a visit must fit
entirely within one window. Existing profiles remain unconfigured until the
cook saves both; existing confirmed bookings remain unchanged even when
outside the new windows. Apply the split-availability migration before
deploying its application code. Plan for existing cooks to confirm their
windows: until they do, they cannot receive new bookings.

The rescheduling concurrency migration rechecks each automatically selected
cook after acquiring its row lock, matching booking creation's existing
recheck. This prevents a concurrent booking from being assigned to the same
cook and time. It does not add locality, leave, document or travel eligibility.

The concurrency regression writes test records and must run only against a
newly created disposable Supabase database. After confirming the container is
the disposable one, mark its database and run:

```sh
docker exec <disposable-db-container> psql -U supabase_admin -d postgres \
  -c "ALTER DATABASE postgres SET rasoigo.disposable_test = 'phase2b-reschedule';"
RASOIGO_DISPOSABLE_DB_CONTAINER=<disposable-db-container> \
  node --test tests/integration/reschedule-concurrency.mjs
```

The locality-coverage migration adds `cook_service_areas`, linking cook profiles
to existing active `service_areas`. Cooks can select or clear their own localities
through a validated transactional function; they cannot modify another cook's
selections. The migration inserts the user-confirmed Kharadi, Keshav Nagar,
Mundhwa, and Magarpatta City, Hadapsar locality records if absent; conflicting
or inactive matching records stop the migration for review instead of being
overwritten or activated. Existing cooks start without locality selections and
must choose the places they cover. The development seed's inactive samples
remain separate. Apply the migration before deploying the new portal code.

The proposed primary-locality migration adds a nullable
`cook_profiles.primary_service_area_id` and a deferred composite foreign key
requiring the primary to be part of the cook's coverage. Existing rows remain
null and require reconciliation; no PINs or bookings are changed. Cooks can
choose an active primary and secondary localities, and the protected admin
workforce view can update coverage. Apply
`20261226000500_cook_primary_locality.sql` only after
`20261226000400_cook_locality_coverage.sql`, after migration review and approval.
It was tested in a disposable database and later applied to the existing local
development database with approval; it has not been applied to staging or
production as part of this work.

The customer-booking locality migration adds a nullable locality to saved
addresses without inferring one from a PIN. Customers may save addresses
without a locality, but must select an active locality matching their city,
state and PIN before searching for a cook or rescheduling. The booking matcher
requires an active primary locality and coverage of the customer's selected
locality, in addition to the existing PIN and timing checks. This applies to
search and transactional assignment. Later migrations add document, leave and
travel checks. Existing addresses, cook selections and confirmed bookings are not
automatically changed. Existing cooks and customers must complete their locality
settings before receiving or making new bookings.

The cook-document migration adds a private storage bucket and
individual identity, address, police-verification and photograph records.
Cooks upload their own documents; authorized admins review them and can
approve, reject, request resubmission or manually revoke and delete files.
Review events are retained in an audit table. No automatic retention or
deletion policy is applied. Uploads require cooks to attest that Aadhaar
numbers are masked; the application does not verify masking automatically.
Files are limited to 750 KB. Files uploaded but not successfully submitted
require manual investigation.

The booking matcher requires a current, approved and unexpired document of
each mandatory kind. Existing confirmed bookings are retained and flagged in
the admin review screen when their assigned cook lacks valid documents.
The occurrence-document-expiry migration additionally checks expiry against
the requested date for one-time bookings and each scheduled occurrence in the
first 28 days of a recurring booking. Later migrations add occurrence
reassignment and rolling revalidation as described below.
Existing cooks therefore need document review before new assignments. The
migration was tested in an isolated disposable database and applied to the
local development database with approval on 26 December 2026. Do not apply it
to another database without authorization. The workforce planning
view does not yet include document eligibility.

Phase 3 extends the existing `cook_leave_requests` and `cook_leave_audit` with
`20270101000100_complete_cook_leave.sql`. Inclusive full-day ranges contain at
most 31 calendar days and are stored as grouped per-date rows, preserving the
existing SQL allocation and occurrence integrations. Partial-day requests remain
single-date. Reasons are optional. Submission and review lock the authoritative
cook row and reject overlaps with pending or approved requests; adjacent partial
intervals are allowed. Pending, rejected and cancelled leave do not block capacity.

Admin previews use the Phase 2 `cook_day_capacity` primitive with a proposed leave
interval added to its existing leave union. There is no separate leave scheduler
or workload calculation. Previews show confirmed legacy/normalized visits,
cooking/travel/buffer conflicts, locality/hour capacity-qualified staffing and
known peak concurrent demand. Required staffing is `ceil(demand * 1.20)`; assigned
cooks are included in the staffing pool, avoiding subtracting assignments twice.
This is not forecasting or a request-specific bookability guarantee. Approval
rechecks under the same cook lock as allocation; conflicting approval remains
pending and records `approval_blocked` audit evidence. Confirmed bookings are
never changed or reassigned by leave operations.

Cooks can cancel their pending grouped request. Only an authorized admin can
cancel approved leave, and only before the earliest interval in the entire group
starts in India time. Once any part starts, the whole cancellation is rejected.
Cancellation preserves original approval/allocation fields, adds cancellation
actor/time and immutable audit records, and releases capacity and paid entitlement.
Server actions refresh workforce, leave, availability and booking views.

Each cook has two paid leave days per calendar month, with no carry-forward.
Full-day leave consumes one day. Partial leave consumes working-window overlap
minutes divided by that date's configured working-window minutes, capped at 480.
Only approval allocates `leave_days`, `paid_days`, `unpaid_days` and
`entitlement_status='classified'`, chronologically within each group and separately
for each month. Excess is unpaid, not new paid entitlement. The cook-row lock
serializes concurrent allocations. Existing approved rows remain `unclassified`;
their date-effective leave fraction is conservatively deducted from the balance
without rewriting prior approval history. Historical weekly schedules preceding
Phase 2 cannot be reconstructed; those fractions use the available date resolver.
If an unclassified historical partial interval has no reconstructable working
overlap, approval/entitlement preview is explicitly blocked rather than assuming
zero prior paid usage. Resolving historical working-window data requires a separate
verified decision; no historical records are silently rewritten.
Paid/unpaid classification is leave reporting only: compensation, payments,
earnings and payouts are unchanged.

The admin leave page provides month navigation, upcoming/historical calendar
entries, locality and status details, entitlement totals, preapproval impact and
audit history. Cook RLS remains own-request SELECT; direct service-role table
writes are revoked and authorized RPCs perform mutations. The original single-date
submission and review RPCs delegate to the protected implementation for compatibility.
Targeted validation uses `supabase/tests/phase3_leave.test.sql`,
`supabase/tests/cook_leave.test.sql` and the session-labelled, no-network
`tests/integration/phase3-leave-concurrency.mjs`. Fixture tests must never run on
staging. Recurring revalidation stays disabled, and no forecasting is introduced.

For recovery, first stop writes and back up locality selections. Revert the
matching application release before dropping the new functions, constraint and
column; otherwise the application will request schema that no longer exists.
Dropping the column loses primary choices and requires restoring them from the
backup. The previous coverage table and booking data must be retained.

Phase 2 workforce reporting uses `admin_workforce_capacity` and the shared SQL
date resolver, visit projection and workload gate used by allocation. Dated
weekday overrides take precedence over the weekly split windows; a dated day
off or weekly off has no capacity. Windows retain the morning/evening boundaries
and eight-hour maximum. Approved leave intervals are unioned before subtraction;
pending and rejected leave do not reduce capacity. Net daily capacity is capped
at 480 minutes. Utilization includes cooking, one saved directed travel leg
between consecutive visits and one configured buffer per visit. A missing route
is unknown capacity, never zero travel. Staffing reserve adds no visit minutes.
Legacy parents, date-specific assignments and normalized occurrences retain
their existing reservation and history boundaries.

General whole-hour free capacity is not request-specific bookability. Core
eligibility checks active profiles, active primary locality membership and
approved/current documents. `admin_workforce_bookability` invokes the existing
composed SQL matcher for a selected booking/date/explicit occurrence context,
including PIN readiness, coverage, cuisine, duration, working windows, overlaps,
leave, travel and workload. Without a request context, bookability is not checked.
Cooks without active locality selections appear only in the all-localities view;
locality counts can overlap and must not be summed. Historical weekly edits made
before dated availability was introduced cannot be reconstructed.

The admin Workforce page is organized around the selected India-local service
date, not the booking creation date. Six cards distinguish free, core-eligible,
request-bookable, assigned, on-leave and unavailable cooks. The hourly availability chart uses separate free/booked bars on a
shared scale; selecting a chart row preserves the date, locality and meal
filters. Cook cards put currently booked cooks first and show reservation
times and cooking/travel/buffer utilization against net capacity. Status counts
can overlap; booked or on-leave cooks can also be unavailable.
Reconciliation and planning settings are expandable below the operating view;
individual-visit conflicts expand automatically when detected. The advisory
capacity forecast uses confirmed future visits and a 56-day matching weekday
baseline only when at least four observations exist. Insufficient history is
labelled explicitly and no demand is fabricated. The dated availability editor previews affected confirmed visits
with booking/occurrence identifiers before saving. Saves lock the same cook row
as allocation and recheck conflicts. Conflicting changes are rejected and audited;
no booking is cancelled, changed or reassigned. Weekly edits use an audited
wrapper around the existing cook availability RPC and the same conflict guard.

The ordered Phase 2 migrations are
`20261231000100_unified_workforce_availability.sql`,
`20261231000200_workforce_allocation_integration.sql` and
`20261231000300_workforce_availability_changes.sql`. They add
`cook_availability_overrides` and immutable `cook_availability_change_events`,
shared capacity/eligibility helpers, request-context RPCs and guarded edit RPCs.
Cook RLS permits reading only their own dated overrides; admin operations use
authorized server actions and service-role-only RPCs. They require the existing
occurrence, leave, document, locality, travel and workload migrations first.
Existing `before_*` matcher layers remain active composition, not a second engine.
Known-schedule recurring workload witnesses check finite exceptions and stable
weekly/monthly patterns without creating occurrences or forecasting demand.
These migrations have been rehearsed in an isolated test database; staging
application and migration status must be verified separately at deployment.

Targeted validation: `supabase/tests/unified_workforce.test.sql` runs rollback-only
pgTAP checks. `tests/integration/workforce-availability-concurrency.mjs` requires
an explicitly session-labelled, no-network private container and verifies both
assignment/edit lock orders using the actual blocking backend PID. Neither test
is a staging-conformance check; do not run fixture tests against staging.

The configurable-service-duration migration adds individually enabled 90, 105,
and 120 minute choices, all disabled initially. The existing party-size
durations remain the default. New bookings record whether an optional duration
was chosen, and `service_duration_minutes` is generated from the saved service
interval. Changes to settings do not update existing bookings; rescheduling
keeps their saved duration. Historical earnings retain the existing party-size
calculation; new optional-duration bookings use their saved duration.
The RISE travel and buffer preview is not connected to booking allocation, so
this migration does not make allocation travel-aware.

The travel-aware allocation migration introduces directional
`locality_travel_times`, managed by authorized admins on the service-areas
page. Admins must enter confirmed minutes for each direction, including
different addresses within one locality. Missing routes fail closed; the
temporary RISE estimate is not used. The same saved address needs zero travel
minutes, but still requires the configured transition buffer. Matching checks
the previous and next confirmed visits using their saved intervals. For new
recurring series, a nearer recurring visit is used when it is guaranteed to
cover every shared occurrence; other combinations remain conservative and may
reject feasible series. Configuration changes do not modify confirmed bookings.
They invalidate recurring checks for the next scheduled revalidation.

The visit-linked payout migration requires each new offline payout record to
identify one or more completed visits for the same cook. A visit can be linked
to only one payout, and payout creation and linking are atomic. Existing payout
records are not changed. Because older records do not identify their visits,
visits completed before this migration are blocked from the new payout flow;
an administrator must reconcile them. An admin must record an evidence
reference and attest to reviewing payment records before marking a visit
verified unpaid or verified paid. Paid decisions remain blocked; unpaid
decisions allow a future visit-linked payout. Decisions are immutable and
audited. This mechanism records settlements only; it does not
transfer money or calculate payment amounts. The occurrence-reassignment
migration attributes newly verified visits to the completing cook; earlier
completed visits retain their existing series-level attribution.

The occurrence-reassignment migration stores date-specific cook assignments
and an admin audit trail without changing the series cook. Reassignment checks
the existing matcher under cook locks, including documents, leave, duration and
configured travel. Cook visit access and completed-visit earnings follow the
assigned cook for that date. Availability accounts for reassigned visits; it
may conservatively reject some otherwise feasible travel combinations. A series
with future reassigned visits cannot be cancelled or rescheduled until those
assignments are resolved.

The recurring revalidation migration installs a `pg_cron` job running once per
minute. It checks occurrences in the rolling 28-day window, checks again on
entering the 48-hour window, and rechecks after route or buffer changes.
India-local dates and the existing occurrence assignment and booking matcher
are used. Open exceptions appear under admin subscriptions and can be
reassigned using the existing workflow; confirmed bookings are not cancelled.
Job failures must be monitored through `cron.job_run_details`. The database
must support and preload `pg_cron`; a stopped scheduler cannot provide timely
revalidation. Staging conformance found this job inactive. Phase 2 does not enable
or execute recurring revalidation; ongoing recurring rechecks remain a later-phase
dependency, not a validated Phase 2 capability.

Apply `20261227000100_configurable_service_durations.sql` only with explicit
approval after earlier migrations and alongside the matching application
release. For rollback, stop writes and back up bookings and duration settings
first; revert the application and restore the previous booking and reschedule
functions before dropping the new functions, options table, and generated
columns. Existing optional-duration bookings must retain their saved start and
end times and require a compatible rescheduling path after rollback.

The proposed workforce-planning settings migration adds three configurable,
non-overlapping India-time meal windows and a configurable hiring reserve.
Initial windows are 06:00–15:00, 15:00–18:00 and 18:00–22:00; the initial
reserve is 20%. The authorized admin server action changes these through a
service-role-only transactional function. These settings do not restrict
booking times or remove cooks from booking allocation. The dashboard reports
insufficient forecast data; the settings do not yet provide a forecast, verify
documents or make availability travel-aware. The required hiring
calculation is `ceil(projected peak * (1 + reserve))` when reliable demand and
eligible-cook counts exist.
At the approved 20% reserve this is `ceil(demand * 1.20)`; additional hiring is
`max(0, required_cooks - available_cooks)`. The reserve is not a daily workload buffer.

Apply `20261226000600_workforce_planning_settings.sql` only after earlier
migrations, with explicit approval. It has been tested only in a disposable
database. For recovery, stop writes and back up the settings, revert the
matching application release, drop the update function and meal-window table,
and remove the reserve setting and its constraint. This loses the saved
planning configuration; it does not require deleting bookings or coverage.

### Phase 5 capacity forecast

Migration `20270103000100_capacity_forecast_planning.sql` adds the read-only
service-role RPC `admin_capacity_forecast`. It segments confirmed future visits
and historical completed visits by India-local date, active locality and the
existing configurable meal windows. Future demand comes from
`workforce_day_visits`, preserving legacy and occurrence boundaries. Historical
demand uses completed booking visits from the prior 56 days, matched by weekday,
locality and meal window. Baseline forecasts require at least four matching
observations; fewer observations return insufficient-data labels.

Projected capacity calls `cook_day_capacity` for each active covered cook. It
counts eligible, working cooks and residual meal-window capacity after existing
workload, leave, weekly offs, dated overrides, travel and configured buffers.
Window residual remains separate from the 480-minute daily workload cap.
Hiring reserve remains advisory `ceil(demand * 1.20)` and never changes cook
profiles, onboarding, activation or assignments. Request-specific assignment
still uses the existing allocation and `admin_workforce_bookability` authority.
Recurring revalidation cron remains unchanged and disabled.

### Phase 6 unified admin command center

Migration `20270104000100_admin_command_center.sql` adds the read-only
service-role RPC `admin_command_center_metrics`. It aggregates parent confirmed
bookings separately from normalized future dated visits and occurrence/legacy
completed visits. Active cooks are reported separately from eligible and
available today counts; request-context bookability is reported only for
existing future requests that have at least one bookable cook.

The RPC also reports unassigned/conflicting occurrences, pending and approved
leave, locality coverage gaps, 7-day forecast shortages/insufficient rows,
missing schedule workflow indicators and the 30-day approved-leave count.
The `/admin` overview reuses this RPC and the existing Phase 5
`admin_capacity_forecast` RPC. It does not count parent bookings again as
occurrences, and it does not present active or merely eligible cooks as
aggregate request-bookable capacity.

The RISE foundation adds versioned `visit_duration_rules` and `calculate_visit_duration`, which returns a rule, duration, and version or `operational_review` when a combination is unsupported or ambiguous. Only `service_role` can publish a complete new version through `publish_visit_duration_rules`; existing versions remain unchanged. `calculate_cook_daily_workload` totals explicitly supplied cooking, travel, and buffer minutes against 480 minutes; missing values are rejected. Settings record the temporary 20-minute estimate per trip between customer visits and the 6-minute buffer per visit. `calculate_rise_subscription_period` returns start-inclusive, end-exclusive seven-day or monthly periods, with monthly renewals anchored to the original start date and clamped to shorter months. Admins can set a separate RISE hourly cooking rate for each plan; unset rates are reported as `rate_not_configured` rather than assigned a price. `calculate_rise_cooking_price` calculates from supplied cooking minutes and rounds the total once to a whole rupee. These preview calculations and the temporary travel estimate are not used by booking allocation; the transition buffer is used alongside the separately configured locality travel times. The existing booking and earnings rules remain in effect.

`calculate_rise_subscription_visit_dates` generates the working dates in one RISE subscription period, excluding an explicitly supplied ISO weekday off (Monday = 1, Sunday = 7). It only calculates dates: it does not choose the weekly off, create visits, check cook availability or capacity, or confirm bookings. Existing recurring bookings are unchanged.

`generate_rise_subscription_meal_visits` expands those dates into lunch, dinner, or both for the chosen period. Its returned rows are candidates only: they have no times or durations and are not persisted, allocated, priced, or checked for feasibility. One-time meals and existing bookings are unaffected.

`preview_rise_subscription_visit_durations` applies the configured duration rules to each recurring visit candidate separately. Its JSON array must contain exactly one entry per generated date and meal, with `service_date` (ISO date), `meal_type`, and a positive integer `dish_count`; counts may differ for each visit and the input order does not matter. The result includes the rule version and returns `operational_review` without a duration for unsupported combinations. It does not choose meals, persist visits, check availability or capacity, price a booking, or confirm one.

`calculate_rise_daily_workload` totals explicit cooking durations, one travel duration between each pair of visits, and a supplied per-visit buffer using the existing 480-minute calculation. Missing durations are rejected; callers must supply the configured estimate or an actual travel duration for every leg. This is a workload calculation only: it does not check visit overlap, travel timing, cook availability, or reserve capacity.

`preview_rise_daily_schedule` checks a supplied single-day list of visit start times (`HH:MM` in local service time), cooking durations, and saved address IDs. It uses the configured transition buffer after each visit, zero travel between consecutive visits at the same saved address, and the configured temporary estimate otherwise. It flags overlap, insufficient gaps, work beyond midnight, and workload over 480 minutes. The caller must supply all relevant visits; this preview does not load or authorize addresses, include existing bookings automatically, establish cook availability, or reserve a schedule.

`rise_duration_reviews` stores customer-owned review requests for unsupported visit durations, including a snapshot of validated active dishes and the current rule version. A customer's idempotency key is tied to the exact date, meal, household size, and dish IDs. The request action uses the authenticated customer client; the decision action verifies the admin session before invoking the service-role-only decision function and records that admin's identity. Notes are visible to the requesting customer. An approval applies only to its recorded visit details; it does not publish a global duration rule, validate availability, take payment, or create a booking. The actions are not yet connected to customer or admin screens.

The food catalogue uses `catalogue_meals`, `catalogue_subcategories`, canonical `catalogue_dishes`, the `catalogue_meal_dishes` join table, and a separate `catalogue_extras` table. Canonical dish identity is case-insensitive trimmed name; uniqueness constraints prevent duplicate dish and meal-mapping rows. The dietary check allows only `vegetarian`, `egg`, and `non_vegetarian`. Accompaniments and beverages stay separate from dishes because the source groups optional extras without assigning a finer subtype. `sync_food_catalogue(jsonb)` validates and idempotently syncs the JSON source; its execute privilege and table write grants are restricted to `service_role`. Anonymous and authenticated clients can read only active meals, categories, dishes, mappings, and extras. The catalogue contains no price, serving-size, ingredient, allergen, or preparation-time data.

The committed source is `docs/rasoigo-food-catalogue-pune.json`. Regenerate the SQL seed after editing it with `pnpm catalogue:seed:generate`; `supabase/config.toml` loads that generated seed after the general local seed. Database tests are under `supabase/tests/` and run with `pnpm test:db`.

A subsequent migration creates a private `profile-photos` Storage bucket. Authenticated Storage policies require the first object path segment to match `auth.uid()`, so a user's files must be stored under `<user-id>/<filename>`.

Migrations are the source of truth. Add changes as new timestamped SQL files rather than editing an already-applied migration. Review grants, RLS policies, defaults, and destructive operations before applying schema changes to any hosted database.

### Phase 3 monthly package lifecycle

Migration `20270108000100_monthly_package_entitlement_lifecycle.sql` adds
durable package entitlements, occurrence links, package purchase/Test Mode
order records, verified-payment activation and immutable entitlement audit
records. It preserves the existing one-time Razorpay Test Mode primitives and
does not add a second payment or scheduling engine. Package visits are linked
to existing occurrence records, and customer cancellations consume visits.
RasoiGo/cook restorations restore visits through the existing protected
restoration RPC. Monthly entitlements expire without rollover; no auto-renewal
or real refund/payout behavior is enabled.
### Phase targeted gap closure

Migration `20270105000100_rise_targeted_gap_closure.sql` adds three service-role
read/write RPC boundaries. `override_cook_leave` reuses `preview_cook_leave`,
requires a documented admin reason and capacity snapshot, locks the cook and
leave group, rejects every confirmed booking/assignment conflict, permits
only a genuine capacity shortage override, and writes immutable leave audit
records. It does not cancel or reassign bookings.

`admin_peak_concurrent_forecast` sweeps exact occurrence/legacy visit intervals
returned by `workforce_day_visits` to calculate peak concurrent demand for
7/15/30-day horizons. It does not derive demand from total bookings or meal
window counts. The reserve remains `ceil(peak × 1.20)`.

`admin_hiring_classification` classifies locality/hour evidence as no shortage,
temporary, recurring, sustained, long-term or insufficient forecast data.
Insufficient confidence never invents a hiring recommendation.

### Phase 2 workforce hiring completion

Migration `20270107000100_phase2_workforce_hiring_completion.sql` fixes hiring
classification so insufficient evidence remains insufficient even when no
observed shortage row exists. It also adds
`admin_workforce_window_forecast`, which scans exact visit intervals in 6 AM to
9 PM hourly windows and combines peak demand with cooks whose shifts cover the
full window and whose daily cooking/travel/buffer workload remains within
480 minutes. The RPC remains service-role-only.
Cook earnings use a per-database cutover stored in `cook_earnings_policy`. Visits scheduled to start from that point are included in estimated earnings only when both the start and finish are recorded. Earlier schedule-based estimates remain separate; like the previous calculation, they use current booking schedules and prices rather than immutable payout records. The cutover does not change `cook_payouts`.

Assigned active cooks can record arrival in `booking_visits.arrived_at` for a confirmed, scheduled visit on its India-local date before the visit ends. Arrival is idempotent and does not change booking status or replace start and finish verification.

Occurrence executions use `transition_occurrence_visit` with an occurrence ID and the authenticated customer or assigned cook. Arrival, customer verification, service start, completion, cancellation and exception transitions are serialized with the parent booking and recorded in immutable `booking_occurrence_execution_events`. Admin exception operations use a service-role RPC called only after server-side admin authorization. The customer and cook portals read occurrence progress through `list_portal_occurrence_visits`, which restricts results to the booking owner or assigned active cook. Admin cancellation requires an audited review followed by an audited cancellation. A legacy visit and an occurrence execution cannot be created for the same booking and date; existing ambiguous records require manual review. Historical occurrence rows are not retroactively validated by the new execution checks.

The admin bookings reconciliation summary classifies visits by explicit identity; a same-date legacy/occurrence candidate is ambiguous, not an automatic link or proven duplicate. Legacy visit and verification-code writes are blocked for bookings with any occurrences, and legacy history cannot be deleted for those bookings. A parent cancellation that would remove such history is rejected transactionally for review. Cook schedules suppress legacy parent entries for occurrence-backed bookings and show only independently assigned occurrences; legacy booking schedules remain for bookings without occurrences.

`booking_destinations` stores a customer-confirmed Google Place ID and confirmation time for each booking, not coordinates or route content. Only the customer and the assigned active cook can read it; the cook's access expires after 30 days until the customer reconfirms. Editing the saved address removes its active booking confirmations. This is a place-level destination, not a saved adjusted entrance pin; bookings remain active if a location is missing or expired.

The route preview obtains a one-time browser GPS position after the cook requests it; GPS coordinates, Google-derived coordinates, route details, and estimates are not saved by this feature. Google receives the selected place and cook's position for the preview. No continuous GPS tracking is performed.

# RISE 2.0 - Phase 1 architecture and consolidation baseline

**Date:** 30 December 2026  
**Branch / HEAD:** `release/2.0.0` / `8769f8c0bd285a421499d69334045225b439752d`  
**Baseline:** [latest current-state audit](../audit.txt), including its pre-existing uncommitted implementation.  
**Outcome:** Source-level architecture baseline complete for closure approval. This is not database-conformance or Phase 2-7 acceptance.

Evidence labels: **Verified** means inspected source/call relationships, not a successfully executed database workflow. **Historical validation** means results recorded in the audit. **UNKNOWN** means no current runtime evidence. Only this report was created; no application, SQL, data, financial, environment or deployment changes were made.

During inspection, a concurrent edit changed the strategy document's introductory version label from RISE 2.0 to RISE 2.1, without changing its phase requirements. That edit was preserved. This report follows the explicit RISE 2.0 closure request and approved decisions; the label change does not authorize product or implementation scope expansion.

This report supersedes stale current-state claims in the [earlier Phase 1 audit](./RISE_WORKFORCE_PHASE_1_AUDIT.md), particularly statements that leave, locality travel and occurrence identity do not exist. That historical document is retained unchanged. The four decisions below govern this baseline; the [phase strategy](./phased_implementation_instructions.md) and [consolidated specification](./UPDATED_CONSOLIDATED_PROMPT.md) govern remaining scope. Older documents do not independently authorize additional features.

## 1. Verified architecture and lifecycle

### Approved architecture decisions

| ID | Approved contract | Consequence for subsequent phases |
|---|---|---|
| ADR-01 | Existing SQL allocation and eligibility logic is the single scheduling authority. | UI and TypeScript may validate inputs or project/report results; they must not independently authorize an assignment. Search is not a reservation. Creation, rescheduling and reassignment must recheck inside SQL transactions. |
| ADR-02 | `booking_occurrences` is the primary future individual-visit model. | Integrate its existing consumers and add the missing creation path in its dedicated phase. Preserve legacy bookings, assignments, history, audits and compatibility paths; no automatic conversion or deletion is approved. |
| ADR-03 | Workforce availability differs from request-specific bookability. | Availability describes staffing under stated date/time/coverage assumptions. Bookability requires all relevant eligibility, locality, full duration, travel, leave and workload checks. Current reporting and incomplete workload integration must not be presented as complete bookability. |
| ADR-04 | `required_cooks = ceil(demand * 1.20)` is the approved reserve rule. | Record the existing division-by-0.80 implementation as defect DEF-01. Do not fix it in Phase 1. Additional hiring remains `max(0, required_cooks - available_workforce)`. |

### Current operational path - verified in source

```text
Customer booking form
  -> authenticated customer server action
  -> TypeScript database adapter
  -> one-time quoted creation OR recurring-duration creation RPC
  -> duration/menu validation -> subscription-aware booking creator
  -> SQL eligibility + candidate locking/recheck
  -> customer_bookings (+ immutable booking_quotes for one-time)
  -> dated legacy schedule projection / date-specific cook override
  -> customer prepares legacy visit codes; cook records arrival and verifies codes
  -> booking_visits + role-scoped service history
```

The UI action reference is present in the [booking form](../src/components/portals/customer-booking-form.tsx#L269). The [action](../src/app/actions/customer-bookings.ts#L555) delegates to the [database adapter](../src/lib/database/customer-bookings.ts#L162), which calls `create_one_time_booking_with_quote` or `create_recurring_booking_with_duration`. Those delegate to `create_customer_booking_with_duration`, then `create_customer_booking_with_subscription_start`; the latter performs candidate locking/rechecks and inserts the parent booking. Sources: [quote creation](../supabase/migrations/20261228000100_booking_quotes.sql#L78), [permitted entry points](../supabase/migrations/20261228000200_enforce_one_time_booking_quotes.sql#L28), [duration wrapper](../supabase/migrations/20261227000100_configurable_service_durations.sql#L54), [underlying creator](../supabase/migrations/20261220000900_add_subscription_start_date.sql#L249).

Legacy progress is not the source of expected demand: a scheduled date may exist without a progress row. The [customer page](../src/app/(customer)/customer/bookings/page.tsx#L320) can prepare legacy visit/code records through `ensure_customer_booking_visit`; opening it is therefore not guaranteed read-only. No application pages were opened during this inspection.

### Normalized path - consumers verified, creation disconnected

```text
Production booking -> occurrence materialization: NOT FOUND in repository
Existing booking_occurrences rows
  -> admin candidate search -> assign / reassign via SQL
  -> cook schedule + customer/admin occurrence controls
  -> assignment acceptance / existing compensation guards
  -> arrive -> customer verify -> start -> complete
  -> occurrence-linked booking_visits + execution/assignment events
  -> combined service history + workforce actual/scheduled intervals
```

The [assignment action](../src/app/actions/admin-occurrence.ts#L68) branches between initial normalized assignment, normalized reassignment and legacy booking/date reassignment. [Occurrence controls](../src/components/portals/occurrence-execution-controls.tsx#L38) call [role-specific actions](../src/app/actions/occurrence-execution.ts), backed by the [SQL execution state machine](../supabase/migrations/20261228001500_occurrence_visit_execution.sql#L98) and later guards. Cancellation/exception handling exists; individual-visit **rescheduling** is the missing lifecycle operation. Do not confuse those two capabilities.

Execution status (`arrived`, `verified`, `in_progress`, `completed`, `cancelled`, `exception`) is distinct from scheduling status (`planned`, `scheduled`, `completed`, `cancelled`). Completion/cancellation updates the corresponding occurrence through SQL. Existing [compensation/acceptance guards](../supabase/migrations/20261228002400_occurrence_compensation_guards.sql) and [payment-hold guards](../supabase/migrations/20261229000500_test_payment_recovery_and_expiry.sql) are dependencies, not permission to change financial behaviour. The latter conditionally creates two-minute Test Mode holds after quote insertion and adds expiry/audit/execution safeguards; runtime enablement is UNKNOWN in this task.

### Effective SQL authority is a composition, not one replaceable function

The repository's rename/replacement sequence yields:

```text
find_available_cooks / find_available_cooks_for_reschedule
  -> find_available_cooks_internal
  -> find_available_cooks_cross_model
  -> find_available_cooks_before_cross_model
  -> find_available_cooks_before_occurrence_assignments
  -> find_available_cooks_before_travel
  -> find_available_cooks_before_occurrence_document_expiry
  -> find_available_cooks_before_leave
  -> find_available_cooks_before_documents
```

These layers compose normalized reservations, date-specific overrides, travel, document expiry, leave, current document eligibility and base profile/locality/window/legacy-conflict checks. The final bodies of several inner layers are replaced by the [parent-reservation migration](../supabase/migrations/20261228002100_occurrence_parent_reservations.sql), not their original defining migration.

Normalized matching additionally goes through `find_available_cooks_for_occurrence`, its cancelled/actual-time wrappers and predecessor/successor checks; see [cross-model composition](../supabase/migrations/20261228001000_cross_model_availability.sql), [actual-time wrapper](../supabase/migrations/20261228001400_occurrence_workforce_visibility.sql#L131) and the [later effective inner body](../supabase/migrations/20261228002100_occurrence_parent_reservations.sql#L523). Do not remove `before_*` functions based on their names.

## 2. Component ownership and reuse/consolidation matrix

Ownership here means the responsible code layer, not an inferred team assignment.

| Implementation / owner | Disposition | Boundary |
|---|---|---|
| Customer booking form, booking actions, database adapter | **REUSE** | Presentation/input validation/authentication; SQL owns reservation decisions. |
| SQL matching, booking creation and rescheduling | **REUSE / INTEGRATE** | Single authority; preserve wrappers, locks, quote enforcement and grants. Add missing duration/workload integration here, not in a second engine. |
| Cook profile, availability and locality settings/actions | **REUSE / RETAIN** | `cook_profiles`, weekday/split-window fields and `cook_service_areas` remain current inputs. Do not silently expand availability policy. |
| Workforce loader, interval/recurrence helpers and dashboard | **REUSE / INTEGRATE** | Read-side projections and reporting; align terminology/contracts without treating their counts as customer-specific bookability. |
| Leave UI/actions, `cook_leave_requests`, `cook_leave_audit` | **REUSE / EXTEND LATER** | Dedicated leave lifecycle, privacy and approval audit; not support tickets and not profile fields. |
| Travel UI/action, route table and SQL leg checks | **REUSE** | Saved directional locality travel is already connected to matching. Browser Maps preview is not the allocation authority. |
| Legacy date reassignment, visit codes, history and parent-reservation classifier | **RETAIN** | Required compatibility and historical identity; not obsolete merely because normalized rows exist. |
| Normalized occurrence schema, assignment/execution actions, portal/history readers | **INTEGRATE** | Future individual visits; connect production creation and complete scheduling lifecycle. |
| RISE duration rules/reviews, recurrence and daily workload/schedule previews | **REUSE / INTEGRATE** | Existing calculation/review foundations; previews do not reserve or prove bookability. |
| Monthly-package terms/pricing/occurrence estimator | **RETAIN AS PREVIEW** | Explicitly not bookable; release/product convergence needs approval. |
| Hiring helper and planning settings | **REUSE / FIX IN DEDICATED TASK** | DEF-01 is not fixed here; real demand/eligible-workforce input integration remains absent. |
| Admin shell, bookings, leave, service-history views and session guards | **REUSE / INTEGRATE** | One admin experience, consistent identities/metrics and verified role boundaries. |
| Quote/payment/compensation/earnings dependencies | **RETAIN UNCHANGED** | Preserve snapshots, execution prerequisites and financial gates. This baseline does not authorize financial work. |

### Duplicate-looking implementations

| Pair/group | Classification | Consolidation decision |
|---|---|---|
| Party-size duration bands in TypeScript and SQL | **Genuinely duplicate rule definitions**, across necessary client/server boundaries | Retain now; later keep SQL authoritative and establish a common contract/parity tests. Not two scheduling engines. Sources: [TS](../src/lib/validation/customer-booking.ts#L36), [SQL](../supabase/migrations/20261227000100_configurable_service_durations.sql#L84). |
| `booking_occurrence_assignments` versus `booking_occurrences`; their two admin controls | **Legacy compatibility** | Different identities/paths. Retain both and route explicitly through the existing branching action. |
| Legacy code verification versus occurrence execution controls | **Legacy compatibility** | Preserve separate entry points and XOR identity. Do not send occurrence IDs to legacy code actions. |
| SQL `before_*` functions and public wrappers | **Separate responsibility / compatibility** | Active compositional call chain and privilege boundaries, not disposable duplicates. |
| `cook_applications` versus `cook_profiles` | **Separate responsibility** | Onboarding/review versus operational cook profile. |
| PIN readiness versus hourly availability versus SQL bookability | **Separate responsibility** | Supply/readiness gate, reporting projection and request-specific allocation respectively. |
| `workforceHour` versus `summarizeOccurrenceDemand` | **Separate responsibility** | Mixed reservations/cook coverage versus visit-locality occurrence demand. Never sum them as independent demand. |
| Browser route preview versus saved locality travel versus RISE default travel preview | **Separate responsibility** | Customer navigation, allocation input and standalone preview. Preserve; label different assumptions. |
| SQL workload/duration primitives versus their RISE preview wrappers | **Separate responsibility** | Primitive calculation versus validated preview composition; integrate, do not rebuild. |
| Legacy anchored-monthly series versus once/twice-daily package previews | **Unclear and requiring a decision** | Product/schedule semantics differ; no automatic conversion. |
| Three planning meal windows versus older five-window reporting proposal | **Unclear and requiring a decision** | No automatic expansion of the current planning schema. |

No whole component is verified as safe to delete. **Eventual deprecation candidates** are legacy-only write entry points/UI, only after approved occurrence materialization, compatible handling of remaining legacy series, caller inventory, database/financial-history regression evidence and a separately approved retirement plan. Historical rows and immutable audit records are not deprecation candidates.

## 3. Legacy versus normalized model boundaries

| Concern | Legacy | Normalized / invariant |
|---|---|---|
| Scheduled identity | Parent booking plus service date; recurrence projected from parent fields | `booking_occurrences.id` plus explicit service date/start/end/duration |
| Cook ownership | Parent cook, optionally overridden by `booking_occurrence_assignments` for one date | `assigned_cook_id` on each occurrence; SQL assignment events |
| Progress identity | `booking_visits.booking_id` + `service_date`, with `occurrence_id IS NULL` | `booking_visits.occurrence_id`, with `booking_id IS NULL`; booking reached through occurrence |
| Progress constraints | Existing booking/date uniqueness retained | One progress row per occurrence; composite occurrence/date FK; XOR identities, never both |
| Execution | Arrival and customer start/finish codes | Cook arrival, customer verification, cook start/completion; exception/admin transitions and acceptance guards |
| Changes | Legacy customer reschedule/cancel and date reassignment | Parent schedule fields protected; occurrence reassignment/cancel/exception paths exist; individual rescheduling missing |
| Coexistence | Must remain visible where legacy reservations/history require it | Do not suppress a parent solely because any occurrence exists |

Evidence: [legacy visit uniqueness](../supabase/migrations/20261222000300_add_booking_visit_verification.sql#L3), [XOR identity and date FK](../supabase/migrations/20261228000800_occurrence_visit_identity.sql#L5), [cross-model collision guard](../supabase/migrations/20261228001800_historical_execution_safeguards.sql#L15), [legacy history protection](../supabase/migrations/20261228001900_preserve_legacy_visit_history.sql), [legacy-assignment guard](../supabase/migrations/20261228002000_occurrence_revalidation.sql#L3).

`legacy_parent_reservation_required(booking_id, date)` retains a parent when no occurrence represents that date, or legacy progress, assignment/audit history or an open recurring exception requires it. The [Workforce loader](../src/lib/database/workforce.ts#L149) calls the date-aware classifier before applying date overrides. Ambiguous coexistence is conservative and may surface conflicts; it is not permission for a blind backfill/deduplication.

The [cook schedule loader](../src/lib/database/cook-bookings.ts#L86) separately combines assigned occurrence RPC results and legacy schedules; the [customer page](../src/app/(customer)/customer/bookings/page.tsx#L96) also separates occurrence controls from legacy code preparation. Preserve these consumers during future integration.

## 4. UI / API / TypeScript / SQL dependency map

These are server-action/RPC workflows, not missing REST endpoints. Where an action calls an RPC directly there is no intervening TypeScript service to invent.

| Workflow / UI | Action / TypeScript service | SQL functions / tables |
|---|---|---|
| [Customer booking form](../src/components/portals/customer-booking-form.tsx) | [Booking actions](../src/app/actions/customer-bookings.ts): search/quote/create; [adapter](../src/lib/database/customer-bookings.ts) | `find_available_cooks`, `calculate_booking_quote`, quoted/recurring creation RPCs -> authority chain -> `customer_bookings`, `booking_quotes`, menu/profile/address/coverage data |
| [Booking management](../src/components/portals/customer-booking-controls.tsx) | Same actions/adapter: reschedule search, reschedule, cancel | `find_available_cooks_for_reschedule`, `reschedule_customer_booking`, `cancel_customer_booking`; parent/occurrence guards |
| [Cook availability](../src/components/portals/cook-availability-settings.tsx) / [coverage](../src/components/portals/cook-service-area-settings.tsx) | [Cook actions](../src/app/actions/cook-portal.ts); [admin locality action](../src/app/actions/admin-cook-localities.ts) | `update_cook_availability`, `update_cook_localities`, `admin_set_cook_localities` -> `cook_profiles`, `cook_service_areas`; downstream matching/reporting |
| [Cook leave](../src/components/portals/cook-leave.tsx) / [admin leave](../src/components/portals/admin-leave.tsx) | [Leave actions](../src/app/actions/cook-leave.ts); [paged reader](../src/lib/database/leave.ts) | `submit_cook_leave`, `review_cook_leave`, `admin_leave_conflicts` -> request/audit tables; approved rows feed SQL matcher and Workforce |
| [Admin travel](../src/components/portals/admin-travel-times.tsx) | [Travel action](../src/app/actions/admin-travel-times.ts) | `update_locality_travel_time` -> `locality_travel_times`; `booking_travel_leg_fits` + neighbor checks in allocation |
| [Admin Workforce](../src/components/portals/admin-workforce.tsx) | No mutation action for reads; [loader](../src/lib/database/workforce.ts), [reporting helpers](../src/lib/workforce.ts) | Reads profiles/bookings/date overrides/coverage/approved leave; `admin_workforce_occurrences`, `admin_workforce_occurrence_conflicts`, `admin_workforce_legacy_parent_ids` |
| [Workforce settings](../src/components/portals/admin-workforce-settings.tsx) | [Settings action](../src/app/actions/admin-workforce-settings.ts), [planning helper](../src/lib/workforce-planning.ts) | `update_workforce_planning_settings` -> `workforce_meal_windows`, `platform_settings`; forecast still disconnected |
| [Legacy reassignment](../src/components/portals/admin-occurrence-reassignment.tsx) | [Branching assignment action](../src/app/actions/admin-occurrence.ts#L141) | `reassign_booking_occurrence` -> date override/audit; legacy eligibility/locking |
| [Normalized assignment](../src/components/portals/admin-occurrence-assignment.tsx) | Same action; [admin matcher adapter](../src/lib/database/occurrence-matcher.ts) | `find_available_cooks_for_occurrence`, `assign_booking_occurrence`, `reassign_assigned_booking_occurrence` -> occurrence/event tables |
| [Legacy cook schedule](../src/components/portals/cook-schedule-client.tsx) / customer codes | [Cook visit actions](../src/app/actions/cook-visits.ts), [legacy visit adapter](../src/lib/database/booking-visits.ts) | `ensure_customer_booking_visit`, `mark_cook_booking_visit_arrived`, `verify_cook_booking_visit_otp` -> legacy progress/codes |
| [Occurrence controls](../src/components/portals/occurrence-execution-controls.tsx) | [Execution actions](../src/app/actions/occurrence-execution.ts), [portal reader](../src/lib/database/portal-occurrence-visits.ts) | `accept_occurrence_assignment`, `transition_occurrence_visit`, `admin_transition_occurrence_visit`, `list_portal_occurrence_visits` -> occurrence/progress/events |
| Completed-service views | [Combined history adapter](../src/lib/database/completed-visits.ts) | `my_service_history`, `admin_service_history`; preserve both identities and historical classification |
| No scheduler UI; admin exception views consume results | SQL cron entry, not a second application scheduling engine | `run_recurring_revalidation` -> legacy and normalized revalidation/exception records; configured minutely in migration, current execution UNKNOWN |
| [Monthly estimator](../src/components/portals/monthly-package-estimator.tsx) | `previewMonthlyPackage` in booking actions | Monthly terms/pricing/occurrence-preview RPCs; no reservation |
| No connected review/RISE scheduler UI found | [Duration-review actions](../src/app/actions/rise-duration-reviews.ts); typed preview interfaces | `calculate_visit_duration`, `request_rise_duration_review`, `decide_rise_duration_review`, `preview_rise_subscription_visit_durations`, `calculate_rise_daily_workload`, `preview_rise_daily_schedule`; standalone foundations |

All mutation paths retain the existing [admin](../src/lib/supabase/admin-session.ts), [cook](../src/lib/supabase/cook-session.ts) or [customer](../src/lib/supabase/customer-session.ts) boundary plus SQL grants/RLS/ownership checks. This is a source architecture observation, not an exhaustive runtime authorization certification.

## 5. Known defects, integration gaps and evidence

| ID | Verified finding / uncertainty | Dedicated follow-up |
|---|---|---|
| DEF-01 | [Reserve helper](../src/lib/workforce-planning.ts#L94) divides by `1 - reserve`; [test](../tests/unit/workforce-planning.test.ts#L49) expects 40 demand / 35 available -> 50 required / 15 additional. Approved result is 48 / 13. | Phase 5 reserve correction and business-rule tests. **Unchanged here.** |
| GAP-01 | [Main forecast](../src/components/portals/admin-workforce.tsx#L88) passes null demand/workforce; secondary occurrence calculation passes workforce 0 and hard-coded 20. No 7/15/30-day forecast/confidence pipeline found. | Phase 5; do not treat null as zero or the occurrence-only display as a complete hiring recommendation. |
| GAP-02 | Customer creation writes parents/quotes; repository search found no production insert/materializer for `booking_occurrences`. Its readers and assignment/execution RPCs exist. External/manual population is UNKNOWN. | Phase 4 additive creation integration, idempotency and coexistence acceptance; no backfill authorized. |
| GAP-03 | Dish-based duration/reviews and 480-minute cooking+travel+buffer previews do not drive booking allocation. Current booking uses party-size/configurable duration. | Phase 4 integrate existing primitives into SQL authority; preserve current prices/snapshots and financial boundaries. |
| GAP-04 | [Leave schema/submission/review](../supabase/migrations/20261226001000_cook_leave.sql) has three states, required reason, no duplicate/overlap guard, no preapproval impact gate. [Conflict report](../supabase/migrations/20261226001000_cook_leave.sql#L154) checks approved leave against parent cooks, not all date/occurrence replacements. | Phase 3 extend existing lifecycle and complete impact/override audit; no second leave subsystem. |
| GAP-05 | [Workforce projection](../src/lib/workforce.ts#L149) is not the complete SQL eligibility gate; cooking utilization uses current shift windows, not net travel/buffer/leave-adjusted capacity. | Phase 2 explicit read contracts/labels; Phase 4 complete authoritative checks; Phase 5 agreed capacity denominators. |
| GAP-06 | Parent schedule edits are [protected](../supabase/migrations/20261228001200_parent_occurrence_safeguards.sql#L36); normalized reassignment/cancellation exists but individual rescheduling is missing. | Phase 4 explicit per-visit lifecycle, concurrency and history-preservation tests. |
| DEF-02 | [Overview completion query](../src/app/admin/page.tsx#L44) excludes occurrence IDs; active-profile count is labelled "Approved and available", not request bookability. | Phase 6 metric consistency task using existing history/reporting sources. |
| GAP-07 | [Duration-review actions](../src/app/actions/rise-duration-reviews.ts) have no discovered UI caller; `/admin/duration-reviews` is absent from the [section allowlist](../src/app/admin/[section]/page.tsx#L31). | Phase 4 integrate only the required review journey. |
| VERIFY-01 | Deployed migration ledger/function bodies, cron activity, route completeness, existing-data constraint validity and query performance are UNKNOWN. | Authorized schema-only inspection and later isolated database/concurrency/performance validation; never infer staging from migration filenames. |
| VERIFY-02 | Audit recorded a historical cancellation/legacy-history SQL test failure, not freshly reproduced or proved fixed. Later expiry migration replaces cleanup/parent functions, so the historical result alone does not establish a current failure. | Reproduce on a disposable migrated database before changing cancellation/history logic. |

No future-effective/weekday-specific shift change is approved by this baseline. The audit listed absent capabilities; whether to add them is a policy decision, not an automatic Phase 2 requirement.

## 6. Schema dependencies, migration order and Phase 2-7 dependency map

### Existing migration dependency groups - inspection only

| Order | Existing group / anchors | Why order matters |
|---|---|---|
| A | Identity, areas, addresses, profiles/bookings, catalogue; December 16-22 migrations | Base FKs, ownership, recurrence, progress/codes and settings required by later functions. |
| B | [Duration rules](../supabase/migrations/20261223000100_add_visit_duration_rules.sql), [workload primitive](../supabase/migrations/20261223000200_add_cook_workload_calculation.sql), December 23-24 RISE previews/reviews | Preview functions depend on earlier primitives, period generation and configuration. |
| C | December 26 split availability, coverage/primary locality, planning settings, reschedule recheck, documents and leave | Later function renames depend on the exact earlier signatures; UI/type availability is not proof the schema exists. |
| D | December 27 configurable duration, document expiry, travel/neighbor checks, date reassignment, reconciliation and recurring revalidation | Travel checks need route/settings data; date override readers/matchers require their tables; revalidation requires cron and prior eligibility layers. |
| E | December 28 `0001-0008`: quotes/enforcement, package previews, occurrence identity/events, visit XOR identity | Quote enforcement revokes old public write entry points; normalized execution needs identity and audit prerequisites. |
| F | December 28 `0009-0022`: cross-model matching, assignment, parent guards, portal/reporting, execution, collision/history guards, revalidation, parent-reservation classification/history safeguards | Later replacements modify earlier inner functions; applying only a table migration or an old matcher body is insufficient. |
| G | Remaining December 28 financial/compensation/snapshot foundations and December 29 approval/Test Mode guards | Already reference execution and parent/assignment triggers; preserve these dependencies without changing policy or enabling anything. |

These are dependency groups, **not an execution command or authorization to apply migrations**. There are 105 repository migration files. Determine the actual target ledger and effective definitions first; do not replay, repair history, use `--include-all`, or assume chronological filenames prove application. Old historical staging observations in earlier documents are not current evidence.

Before any later schema-dependent change, verify: migration IDs/order/checksums where available; function signatures/bodies and grants; extensions (`btree_gist`, cron and test-only pgTAP where relevant); actual constraint validation state; existing mixed identities; settings/route coverage; generated types versus actual RPC signatures. New schema, if necessary, must be additive, separately reviewed and rehearsed on a disposable representative database. No migration or backfill is created here.

### Implementation order and gates

```text
Phase 1 approved architecture baseline
  -> Phase 2 shared availability/read contracts and trustworthy inputs
  -> Phase 3 complete leave lifecycle and known-demand impact
  -> Phase 4 integrated duration/workload/occurrence SQL lifecycle
  -> Phase 5 forecasts + corrected reserve + hiring
  -> Phase 6 consistent command-center metrics/alerts
  -> Phase 7 complete acceptance and controlled-release decision
```

| Phase | Actual prerequisites / blockers | Smallest work to accept |
|---|---|---|
| 2 | Phase 1 approval; verify schema used by its readers; resolve necessary availability-change behaviour and metric definitions. | Reuse current loader/helpers/UI and SQL authority; explicit availability versus bookability, unique cook/locality counting and regression contracts. Do not label unfinished workload checks as complete. |
| 3 | Phase 2 staffing inputs; approved cancellation/duplicate/override policy; coverage of both legacy and normalized assignments. | Extend existing leave tables/actions/UI. Show known confirmed/recurring demand impact before approval, preserve confirmed bookings, audit overrides and refresh read projections. Forecast-dependent acceptance needs the decision below. |
| 4 | Phases 2-3 contracts; workload/duration activation and occurrence materialization scope decisions; isolated migration/concurrency evidence. | Connect existing primitives and creation/assignment/execution paths inside SQL transactions. Preserve identity, quote, acceptance/payment and history guards; complete rescheduling. |
| 5 | Phase 2 unique supply, Phase 3 approved absence semantics, Phase 4 complete service/travel intervals and explicit known/planned/unassigned demand. | Reuse peak/interval helpers; correct DEF-01 in its own task; forecast 7/15/30 days with insufficient-data/confidence states, deduplicated supply and locality/window recommendations. |
| 6 | Existing operational views plus accepted Phase 2-5 metric contracts/data. | Correct DEF-02, use combined history and integrate capacity/leave/shortage/hiring views in the existing admin shell. |
| 7 | Required Phase 2-6 behaviour implemented; disposable representative DB and role/provider test setup; reviewed deployment/rollback plan. | Run SQL, concurrency, cross-role browser/API, regression and performance acceptance. Existing green unit/build checks are not a substitute. |

Cross-dependencies: Phase 2 supply and Phase 4 interval data feed Phase 5 directly; Phase 3 approved leave feeds Phases 4-5; Phase 6 consumes all preceding metrics. Tests should accompany each implementation phase; Phase 7 is the final integrated gate, not the first testing activity.

**Phase 3 / Phase 5 tension:** Required preapproval shortage information needs demand assessment before forecasting is implemented. A shared, explicitly labelled known-demand minimum can reuse existing confirmed/recurring schedules without building a second scheduler or claiming a forecast. Approval of that interim meaning is still needed. If full forecast-based shortage assessment is required for Phase 3 acceptance, that acceptance remains blocked pending Phase 5; do not silently reorder phases or declare it complete.

## 7. Remaining decisions genuinely requiring approval

The four ADRs are already approved and are not being reopened.

| Decision | Needed before | Limited question to resolve |
|---|---|---|
| D1 - Availability changes | Affected Phase 2 work | Retain current shared morning/evening windows or authorize flexible/weekday/date-effective changes? What happens when a change conflicts with confirmed future visits? Until approved, preserve current behaviour. |
| D2 - Leave lifecycle and conflict outcome | Phase 3 | Who can cancel pending/approved leave, same-day limits, duplicate/overlap policy, and whether booking/shortage conflicts require rejection or explicit override? Confirm replacement/customer-consent handling without altering confirmed bookings or financial policy. |
| D3 - Interim shortage meaning | Phase 3 acceptance | Accept labelled known-demand minimum impact until Phase 5, or require forecast-based impact and leave Phase 3 acceptance blocked? |
| D4 - Duration/workload activation | Phase 4 | Which new bookings use RISE dish-based duration and operational review? Confirm total daily workload cap and travel/buffer treatment: a 480-minute preview exists, while older requirements mention 420. Existing eight-hour shift and financial/pricing behaviour remain unchanged pending approval. |
| D5 - Occurrence rollout/product scope | Phase 4 | Which future booking types materialize occurrences, rollout cutoff/horizon, and is any legacy backfill allowed? Are once/twice-daily monthly packages in scope? Preserve anchored-monthly legacy semantics. |
| D6 - Forecast policy | Phase 5 | Pooled versus attributed shared-locality capacity, staffing-window definitions, utilization denominator, history sufficiency/confidence and sustained-shortage thresholds. Do not use registered-profile counts or double-count shared cooks. |

No approval is needed to choose a second scheduling engine, discard legacy history or use the incorrect reserve formula: those choices are expressly excluded.

## 8. Phase 1 acceptance checklist and validation

| Acceptance item | Status | Evidence / qualification |
|---|---|---|
| Current branch and dirty-worktree baseline established | COMPLETE | Branch/HEAD above; initial tracked diff SHA-256 `4cde5308ae8d4559326f45812f8b4d6951d641e551544ad53dea0d66098c5cf4`. Excluding the concurrent strategy version-label edit, the final tracked diff matches this baseline. |
| Booking -> allocation -> legacy/normalized execution/history traced | COMPLETE | Source paths, call chains and identity boundaries in sections 1, 3 and 4; no runtime claim. |
| Scheduling/workforce/leave/travel/capacity/reassignment inventory and owners mapped | COMPLETE | Sections 2 and 4 include existing disconnected foundations. |
| Duplicate-looking implementations classified; reuse/retention/deprecation rules recorded | COMPLETE | Section 2; no deletion/refactor performed. |
| Four approved architecture decisions recorded accurately | COMPLETE | ADR-01 through ADR-04; reserve defect unchanged. |
| Integration defects, schema order and unknown assumptions documented | COMPLETE | Sections 5 and 6; existing guards and financial dependencies retained. |
| Phase 2-7 dependencies and genuine decisions identified | COMPLETE | Sections 6 and 7; Phase 3/5 tension explicitly retained, not hidden. |
| Deployed database matches repository and runtime guarantees verified | BLOCKED | UNKNOWN; no live schema/ledger, cron, SQL/concurrency/E2E or performance inspection executed. A separately authorized verification gate is required. |
| Later-phase business-policy decisions resolved | PARTIAL | ADRs approved; D1-D6 require approval only before affected implementation/acceptance. They do not authorize extra Phase 1 work. |
| Boundaries preserved; report-only change | COMPLETE | Only this closure document created; existing worktree left intact. No application/environment operations. |

**Validation performed for this closure:** branch/status/diff fingerprint, isolation of the concurrent strategy-label edit, targeted source and migration reads, symbol references, production occurrence-writer search, and report-link/section checks. No application execution, build, database access, AWS operation or migration command was needed.

**Historical validation, not rerun:** the baseline audit records 416 passing tests, one database-dependent skip, an excluded staging-power test file, passing full lint and non-emitting type-check. SQL/integration/browser/performance suites and deployed schema conformance were not verified. These results do not prove the reserve requirement or production readiness.

**Closure position:** The requested source-level architecture/consolidation documentation is complete and ready for explicit Phase 1 closure approval, with deployment conformance and later-phase gates visible above. No Phase 2 work or defect fix has started. Stop here pending explicit approval.

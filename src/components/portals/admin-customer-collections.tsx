"use client";

import { useActionState, useState } from "react";
import { z } from "zod";
import {
  allocateOccurrenceReceipt,
  recordManualCollection,
  recordQuoteBreakdownObservation,
  releaseOccurrenceReceipt,
  reviewManualCollection,
} from "@/app/actions/admin-customer-collections";
import type { Database } from "@/types/database";

type Collection =
  Database["public"]["Functions"]["admin_manual_customer_collections"]["Returns"][number] & {
    reviewRequestId: string;
    allocationRequestId?: string;
  };
type Allocation =
  Database["public"]["Functions"]["admin_occurrence_receipt_allocations"]["Returns"][number] & {
    releaseRequestId: string;
  };
type Claim =
  Database["public"]["Functions"]["admin_pending_customer_collection_claims"]["Returns"][number];
type Breakdown =
  Database["public"]["Functions"]["admin_quote_breakdown_observations"]["Returns"][number];

const historySchema = z.array(
  z.object({
    event_type: z.string(),
    amount_paise: z.number().nullable(),
    reason: z.string(),
    actor_id: z.string(),
    created_at: z.string(),
    refund_reference: z.string().nullable(),
    post_payout_reviewed: z.boolean(),
  }),
);
const releaseHistorySchema = z.array(
  z.object({
    amount_paise: z.number(),
    reason: z.string(),
    actor_id: z.string(),
    created_at: z.string(),
  }),
);

function amount(paise: number) {
  if (!Number.isSafeInteger(paise)) return "Amount unavailable";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: paise % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(paise / 100);
}

function timestamp(value: string) {
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(new Date(value));
}

function AllocationAdjustment({ allocation }: { allocation: Allocation }) {
  const [state, formAction, pending] = useActionState(
    releaseOccurrenceReceipt,
    {},
  );
  const [offline, setOffline] = useState(false);
  const history = releaseHistorySchema.safeParse(allocation.release_history);
  return (
    <li className="border-border space-y-2 border-t py-3 text-sm">
      <p className="break-all">
        Visit {allocation.occurrence_id} · Provisional gross reference{" "}
        {amount(allocation.amount_paise)}
        {" · "}Released {amount(allocation.released_paise)}
      </p>
      <p className="text-muted-foreground break-words">
        {allocation.reason} · Admin {allocation.actor_id} ·{" "}
        {timestamp(allocation.created_at)} IST
      </p>
      {allocation.source_disputed && (
        <p role="alert">
          Refund or reversal exceeds the remaining receipt. Review and adjust
          this reference.
        </p>
      )}
      {!history.success ? (
        <p role="alert">Adjustment history is unavailable. Contact support.</p>
      ) : (
        history.data.length > 0 && (
          <details>
            <summary className="text-primary cursor-pointer font-semibold">
              Adjustment history
            </summary>
            <ul className="mt-2 space-y-2">
              {history.data.map((event, index) => (
                <li
                  key={`${event.created_at}-${index}`}
                  className="bg-muted rounded-xl p-3 break-words"
                >
                  Released {amount(event.amount_paise)} · {event.reason} · Admin{" "}
                  {event.actor_id}
                  {" · "}
                  {timestamp(event.created_at)} IST
                </li>
              ))}
            </ul>
          </details>
        )
      )}
      {allocation.amount_paise > allocation.released_paise && (
        <form
          action={formAction}
          className="grid gap-2"
          onSubmit={(event) => {
            if (!navigator.onLine) {
              event.preventDefault();
              setOffline(true);
            } else setOffline(false);
          }}
        >
          <input
            type="hidden"
            name="requestId"
            value={allocation.releaseRequestId}
          />
          <input
            type="hidden"
            name="sourceId"
            value={allocation.allocation_id}
          />
          <label
            htmlFor={`release-amount-${allocation.allocation_id}`}
            className="font-bold"
          >
            Amount to release (₹)
          </label>
          <input
            id={`release-amount-${allocation.allocation_id}`}
            name="amount"
            inputMode="decimal"
            required
            className="rg-field"
          />
          <label
            htmlFor={`release-reason-${allocation.allocation_id}`}
            className="font-bold"
          >
            Adjustment reason
          </label>
          <textarea
            id={`release-reason-${allocation.allocation_id}`}
            name="reason"
            minLength={10}
            maxLength={500}
            required
            rows={2}
            className="rg-field"
          />
          <button
            disabled={pending}
            className="rg-action rg-action--secondary justify-self-start disabled:opacity-60"
          >
            {pending ? "Recording…" : "Release reference"}
          </button>
          {(state.message || offline) && (
            <p role={offline || state.status === "error" ? "alert" : "status"}>
              {offline
                ? "You are offline. Reconnect and try again."
                : state.message}
            </p>
          )}
        </form>
      )}
    </li>
  );
}

function ReceiptAllocation({ collection }: { collection: Collection }) {
  const [state, formAction, pending] = useActionState(
    allocateOccurrenceReceipt,
    {},
  );
  const [offline, setOffline] = useState(false);
  if (!collection.allocationRequestId) return null;
  return (
    <form
      action={formAction}
      className="border-border grid gap-2 border-t pt-3"
      onSubmit={(event) => {
        if (!navigator.onLine) {
          event.preventDefault();
          setOffline(true);
        } else setOffline(false);
      }}
    >
      <input
        type="hidden"
        name="requestId"
        value={collection.allocationRequestId}
      />
      <input type="hidden" name="sourceId" value={collection.id} />
      <p className="font-semibold">
        Propose a gross receipt reference for a one-time visit
      </p>
      <p className="text-muted-foreground">
        This is not an eligible funding allocation and does not calculate
        earnings. Tax, discounts and subsidy funding remain unverified.
      </p>
      <label
        htmlFor={`allocation-visit-${collection.id}`}
        className="font-bold"
      >
        Visit ID
      </label>
      <input
        id={`allocation-visit-${collection.id}`}
        name="occurrenceId"
        required
        className="rg-field"
      />
      <label
        htmlFor={`allocation-amount-${collection.id}`}
        className="font-bold"
      >
        Gross amount (₹)
      </label>
      <input
        id={`allocation-amount-${collection.id}`}
        name="amount"
        inputMode="decimal"
        required
        className="rg-field"
      />
      <label
        htmlFor={`allocation-reason-${collection.id}`}
        className="font-bold"
      >
        Allocation reason
      </label>
      <textarea
        id={`allocation-reason-${collection.id}`}
        name="reason"
        minLength={10}
        maxLength={500}
        required
        rows={2}
        className="rg-field"
      />
      <button
        disabled={pending}
        className="rg-action rg-action--secondary justify-self-start disabled:opacity-60"
      >
        {pending ? "Recording…" : "Record gross reference"}
      </button>
      {(state.message || offline) && (
        <p role={offline || state.status === "error" ? "alert" : "status"}>
          {offline
            ? "You are offline. Reconnect and try again."
            : state.message}
        </p>
      )}
    </form>
  );
}

function QuoteBreakdownCapture({
  observations,
  requestId,
}: {
  observations: Breakdown[];
  requestId: string;
}) {
  const [state, formAction, pending] = useActionState(
    recordQuoteBreakdownObservation,
    {},
  );
  const [offline, setOffline] = useState(false);
  return (
    <section className="mt-8" aria-labelledby="breakdown-intake-heading">
      <h3 id="breakdown-intake-heading" className="font-serif text-xl">
        Reported quote breakdowns
      </h3>
      <p className="text-muted-foreground mt-2 text-sm">
        For new one-time quotes only, record amounts from a source. These
        reports are unverified, do not change the quote and cannot fund
        earnings. If any amount is unknown, do not submit.
      </p>
      <form
        action={formAction}
        className="rg-card mt-4 grid max-w-3xl gap-3 p-5"
        onSubmit={(event) => {
          if (!navigator.onLine) {
            event.preventDefault();
            setOffline(true);
          } else setOffline(false);
        }}
      >
        <input type="hidden" name="requestId" value={requestId} />
        <label htmlFor="breakdown-booking" className="text-sm font-bold">
          Booking ID
        </label>
        <input
          id="breakdown-booking"
          name="bookingId"
          required
          className="rg-field"
        />
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor="breakdown-tax" className="text-sm font-bold">
              Reported tax (₹)
            </label>
            <input
              id="breakdown-tax"
              name="tax"
              inputMode="decimal"
              required
              className="rg-field mt-1"
            />
          </div>
          <div>
            <label htmlFor="breakdown-discount" className="text-sm font-bold">
              Reported discount (₹)
            </label>
            <input
              id="breakdown-discount"
              name="discount"
              inputMode="decimal"
              required
              className="rg-field mt-1"
            />
          </div>
          <div>
            <label htmlFor="breakdown-subsidy" className="text-sm font-bold">
              Reported RasoiGo subsidy (₹)
            </label>
            <input
              id="breakdown-subsidy"
              name="subsidy"
              inputMode="decimal"
              required
              className="rg-field mt-1"
            />
          </div>
        </div>
        <label htmlFor="breakdown-source" className="text-sm font-bold">
          Source note
        </label>
        <textarea
          id="breakdown-source"
          name="sourceNote"
          minLength={10}
          maxLength={500}
          required
          rows={2}
          className="rg-field"
        />
        <button
          disabled={pending}
          className="rg-action rg-action--secondary justify-self-start disabled:opacity-60"
        >
          {pending ? "Recording…" : "Record unverified report"}
        </button>
        {(state.message || offline) && (
          <p
            role={offline || state.status === "error" ? "alert" : "status"}
            className="text-sm"
          >
            {offline
              ? "You are offline. Reconnect and try again."
              : state.message}
          </p>
        )}
      </form>
      {observations.length === 0 ? (
        <p className="text-muted-foreground mt-3 text-sm">
          No unverified breakdown reports have been recorded.
        </p>
      ) : (
        <ul className="divide-border border-border mt-3 divide-y rounded-xl border">
          {observations.map((observation) => (
            <li key={observation.id} className="space-y-1 p-4 text-sm">
              <p className="font-semibold">
                Unverified report · Quote{" "}
                {amount(observation.quoted_total_paise)}
              </p>
              <p>
                Tax {amount(observation.claimed_tax_paise)} · Discount{" "}
                {amount(observation.claimed_discount_paise)}
                {" · "}RasoiGo subsidy{" "}
                {amount(observation.claimed_rasoigo_subsidy_paise)}
              </p>
              <p className="text-muted-foreground break-all">
                Booking {observation.booking_id} · Admin {observation.actor_id}
              </p>
              <p className="text-muted-foreground break-words">
                {observation.source_note} · {timestamp(observation.created_at)}{" "}
                IST
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CollectionReview({
  collection,
  allocations,
}: {
  collection: Collection;
  allocations: Allocation[];
}) {
  const [state, formAction, pending] = useActionState(
    reviewManualCollection,
    {},
  );
  const [action, setAction] = useState(
    collection.collection_status === "pending" ? "verified" : "refund",
  );
  const [offline, setOffline] = useState(false);
  const history = historySchema.safeParse(collection.history);
  const actionable =
    collection.collection_status === "pending" ||
    collection.collection_status === "verified";
  const confirmed =
    collection.collection_status === "verified" ||
    collection.collection_status === "reversed";
  const remaining =
    collection.amount_paise -
    collection.refunded_paise -
    collection.reversed_paise;

  return (
    <li className="space-y-3 p-4 text-sm">
      <p className="font-semibold">
        {collection.collection_status === "pending"
          ? "Pending review"
          : collection.collection_status === "verified"
            ? "Receipt verified by admin"
            : collection.collection_status === "rejected"
              ? "Rejected"
              : "Recording reversed"}
        {" · "}
        {amount(collection.amount_paise)}
      </p>
      <p className="text-muted-foreground break-all">
        Booking {collection.booking_id} · Customer{" "}
        {collection.customer_name ?? collection.customer_id}
        {" · "}
        {collection.payment_method === "upi" ? "UPI" : "Bank transfer"}
        {" · Reference "}
        {collection.transaction_reference}
      </p>
      <p className="text-muted-foreground">
        Reported receipt time: {timestamp(collection.received_at)} IST
        {" · Recorded by "}
        {collection.recorded_by} on {timestamp(collection.created_at)} IST
      </p>
      <p className="text-muted-foreground break-words">
        Notes: {collection.notes}
      </p>
      {confirmed && (
        <p>
          Refunds: {amount(collection.refunded_paise)} · Reversed:{" "}
          {amount(collection.reversed_paise)}
          {" · "}Net verified receipt: {amount(remaining)}
        </p>
      )}
      {collection.occurrence_ids.length > 0 && (
        <p className="text-muted-foreground break-all">
          Booking visits: {collection.occurrence_ids.join(", ")}. Receipt
          allocation is not verified.
        </p>
      )}
      {allocations.length > 0 && (
        <details>
          <summary className="text-primary cursor-pointer font-semibold">
            Provisional gross receipt references
          </summary>
          <ul className="mt-2">
            {allocations.map((allocation) => (
              <AllocationAdjustment
                key={allocation.allocation_id}
                allocation={allocation}
              />
            ))}
          </ul>
        </details>
      )}
      {collection.collection_status === "verified" && (
        <ReceiptAllocation collection={collection} />
      )}
      <details>
        <summary className="text-primary cursor-pointer font-semibold">
          Audit history
        </summary>
        {!history.success ? (
          <p role="alert" className="mt-2">
            Audit history is unavailable. Contact support.
          </p>
        ) : history.data.length === 0 ? (
          <p className="text-muted-foreground mt-2">
            No review has been recorded.
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {history.data.map((event, index) => (
              <li
                key={`${event.created_at}-${index}`}
                className="bg-muted rounded-xl p-3 break-words"
              >
                {event.event_type.replaceAll("_", " ")} ·{" "}
                {timestamp(event.created_at)} IST
                {" · Admin "}
                {event.actor_id} · {event.reason}
                {event.amount_paise !== null &&
                  ` · ${amount(event.amount_paise)}`}
                {event.refund_reference &&
                  ` · Reference ${event.refund_reference}`}
                {event.post_payout_reviewed &&
                  " · Post-payout review confirmed"}
              </li>
            ))}
          </ul>
        )}
      </details>
      {actionable && (
        <form
          action={formAction}
          className="border-border grid gap-3 border-t pt-3"
          onSubmit={(event) => {
            if (!navigator.onLine) {
              event.preventDefault();
              setOffline(true);
            } else setOffline(false);
          }}
        >
          <input
            type="hidden"
            name="requestId"
            value={collection.reviewRequestId}
          />
          <input type="hidden" name="collectionId" value={collection.id} />
          <label
            htmlFor={`review-action-${collection.id}`}
            className="font-bold"
          >
            Review action
          </label>
          <select
            id={`review-action-${collection.id}`}
            name="action"
            value={action}
            onChange={(event) => setAction(event.target.value)}
            className="rg-field"
          >
            {collection.collection_status === "pending" ? (
              <>
                <option value="verified">Verify receipt</option>
                <option value="rejected">Reject claim</option>
              </>
            ) : (
              <>
                <option value="refund">Record refund</option>
                <option value="reversed">Reverse recording</option>
              </>
            )}
          </select>
          {action === "refund" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor={`refund-amount-${collection.id}`}
                  className="font-bold"
                >
                  Refund amount (₹)
                </label>
                <input
                  id={`refund-amount-${collection.id}`}
                  name="amount"
                  inputMode="decimal"
                  required
                  className="rg-field mt-1"
                />
              </div>
              <div>
                <label
                  htmlFor={`refund-reference-${collection.id}`}
                  className="font-bold"
                >
                  Refund transaction reference
                </label>
                <input
                  id={`refund-reference-${collection.id}`}
                  name="refundReference"
                  required
                  maxLength={120}
                  className="rg-field mt-1"
                />
              </div>
            </div>
          )}
          <label
            htmlFor={`review-reason-${collection.id}`}
            className="font-bold"
          >
            Reason and bank-review notes
          </label>
          <textarea
            id={`review-reason-${collection.id}`}
            name="reason"
            minLength={10}
            maxLength={500}
            required
            rows={2}
            className="rg-field"
          />
          {(action === "verified" || action === "refund") && (
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                name="bankReview"
                required
                className="mt-1"
              />
              <span>
                I checked the amount and reference against the actual bank
                transaction, not just a customer claim or screenshot.
              </span>
            </label>
          )}
          {(action === "refund" || action === "reversed") && (
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                name="postPayoutReview"
                required
                className="mt-1"
              />
              <span>
                I reviewed existing and unlinked cook payout history for this
                booking.
              </span>
            </label>
          )}
          <button
            disabled={pending}
            className="rg-action rg-action--secondary justify-self-start disabled:opacity-60"
          >
            {pending ? "Recording…" : "Record review"}
          </button>
          {(state.message || offline) && (
            <p role={offline || state.status === "error" ? "alert" : "status"}>
              {offline
                ? "You are offline. Reconnect and try again."
                : state.message}
            </p>
          )}
        </form>
      )}
    </li>
  );
}

export function AdminCustomerCollections({
  collections,
  claims,
  requestId,
  allocations = [],
  breakdowns = [],
  breakdownRequestId,
}: {
  collections: Collection[];
  claims: Claim[];
  requestId: string;
  allocations?: Allocation[];
  breakdowns?: Breakdown[];
  breakdownRequestId?: string;
}) {
  const [state, formAction, pending] = useActionState(
    recordManualCollection,
    {},
  );
  const [offline, setOffline] = useState(false);
  return (
    <section className="mt-8" aria-labelledby="customer-collections-heading">
      <h2 id="customer-collections-heading" className="font-serif text-2xl">
        Customer collections
      </h2>
      <p className="text-muted-foreground mt-2 max-w-3xl text-sm">
        Record UPI or bank transfers for review. Only an admin who checks the
        actual bank transaction can verify a receipt. A reference, screenshot or
        customer claim is not proof. Occurrence earnings remain blocked until
        service value and receipt allocation are verified.
      </p>
      <form
        action={formAction}
        className="rg-card mt-4 grid max-w-3xl gap-4 p-5"
        onSubmit={(event) => {
          if (!navigator.onLine) {
            event.preventDefault();
            setOffline(true);
          } else setOffline(false);
        }}
      >
        <input type="hidden" name="requestId" value={requestId} />
        <div>
          <label htmlFor="collection-booking" className="text-sm font-bold">
            Booking ID
          </label>
          <input
            id="collection-booking"
            name="bookingId"
            required
            className="rg-field mt-1"
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="collection-amount" className="text-sm font-bold">
              Reported amount (₹)
            </label>
            <input
              id="collection-amount"
              name="amount"
              inputMode="decimal"
              required
              className="rg-field mt-1"
            />
          </div>
          <div>
            <label htmlFor="collection-method" className="text-sm font-bold">
              Payment method
            </label>
            <select
              id="collection-method"
              name="paymentMethod"
              className="rg-field mt-1"
            >
              <option value="upi">UPI</option>
              <option value="bank_transfer">Bank transfer</option>
            </select>
          </div>
          <div>
            <label htmlFor="collection-reference" className="text-sm font-bold">
              Transaction reference
            </label>
            <input
              id="collection-reference"
              name="reference"
              maxLength={120}
              required
              className="rg-field mt-1"
            />
          </div>
          <div>
            <label htmlFor="collection-time" className="text-sm font-bold">
              Reported receipt time (IST)
            </label>
            <input
              id="collection-time"
              name="receivedAt"
              type="datetime-local"
              required
              className="rg-field mt-1"
            />
          </div>
        </div>
        <div>
          <label htmlFor="collection-notes" className="text-sm font-bold">
            Internal notes
          </label>
          <textarea
            id="collection-notes"
            name="notes"
            rows={2}
            maxLength={500}
            required
            className="rg-field mt-1"
          />
          <p className="text-muted-foreground mt-1 text-sm">
            Do not enter account numbers, screenshots or passwords.
          </p>
        </div>
        <button
          disabled={pending}
          className="rg-action rg-action--primary justify-self-start disabled:opacity-60"
        >
          {pending ? "Recording…" : "Record for review"}
        </button>
        {(state.message || offline) && (
          <p
            role={offline || state.status === "error" ? "alert" : "status"}
            className="text-sm"
          >
            {offline
              ? "You are offline. Reconnect and try again."
              : state.message}
          </p>
        )}
      </form>
      <h3 className="mt-6 font-serif text-xl">Unverified customer claims</h3>
      {claims.length === 0 ? (
        <p className="text-muted-foreground mt-2 text-sm">
          No unverified claims are available.
        </p>
      ) : (
        <ul className="divide-border border-border mt-3 divide-y rounded-xl border">
          {claims.map((claim) => (
            <li key={claim.id} className="p-4 text-sm break-all">
              Unverified claim · {amount(claim.amount_paise)} ·{" "}
              {claim.claimed_status}
              {" · Booking "}
              {claim.booking_id} · Customer {claim.customer_id}
              {" · "}
              {claim.provider} · Reference {claim.provider_transaction_id}
            </li>
          ))}
        </ul>
      )}
      <h3 className="mt-6 font-serif text-xl">Recorded collections</h3>
      <p className="text-muted-foreground mt-1 text-sm">
        Uncollected and eligible funded amounts are unavailable until tax,
        discounts and visit allocation are established.
      </p>
      {collections.length === 0 ? (
        <p className="text-muted-foreground mt-2 text-sm">
          No collections have been recorded.
        </p>
      ) : (
        <ul className="divide-border border-border mt-3 divide-y rounded-xl border">
          {collections.map((collection) => (
            <CollectionReview
              key={`${collection.id}-${collection.collection_status}`}
              collection={collection}
              allocations={allocations.filter(
                (allocation) => allocation.collection_id === collection.id,
              )}
            />
          ))}
        </ul>
      )}
      {breakdownRequestId && (
        <QuoteBreakdownCapture
          observations={breakdowns}
          requestId={breakdownRequestId}
        />
      )}
    </section>
  );
}

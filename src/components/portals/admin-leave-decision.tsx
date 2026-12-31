"use client";

import { useActionState } from "react";
import {
  overrideCookLeave,
  previewCookLeave,
  reviewCookLeave,
} from "@/app/actions/cook-leave";
import { AvailabilityConflicts } from "@/components/portals/availability-conflicts";

export function AdminLeaveDecision({ id }: { id: string }) {
  const [state, action, pending] = useActionState(reviewCookLeave, {});
  const [previewState, previewAction, checking] = useActionState(
    previewCookLeave,
    {},
  );
  const preview = state.preview ?? previewState.preview;
  const [overrideState, overrideAction, overriding] = useActionState(
    overrideCookLeave,
    {},
  );
  const hasCapacityShortage =
    preview?.impact.some((row) => row.shortage_after > 0) ?? false;
  return (
    <form action={action} className="mt-4 space-y-3">
      <input type="hidden" name="id" value={id} />
      <label htmlFor={`leave-note-${id}`} className="block text-sm font-bold">
        Review note (optional)
      </label>
      <textarea
        id={`leave-note-${id}`}
        name="note"
        maxLength={500}
        className="rg-field"
      />
      {state.message && (
        <p role={state.status === "error" ? "alert" : "status"}>
          {state.message}
        </p>
      )}
      {previewState.message && (
        <p role={previewState.status === "error" ? "alert" : "status"}>
          {previewState.message}
        </p>
      )}
      {overrideState.message && (
        <p role={overrideState.status === "error" ? "alert" : "status"}>
          {overrideState.message}
        </p>
      )}
      {preview && (
        <div className="space-y-3 text-sm">
          <AvailabilityConflicts conflicts={preview.conflicts} />
          <p>
            Paid entitlement: 2 days per calendar month, no carry-forward.
            Classification only; compensation and payouts are unchanged.
          </p>
          <ul>
            {preview.entitlement.map((day) => (
              <li key={day.id}>
                {day.date}: {day.days} days — {day.paid} paid / {day.unpaid}{" "}
                unpaid
              </li>
            ))}
          </ul>
          <p>
            Capacity-qualified cooks include assigned cooks. This is a
            known-booking staffing check, not a forecast or request-specific
            bookability guarantee.
          </p>
          <div className="max-h-72 overflow-auto">
            <table className="w-full text-left">
              <caption className="text-left font-bold">
                Locality/hour staffing impact (20% reserve)
              </caption>
              <thead>
                <tr>
                  {[
                    "Date / locality / hour",
                    "Cooks before → after",
                    "Required",
                    "Shortage before → after",
                  ].map((label) => (
                    <th key={label} className="p-2">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.impact.map((row) => (
                  <tr key={`${row.date}:${row.area_id}:${row.hour}`}>
                    <td className="p-2">
                      {row.date} · {row.locality} · {row.hour}:00
                    </td>
                    <td className="p-2">
                      {row.before} → {row.after}
                    </td>
                    <td className="p-2">{row.required}</td>
                    <td className="p-2">
                      {row.shortage_before} → {row.shortage_after}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          formAction={previewAction}
          disabled={pending || checking}
          className="rg-action rg-action--secondary"
        >
          {checking ? "Checking…" : "Preview staffing and entitlement"}
        </button>
        <button
          name="decision"
          value="approved"
          disabled={
            pending ||
            checking ||
            !preview ||
            preview.conflicts.length > 0 ||
            preview.entitlement.some((day) => day.days <= 0)
          }
          className="rg-action rg-action--primary"
        >
          {pending ? "Saving…" : "Approve"}
        </button>
        {hasCapacityShortage && preview && preview.conflicts.length === 0 && (
          <div className="mt-3 w-full border-t pt-3">
            <label
              htmlFor={`override-reason-${id}`}
              className="block text-sm font-bold"
            >
              Capacity override reason
            </label>
            <textarea
              id={`override-reason-${id}`}
              name="overrideReason"
              minLength={10}
              maxLength={500}
              required
              className="rg-field mt-2"
            />
            <button
              type="submit"
              formAction={overrideAction}
              disabled={overriding}
              className="rg-action rg-action--accent mt-3"
            >
              {overriding
                ? "Recording override…"
                : "Override capacity shortage"}
            </button>
          </div>
        )}
        <button
          name="decision"
          value="rejected"
          disabled={pending || checking}
          className="rg-action"
        >
          Reject
        </button>
      </div>
    </form>
  );
}

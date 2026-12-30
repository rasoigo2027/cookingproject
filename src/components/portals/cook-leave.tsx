"use client";

import { useActionState, useState } from "react";
import { submitCookLeave } from "@/app/actions/cook-leave";
import { WorkforceOfflineNotice } from "@/components/portals/workforce-offline-notice";
import { groupLeaveRequests, leaveRangeWhen } from "@/lib/leave";
import { LeaveCancellation } from "@/components/portals/leave-cancellation";
import type { Database } from "@/types/database";

type Leave = Database["public"]["Tables"]["cook_leave_requests"]["Row"];

export function CookLeave({ requests }: { requests: Leave[] }) {
  const [state, action, pending] = useActionState(submitCookLeave, {});
  const [type, setType] = useState("full");
  const [fields, setFields] = useState({
    date: "",
    until: "",
    start: "",
    end: "",
    reason: "",
  });
  return (
    <section className="rg-card mt-6 max-w-3xl space-y-5 p-5 sm:p-7">
      <h2 className="font-serif text-2xl">Request leave</h2>
      <p className="text-muted-foreground text-sm">
        Use India time. Only approved leave blocks new bookings; existing
        confirmed bookings are protected. Requests may cover up to 31 calendar
        days. Two paid leave days are available each calendar month; partial
        leave uses your saved working hours. Entitlement is allocated only on
        approval, with any excess recorded as unpaid. This does not change
        compensation or payouts.
      </p>
      <WorkforceOfflineNotice />
      <form action={action} className="space-y-4">
        <div>
          <label htmlFor="leave-date" className="font-bold">
            Date
          </label>
          <input
            id="leave-date"
            name="date"
            type="date"
            required
            className="rg-field mt-2"
            value={fields.date}
            onChange={(event) =>
              setFields({
                ...fields,
                date: event.target.value,
                until: fields.until || event.target.value,
              })
            }
          />
        </div>
        {type === "full" ? (
          <div>
            <label htmlFor="leave-until" className="font-bold">
              Through date (inclusive)
            </label>
            <input
              id="leave-until"
              name="until"
              type="date"
              required
              className="rg-field mt-2"
              value={fields.until}
              onChange={(event) =>
                setFields({ ...fields, until: event.target.value })
              }
            />
          </div>
        ) : (
          <input type="hidden" name="until" value={fields.date} />
        )}
        <div>
          <label htmlFor="leave-type" className="font-bold">
            Leave type
          </label>
          <select
            id="leave-type"
            name="type"
            className="rg-field mt-2"
            value={type}
            onChange={(event) => setType(event.target.value)}
          >
            <option value="full">Full day</option>
            <option value="partial">Part of the day</option>
          </select>
        </div>
        {type === "partial" && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="leave-start" className="font-bold">
                From
              </label>
              <input
                id="leave-start"
                name="start"
                type="time"
                required
                className="rg-field mt-2"
                value={fields.start}
                onChange={(event) =>
                  setFields({ ...fields, start: event.target.value })
                }
              />
            </div>
            <div>
              <label htmlFor="leave-end" className="font-bold">
                Until
              </label>
              <input
                id="leave-end"
                name="end"
                type="time"
                required
                className="rg-field mt-2"
                value={fields.end}
                onChange={(event) =>
                  setFields({ ...fields, end: event.target.value })
                }
              />
            </div>
          </div>
        )}
        <div>
          <label htmlFor="leave-reason" className="font-bold">
            Reason (optional)
          </label>
          <textarea
            id="leave-reason"
            name="reason"
            maxLength={500}
            className="rg-field mt-2"
            value={fields.reason}
            onChange={(event) =>
              setFields({ ...fields, reason: event.target.value })
            }
          />
        </div>
        {state.message && (
          <p
            role={state.status === "error" ? "alert" : "status"}
            className="text-sm"
          >
            {state.message}
          </p>
        )}
        <button className="rg-action rg-action--primary" disabled={pending}>
          {pending ? "Submitting…" : "Submit leave request"}
        </button>
      </form>
      <h3 className="font-bold">Your leave requests</h3>
      {requests.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No requests yet. Use the form above to request leave.
        </p>
      ) : (
        <ul className="space-y-3">
          {groupLeaveRequests(requests).map((group) => {
            const request = group[0];
            return (
              <li
                key={request.id}
                className="border-border rounded-xl border p-4 text-sm"
              >
                <p className="font-bold">{leaveRangeWhen(group)}</p>
                <p>Status: {request.status}</p>
                <p>
                  {group.some(
                    (row) => row.entitlement_status === "unclassified",
                  )
                    ? "Historical entitlement: unclassified"
                    : request.entitlement_status === "classified"
                      ? `Recorded paid days: ${group.reduce((sum, row) => sum + row.paid_days, 0)} · Unpaid days: ${group.reduce((sum, row) => sum + row.unpaid_days, 0)}`
                      : "Paid/unpaid entitlement will be calculated on approval."}
                </p>
                {request.review_note && (
                  <p>Admin note: {request.review_note}</p>
                )}
                {request.cancelled_at && (
                  <p>
                    Cancelled on{" "}
                    {new Date(request.cancelled_at).toLocaleDateString(
                      "en-IN",
                      { timeZone: "Asia/Kolkata" },
                    )}
                  </p>
                )}
                {request.status === "pending" && (
                  <LeaveCancellation id={request.id} />
                )}
                {request.status === "approved" && (
                  <p>
                    Only an admin can cancel before the entire period starts.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

"use client";

import { useActionState, useState } from "react";
import {
  findOccurrenceCooks,
  reassignOccurrence,
} from "@/app/actions/admin-occurrence";

type Occurrence = {
  id: string;
  booking_id: string;
  service_date: string;
  start_time: string;
  end_time: string;
  duration_minutes: number;
  status: "planned" | "scheduled" | "completed" | "cancelled";
  assigned_cook_id: string | null;
};

export function AdminOccurrenceAssignment({
  occurrence,
  assignedCook,
  bookingConfirmed,
}: {
  occurrence: Occurrence;
  assignedCook: string | null;
  bookingConfirmed: boolean;
}) {
  const [matches, matchAction, matching] = useActionState(
    findOccurrenceCooks,
    {},
  );
  const [assignment, assignAction, assigning] = useActionState(
    reassignOccurrence,
    {},
  );
  const [matchRevision, setMatchRevision] = useState(0);
  const [assignmentRevision, setAssignmentRevision] = useState<number | null>(
    null,
  );
  const [selectedCook, setSelectedCook] = useState("");
  const [reason, setReason] = useState("");
  const needsRecheck =
    assignment.status === "error" && assignmentRevision === matchRevision;
  const canAssign =
    bookingConfirmed &&
    occurrence.status === "planned" &&
    occurrence.assigned_cook_id === null &&
    assignment.status !== "success";
  const id = `visit-${occurrence.id}`;
  const date = new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeZone: "Asia/Kolkata",
  }).format(new Date(`${occurrence.service_date}T00:00:00+05:30`));

  return (
    <article className="border-border rounded-xl border p-4">
      <h4 className="font-semibold">{date}</h4>
      <p className="text-muted-foreground mt-1 text-sm">
        {occurrence.start_time.slice(0, 5)}–{occurrence.end_time.slice(0, 5)}{" "}
        IST
        {" · "}
        {occurrence.duration_minutes} minutes
      </p>
      <p className="mt-2 text-sm">
        Status: {occurrence.status} · Cook:{" "}
        {assignedCook ??
          (occurrence.assigned_cook_id
            ? "Cook details unavailable"
            : "Not assigned")}
      </p>
      {assignment.message &&
        (assignment.status === "success" || needsRecheck) && (
          <p
            id={`${id}-result`}
            role={assignment.status === "error" ? "alert" : "status"}
            className="mt-3 text-sm font-semibold"
          >
            {assignment.message}
          </p>
        )}
      {!bookingConfirmed && (
        <p className="text-muted-foreground mt-3 text-sm">
          Assignment is unavailable because this booking is not confirmed.
        </p>
      )}
      {bookingConfirmed &&
        occurrence.status === "planned" &&
        occurrence.assigned_cook_id !== null && (
          <p className="text-muted-foreground mt-3 text-sm">
            This visit already has a cook. Contact support to change it.
          </p>
        )}
      {canAssign && (
        <div className="mt-4 space-y-3">
          <p className="text-muted-foreground text-sm">
            Occurrence visits are not yet available in the cook schedule or
            visit verification.
          </p>
          <form
            action={matchAction}
            onSubmit={() => {
              setMatchRevision((revision) => revision + 1);
              setSelectedCook("");
            }}
          >
            <input
              type="hidden"
              name="bookingId"
              value={occurrence.booking_id}
            />
            <input type="hidden" name="occurrenceId" value={occurrence.id} />
            <button
              type="submit"
              disabled={matching || assigning}
              className="rg-action rg-action--secondary"
            >
              {matching ? "Checking availability…" : "Check eligible cooks"}
            </button>
          </form>
          {matches.message && (
            <p
              role={matches.status === "error" ? "alert" : "status"}
              className="text-sm"
            >
              {matches.message}
            </p>
          )}
          {matches.status === "success" &&
            !!matches.cooks?.length &&
            !needsRecheck && (
              <form
                action={assignAction}
                onSubmit={() => setAssignmentRevision(matchRevision)}
                className="grid gap-3"
              >
                <input
                  type="hidden"
                  name="bookingId"
                  value={occurrence.booking_id}
                />
                <input
                  type="hidden"
                  name="occurrenceId"
                  value={occurrence.id}
                />
                <input
                  type="hidden"
                  name="serviceDate"
                  value={occurrence.service_date}
                />
                <div>
                  <label htmlFor={`${id}-cook`} className="text-sm font-bold">
                    Eligible cook
                  </label>
                  <select
                    id={`${id}-cook`}
                    name="cookId"
                    required
                    value={selectedCook}
                    onChange={(event) => setSelectedCook(event.target.value)}
                    className="rg-field mt-2"
                  >
                    <option value="">Choose a cook</option>
                    {matches.cooks.map((cook) => (
                      <option key={cook.id} value={cook.id}>
                        {cook.displayName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor={`${id}-reason`} className="text-sm font-bold">
                    Assignment reason
                  </label>
                  <textarea
                    id={`${id}-reason`}
                    name="reason"
                    required
                    maxLength={500}
                    rows={2}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    className="rg-field mt-2"
                  />
                </div>
                <button
                  type="submit"
                  disabled={
                    assigning ||
                    matching ||
                    !matches.cooks.some((cook) => cook.id === selectedCook)
                  }
                  className="rg-action rg-action--primary justify-self-start"
                >
                  {assigning ? "Assigning…" : "Assign cook"}
                </button>
                <p className="text-muted-foreground text-sm">
                  Availability is checked again when you assign.
                </p>
              </form>
            )}
        </div>
      )}
    </article>
  );
}

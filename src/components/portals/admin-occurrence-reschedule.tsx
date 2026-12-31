"use client";

import { useActionState, useState } from "react";
import {
  previewOccurrenceReschedule,
  rescheduleOccurrence,
} from "@/app/actions/admin-occurrence";
import { WorkforceOfflineNotice } from "@/components/portals/workforce-offline-notice";

export function AdminOccurrenceReschedule({
  occurrence,
}: {
  occurrence: {
    id: string;
    booking_id: string;
    service_date: string;
    start_time: string;
    assigned_cook_id: string | null;
    duration_minutes: number;
  };
}) {
  const [preview, previewAction, previewing] = useActionState(
    previewOccurrenceReschedule,
    {},
  );
  const [saved, saveAction, saving] = useActionState(rescheduleOccurrence, {});
  const [date, setDate] = useState(occurrence.service_date);
  const [start, setStart] = useState(occurrence.start_time.slice(0, 5));
  const [cook, setCook] = useState(occurrence.assigned_cook_id ?? "");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [saveRevision, setSaveRevision] = useState<number | null>(null);
  const fresh =
    preview.previewKey === `${date}|${start}` &&
    !(saved.status === "error" && saveRevision === revision);
  const matches = fresh ? (preview.preview?.cooks ?? []) : [];
  const canSave =
    matches.some((candidate) => candidate.id === cook) &&
    confirmed &&
    reason.trim() &&
    !(saved.status === "success" && saveRevision === revision);
  return (
    <details className="border-border mt-4 min-w-0 border-t pt-3">
      <summary className="text-primary flex min-h-11 cursor-pointer items-center font-semibold">
        Reschedule this individual visit
      </summary>
      <p className="text-muted-foreground mt-2 text-sm">
        Admin only. Cooking duration stays {occurrence.duration_minutes}{" "}
        minutes. The recurring parent and other confirmed visits are not
        changed.
      </p>
      <WorkforceOfflineNotice />
      <form
        action={previewAction}
        className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2"
      >
        <input type="hidden" name="bookingId" value={occurrence.booking_id} />
        <input type="hidden" name="occurrenceId" value={occurrence.id} />
        <label className="text-sm font-semibold">
          Replacement date
          <input
            type="date"
            name="date"
            required
            value={date}
            onChange={(event) => {
              setDate(event.target.value);
              setConfirmed(false);
            }}
            className="rg-field mt-2"
          />
        </label>
        <label className="text-sm font-semibold">
          Requested start (IST)
          <input
            type="time"
            name="start"
            required
            value={start}
            onChange={(event) => {
              setStart(event.target.value);
              setConfirmed(false);
            }}
            className="rg-field mt-2"
          />
        </label>
        <button
          className="rg-action justify-self-start"
          disabled={previewing || saving}
          onClick={() => {
            setRevision((value) => value + 1);
            setConfirmed(false);
          }}
        >
          {previewing
            ? "Checking replacement…"
            : "Preview replacement availability"}
        </button>
      </form>
      {preview.message && (
        <p role="alert" className="mt-3 text-sm">
          {preview.message}
        </p>
      )}
      {fresh && preview.preview && (
        <div className="mt-3 text-sm">
          <p>
            Replacement: {preview.preview.date} ·{" "}
            {preview.preview.start.slice(0, 5)}–
            {preview.preview.end.slice(0, 5)} IST
          </p>
          {preview.preview.conflicts.length > 0 && (
            <ul
              className="mt-2 list-inside list-disc"
              aria-label="Current cook conflicts"
            >
              {preview.preview.conflicts.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          )}
          {preview.preview.current_capacity && (
            <p className="mt-2">
              Current cook: cooking{" "}
              {preview.preview.current_capacity.cooking_minutes} min · travel{" "}
              {preview.preview.current_capacity.travel_minutes ?? "unknown"} min
              · buffer {preview.preview.current_capacity.buffer_minutes} min ·
              capacity {preview.preview.current_capacity.capacity_minutes} min
              (daily maximum 480).
            </p>
          )}
          {matches.length === 0 && (
            <p className="mt-2">
              No replacement cook is bookable. Resolve coverage, leave, working
              hours or travel and preview again.
            </p>
          )}
        </div>
      )}
      <form
        action={saveAction}
        onSubmit={() => setSaveRevision(revision)}
        className="mt-4 grid min-w-0 gap-3"
      >
        {Object.entries({
          bookingId: occurrence.booking_id,
          occurrenceId: occurrence.id,
          expectedDate: occurrence.service_date,
          expectedStart: occurrence.start_time,
          expectedCookId: occurrence.assigned_cook_id ?? "",
          date,
          start,
        }).map(([name, value]) => (
          <input type="hidden" key={name} name={name} value={value} />
        ))}
        <label className="text-sm font-semibold">
          Bookable cook
          <select
            name="cookId"
            required
            className="rg-field mt-2"
            value={cook}
            disabled={!fresh || previewing || saving}
            onChange={(event) => {
              setCook(event.target.value);
              setConfirmed(false);
            }}
          >
            <option value="">Choose a verified available cook</option>
            {matches.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.display_name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm font-semibold">
          Reason for this change
          <textarea
            name="reason"
            required
            maxLength={500}
            className="rg-field mt-2"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input
            type="checkbox"
            name="confirmed"
            value="yes"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          Confirm this individual schedule and cook change.
        </label>
        <button
          className="rg-action justify-self-start"
          disabled={!canSave || saving || previewing}
        >
          {saving ? "Saving visit…" : "Save individual visit"}
        </button>
      </form>
      {saved.message && (
        <p
          role={saved.status === "error" ? "alert" : "status"}
          className="mt-3 text-sm"
        >
          {saved.message}
        </p>
      )}
    </details>
  );
}

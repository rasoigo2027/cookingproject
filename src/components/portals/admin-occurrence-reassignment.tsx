"use client";

import { useActionState, useState } from "react";
import {
  reassignOccurrence,
  previewLegacyOccurrenceReplacement,
} from "@/app/actions/admin-occurrence";
import { WorkforceOfflineNotice } from "@/components/portals/workforce-offline-notice";

export function AdminOccurrenceReassignment({
  bookingId,
  cooks,
  serviceDate,
}: {
  bookingId: string;
  cooks: { id: string; display_name: string }[];
  serviceDate?: string;
}) {
  const [state, action, pending] = useActionState(reassignOccurrence, {});
  const [preview, previewAction, previewing] = useActionState(
    previewLegacyOccurrenceReplacement,
    {},
  );
  const [date, setDate] = useState(serviceDate ?? "");
  const [cookId, setCookId] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [saveRevision, setSaveRevision] = useState<number | null>(null);
  const fresh =
    preview.previewKey === date &&
    !(state.status === "error" && saveRevision === revision);
  const replacements = fresh
    ? preview.preview?.cooks.filter(
        (cook) => cook.id !== preview.preview?.current_cook_id,
      )
    : [];
  const id = `occurrence-${bookingId}-${serviceDate ?? "series"}`;
  return (
    <details className="border-border mt-5 border-t pt-4">
      <summary className="text-primary flex min-h-11 cursor-pointer items-center font-semibold">
        Reassign a legacy visit
      </summary>
      <WorkforceOfflineNotice />
      <form action={previewAction} className="mt-4 grid gap-4">
        <input type="hidden" name="bookingId" value={bookingId} />
        <p className="text-muted-foreground text-sm">
          Only dates still using legacy visits can change here. Use the
          individual visit controls for materialized dates. Preview replacements
          before saving; confirmed bookings and history stay protected.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={`${id}-date`} className="text-sm font-bold">
              Visit date
            </label>
            <input
              id={`${id}-date`}
              name="serviceDate"
              type="date"
              value={date}
              onChange={(event) => {
                setDate(event.target.value);
                setConfirmed(false);
                setCookId("");
              }}
              required
              className="rg-field mt-2"
            />
          </div>
        </div>
        <button
          className="rg-action justify-self-start"
          disabled={pending || previewing}
          onClick={() => {
            setRevision((value) => value + 1);
            setConfirmed(false);
            setCookId("");
          }}
        >
          {previewing ? "Checking replacements…" : "Preview replacements"}
        </button>
      </form>
      {preview.message && (
        <p role="alert" className="mt-3 text-sm">
          {preview.message}
        </p>
      )}
      {fresh && preview.preview && (
        <div className="bg-muted mt-3 rounded-xl p-3 text-sm">
          <p>
            Current cook:{" "}
            {cooks.find((cook) => cook.id === preview.preview?.current_cook_id)
              ?.display_name ?? preview.preview.current_cook_id}
          </p>
          <p>
            Cooking {preview.preview.current_capacity.cooking_minutes} min ·
            Travel{" "}
            {preview.preview.current_capacity.travel_minutes ?? "unknown"} min ·
            Buffer {preview.preview.current_capacity.buffer_minutes} min · Total{" "}
            {preview.preview.current_capacity.total_minutes ?? "unknown"} /{" "}
            {preview.preview.current_capacity.capacity_minutes} min (daily cap
            480).
          </p>
          {preview.preview.conflicts.map((conflict) => (
            <p key={conflict} role="alert" className="mt-2">
              {conflict}
            </p>
          ))}
          {replacements?.length === 0 && (
            <p className="mt-2">
              No replacement meets eligibility, locality, working-window, leave,
              travel, buffer and workload rules. Review capacity and preview
              again.
            </p>
          )}
        </div>
      )}
      <form
        action={action}
        onSubmit={() => setSaveRevision(revision)}
        className="mt-4 grid min-w-0 gap-4"
      >
        <input type="hidden" name="bookingId" value={bookingId} />
        <input type="hidden" name="serviceDate" value={date} />
        <input
          type="hidden"
          name="expectedCookId"
          value={fresh ? (preview.preview?.current_cook_id ?? "") : ""}
        />
        <div>
          <label htmlFor={`${id}-cook`} className="text-sm font-bold">
            Replacement cook
          </label>
          <select
            id={`${id}-cook`}
            name="cookId"
            required
            value={cookId}
            onChange={(event) => {
              setCookId(event.target.value);
              setConfirmed(false);
            }}
            disabled={!fresh || pending || previewing}
            className="rg-field mt-2"
          >
            <option value="">Choose a cook</option>
            {replacements?.map((cook) => (
              <option key={cook.id} value={cook.id}>
                {cook.display_name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-reason`} className="text-sm font-bold">
            Reason
          </label>
          <textarea
            id={`${id}-reason`}
            name="reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            required
            maxLength={500}
            rows={2}
            className="rg-field mt-2"
          />
        </div>
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input
            type="checkbox"
            name="confirmed"
            value="yes"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
            disabled={!fresh || pending || previewing}
            className="size-5 shrink-0"
          />
          I confirm the previewed replacement for this legacy visit.
        </label>
        {state.message && (
          <p
            role={state.status === "error" ? "alert" : "status"}
            className="text-sm"
          >
            {state.message}
          </p>
        )}
        <button
          type="submit"
          disabled={
            pending ||
            previewing ||
            !fresh ||
            !confirmed ||
            !cookId ||
            !reason.trim()
          }
          className="rg-action rg-action--secondary justify-self-start"
        >
          {pending ? "Reassigning…" : "Reassign visit"}
        </button>
      </form>
    </details>
  );
}

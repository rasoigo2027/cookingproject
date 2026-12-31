"use client";

import { useActionState, useState } from "react";
import {
  materializeBookingOccurrences,
  previewBookingOccurrences,
} from "@/app/actions/admin-occurrence";
import { WorkforceOfflineNotice } from "@/components/portals/workforce-offline-notice";

export function AdminBookingMaterialization({
  bookingId,
  missingVisits,
  horizonUntil,
  confirmedCook,
}: {
  bookingId: string;
  missingVisits: number;
  horizonUntil: string;
  confirmedCook: string;
}) {
  const [preview, previewAction, previewing] = useActionState(
    previewBookingOccurrences,
    {},
  );
  const [saved, saveAction, saving] = useActionState(
    materializeBookingOccurrences,
    {},
  );
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [saveRevision, setSaveRevision] = useState<number | null>(null);
  const result =
    saveRevision === revision && saved.preview
      ? saved.preview
      : preview.preview;
  const fresh = !(saved.status === "error" && saveRevision === revision);
  return (
    <section
      className="border-border mt-5 min-w-0 border-t pt-4"
      aria-label="Future visit materialization"
    >
      <h3 className="font-semibold">Future scheduling coverage</h3>
      <p className="mt-2 text-sm">
        {missingVisits} future visits not materialized. Recurring horizon:
        through {horizonUntil} (28 days). Legacy reservations beyond the horizon
        remain unchanged.
      </p>
      <p className="text-muted-foreground mt-2 text-sm">
        Preview before confirming. Existing assignments, execution and history
        are protected. Failed dates retain their legacy reservation and can be
        retried safely. No scheduled refresh or revalidation is enabled.
      </p>
      <WorkforceOfflineNotice />
      <form action={previewAction} className="mt-3">
        <input type="hidden" name="bookingId" value={bookingId} />
        <button
          className="rg-action"
          disabled={previewing || saving}
          onClick={() => {
            setConfirmed(false);
            setRevision((value) => value + 1);
          }}
        >
          {previewing ? "Checking future visits…" : "Preview future visits"}
        </button>
      </form>
      {preview.message && (
        <p role="alert" className="mt-3 text-sm">
          {preview.message}
        </p>
      )}
      {result && (
        <>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <caption className="mb-2 text-left">
                Proposed visits and protected reservations
              </caption>
              <thead>
                <tr>
                  {["Date", "Time (IST)", "Confirmed cook", "Result"].map(
                    (label) => (
                      <th key={label} className="border-border border-b p-2">
                        {label}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {result.visits.map((visit) => (
                  <tr key={`${visit.date}-${visit.start}`}>
                    <td className="border-border border-b p-2">{visit.date}</td>
                    <td className="border-border border-b p-2">
                      {visit.start.slice(0, 5)}–{visit.end.slice(0, 5)}
                    </td>
                    <td className="border-border border-b p-2 break-all">
                      {confirmedCook}
                      <span className="text-muted-foreground mt-1 block text-xs">
                        {visit.cook_id}
                      </span>
                    </td>
                    <td className="border-border border-b p-2">
                      {visit.status}
                      {visit.reason && <p>{visit.reason}</p>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {result.visits.length === 0 && (
            <p className="mt-3 text-sm">
              No eligible future dates fall within this horizon. Legacy
              reservations remain protected.
            </p>
          )}
          <form
            action={saveAction}
            onSubmit={() => setSaveRevision(revision)}
            className="mt-4 grid min-w-0 gap-3"
          >
            <input type="hidden" name="bookingId" value={bookingId} />
            <input type="hidden" name="signature" value={result.signature} />
            <label className="text-sm font-semibold">
              Reason
              <textarea
                name="reason"
                required
                maxLength={500}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                className="rg-field mt-2"
              />
            </label>
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                name="confirmed"
                value="yes"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
                disabled={!fresh || saving || previewing}
              />
              I confirm these proposed visits. Do not change existing confirmed
              reservations.
            </label>
            <button
              className="rg-action justify-self-start"
              disabled={
                saving ||
                previewing ||
                !confirmed ||
                !fresh ||
                !reason.trim() ||
                !result.visits.some((visit) => visit.status === "ready")
              }
            >
              {saving ? "Materializing…" : "Materialize eligible visits"}
            </button>
          </form>
        </>
      )}
      {saved.message && (
        <p
          role={saved.status === "error" ? "alert" : "status"}
          className="mt-3 text-sm"
        >
          {saved.message}
        </p>
      )}
    </section>
  );
}

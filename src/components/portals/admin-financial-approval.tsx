"use client";

import { useActionState } from "react";
import { changeFinancialApproval } from "@/app/actions/admin-financial-approval";
import type { Database } from "@/types/database";

type Approval = Database["public"]["Functions"]["admin_financial_approval_status"]["Returns"][number];
type Event = Database["public"]["Functions"]["admin_financial_approval_history"]["Returns"][number];

function Feedback({ state }: { state: { status?: "success" | "error"; message?: string } }) {
  if (!state.message) return null;
  return <p role={state.status === "error" ? "alert" : "status"} className="bg-muted rounded-xl p-3 text-sm">{state.message}</p>;
}

export function AdminFinancialApproval({
  approval,
  events,
  canManage,
  approveRequestId,
  revokeRequestId,
}: {
  approval: Approval;
  events: Event[];
  canManage: boolean;
  approveRequestId: string;
  revokeRequestId: string;
}) {
  const [approveState, approveAction, approving] = useActionState(changeFinancialApproval, {});
  const [revokeState, revokeAction, revoking] = useActionState(changeFinancialApproval, {});
  const label = approval.active
    ? "Approval active"
    : approval.status === "APPROVED"
      ? "Approval not yet effective"
      : approval.status === "REVOKED"
        ? "Approval revoked"
        : "Not approved";

  return (
    <section className="rg-card mt-8 space-y-4 p-6" aria-labelledby="financial-approval-title">
      <div>
        <h2 id="financial-approval-title" className="font-serif text-2xl">Financial approval</h2>
        <p className="mt-2 font-semibold">{label}</p>
        {approval.effective_at && (
          <p className="text-muted-foreground mt-1 text-sm">
            Effective {new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(approval.effective_at))}
          </p>
        )}
        <p className="text-muted-foreground mt-1 text-sm">
          Without active documented approval, collection verification and new offline payout records are blocked.
          Individual visit earnings and payouts remain blocked separately.
        </p>
      </div>
      {!canManage ? (
        <p className="text-muted-foreground text-sm">
          Only a separately authorized financial approver can record or revoke approval.
        </p>
      ) : approval.status !== "APPROVED" ? (
        <form action={approveAction} className="grid gap-4 sm:grid-cols-2">
          <input type="hidden" name="requestId" value={approveRequestId} />
          <input type="hidden" name="revision" value={approval.revision} />
          <input type="hidden" name="action" value="approve" />
          <div>
            <label htmlFor="approval-approver" className="text-sm font-bold">Approver identity</label>
            <input id="approval-approver" name="approverIdentity" className="rg-field mt-2" minLength={2} maxLength={200} required />
          </div>
          <div>
            <label htmlFor="approval-reference" className="text-sm font-bold">Approval evidence reference</label>
            <input id="approval-reference" name="reference" className="rg-field mt-2" minLength={2} maxLength={200} required />
          </div>
          <div>
            <label htmlFor="approval-effective" className="text-sm font-bold">Effective date and time (India)</label>
            <input id="approval-effective" name="effectiveAt" type="datetime-local" className="rg-field mt-2" required />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="approval-reason" className="text-sm font-bold">Reason</label>
            <textarea id="approval-reason" name="reason" className="rg-field mt-2" minLength={10} maxLength={500} required />
          </div>
          <div className="sm:col-span-2">
            <Feedback state={approveState} />
            <button type="submit" disabled={approving || revoking} className="rg-action rg-action--primary mt-3 disabled:opacity-60">
              {approving ? "Recording…" : "Record documented approval"}
            </button>
          </div>
        </form>
      ) : (
        <form action={revokeAction} className="max-w-2xl space-y-3">
          <input type="hidden" name="requestId" value={revokeRequestId} />
          <input type="hidden" name="revision" value={approval.revision} />
          <input type="hidden" name="action" value="revoke" />
          <label htmlFor="revocation-reason" className="text-sm font-bold">Reason for revocation</label>
          <textarea id="revocation-reason" name="reason" className="rg-field" minLength={10} maxLength={500} required />
          <Feedback state={revokeState} />
          <button type="submit" disabled={approving || revoking} className="rg-action rg-action--primary disabled:opacity-60">
            {revoking ? "Revoking…" : "Revoke approval"}
          </button>
        </form>
      )}
      <details>
        <summary className="cursor-pointer font-semibold">Recent financial approval activity</summary>
        {events.length === 0 ? (
          <p className="text-muted-foreground mt-2 text-sm">No approval activity yet.</p>
        ) : (
          <ol className="divide-border mt-2 divide-y">
            {events.map((event) => (
              <li key={event.id} className="space-y-1 py-3 text-sm">
                <p className="font-semibold">{event.event_type.replaceAll("_", " ")}</p>
                <p className="text-muted-foreground">
                  {new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(event.created_at))}
                  {" · Actor "}{event.actor_id}
                </p>
                <p className="break-words">{event.reason}</p>
                {event.target_id && <p className="break-all">Related record: {event.target_id}</p>}
                {event.approver_identity && <p className="break-words">Approver: {event.approver_identity}</p>}
                {event.approval_reference && <p className="break-words">Reference: {event.approval_reference}</p>}
                {event.previous_value !== null && event.new_value !== null && (
                  <p>Previous: {event.previous_value}% · Updated: {event.new_value}%</p>
                )}
              </li>
            ))}
          </ol>
        )}
      </details>
    </section>
  );
}

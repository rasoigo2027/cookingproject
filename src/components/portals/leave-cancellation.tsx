"use client";

import { useActionState } from "react";
import { cancelAdminLeave, cancelCookLeave } from "@/app/actions/cook-leave";

export function LeaveCancellation({
  id,
  admin = false,
}: {
  id: string;
  admin?: boolean;
}) {
  const [state, action, pending] = useActionState(
    admin ? cancelAdminLeave : cancelCookLeave,
    {},
  );
  return (
    <form action={action} className="mt-3">
      <input type="hidden" name="id" value={id} />
      <button disabled={pending} className="rg-action rg-action--secondary">
        {pending ? "Cancelling…" : "Cancel leave"}
      </button>
      {state.message && (
        <p
          role={state.status === "error" ? "alert" : "status"}
          className="mt-2 text-sm"
        >
          {state.message}
        </p>
      )}
    </form>
  );
}

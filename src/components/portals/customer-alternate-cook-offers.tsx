"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { acceptAlternateCook } from "@/app/actions/customer-bookings";

export function CustomerAlternateCookOffers({
  bookingId,
  occurrenceId,
  offers,
}: {
  bookingId: string;
  occurrenceId: string;
  offers: { id: string; offered_cook_id: string; reason: string; cook_name: string }[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  if (offers.length === 0) return null;

  return (
    <section className="border-primary bg-muted mt-4 rounded-xl border p-4">
      <p className="text-sm font-bold">A different cook is available</p>
      <p className="text-muted-foreground mt-1 text-sm">
        Your original cook is unavailable. Choose an eligible alternate before
        the assignment is locked.
      </p>
      <div className="mt-3 grid gap-2">
        {offers.map((offer) => (
          <button
            key={offer.id}
            type="button"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const result = await acceptAlternateCook({
                  bookingId,
                  occurrenceId,
                  offeredCookId: offer.offered_cook_id,
                });
                if (result.error) {
                  window.alert(result.error);
                  return;
                }
                router.refresh();
              })
            }
            className="border-border bg-background hover:border-primary focus-visible:outline-primary min-h-11 rounded-xl border px-4 py-3 text-left text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            Use {offer.cook_name}
          </button>
        ))}
      </div>
    </section>
  );
}

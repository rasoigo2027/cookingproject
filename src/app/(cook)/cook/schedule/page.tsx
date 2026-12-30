import { CookSchedule } from "@/components/portals/cook-schedule";
import { PortalShell } from "@/components/portals/portal-shell";
import { listCookSchedule } from "@/lib/database/cook-bookings";
import { requireCookSession } from "@/lib/supabase/cook-session";
import { listPortalOccurrenceVisits } from "@/lib/database/portal-occurrence-visits";
import { listBookingPaymentSummaries } from "@/lib/database/booking-payments";
import { BookingPaymentRemark } from "@/components/portals/booking-payment-remark";

export default async function CookSchedulePage() {
  const { supabase, userId } = await requireCookSession();
  const [scheduleResult, visitsResult] = await Promise.all([
    listCookSchedule(supabase, userId),
    listPortalOccurrenceVisits(supabase),
  ]);

  if (scheduleResult.error) {
    throw new Error("Unable to load your cook schedule.", {
      cause: scheduleResult.error,
    });
  }
  if (visitsResult.error)
    throw new Error("Unable to load visit progress.", {
      cause: visitsResult.error,
    });
  const completedVisits = (visitsResult.data ?? []).filter(
    (visit) =>
      visit.assigned_cook_id === userId &&
      visit.occurrence_status === "completed",
  );
  const completedPayments = await listBookingPaymentSummaries(
    completedVisits.map((visit) => visit.booking_id),
  );

  return (
    <PortalShell kind="cook" section="schedule">
      <p className="text-muted-foreground mt-8 max-w-2xl leading-relaxed">
        Confirmed visits include the household’s selected menu, cooking address,
        service time, and a live timer. Review each visit before travelling.
        Individual visits and older booking schedules may both appear; contact
        support if they overlap.
      </p>
      <CookSchedule
        bookings={scheduleResult.data ?? []}
        occurrenceVisits={visitsResult.data ?? []}
      />
      {completedVisits.length > 0 && (
        <section className="mt-8">
          <h2 className="font-serif text-2xl">Completed individual visits</h2>
          <ul className="mt-4 grid gap-3 md:grid-cols-2">
            {completedVisits.map((visit) => (
                <li key={visit.occurrence_id} className="rg-card p-5 text-sm">
                  <p className="font-semibold">
                    {new Intl.DateTimeFormat("en-IN", {
                      dateStyle: "long",
                      timeZone: "Asia/Kolkata",
                    }).format(
                      new Date(`${visit.service_date}T00:00:00+05:30`),
                    )}{" "}
                    · {visit.customer_name ?? "Customer"}
                  </p>
                  <p className="text-muted-foreground mt-1">
                    {visit.start_time.slice(0, 5)}–{visit.end_time.slice(0, 5)}{" "}
                    IST · Completed
                  </p>
                  <BookingPaymentRemark
                    payment={completedPayments[visit.booking_id]}
                  />
                </li>
              ))}
          </ul>
        </section>
      )}
    </PortalShell>
  );
}

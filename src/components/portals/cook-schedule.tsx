import type { CookScheduleBooking } from "@/lib/database/cook-bookings";
import { CookScheduleClient } from "@/components/portals/cook-schedule-client";
import { bookingMenuItemsSnapshotSchema } from "@/lib/validation/customer-booking";
import type { PortalOccurrenceVisit } from "@/lib/database/portal-occurrence-visits";
import { listBookingPaymentSummaries } from "@/lib/database/booking-payments";

export async function CookSchedule({
  bookings,
  occurrenceVisits,
  limit,
}: {
  bookings: CookScheduleBooking[];
  occurrenceVisits: PortalOccurrenceVisit[];
  limit?: number;
}) {
  const parsedBookings = bookings.map((booking) => ({
    ...booking,
    selectedItems: bookingMenuItemsSnapshotSchema.parse(booking.selected_items),
  }));
  const paymentSummaries = await listBookingPaymentSummaries(
    bookings.map((booking) => booking.id),
  );

  return (
    <CookScheduleClient
      bookings={parsedBookings}
      occurrenceVisits={occurrenceVisits}
      paymentSummaries={paymentSummaries}
      limit={limit}
      browserKey={process.env.GOOGLE_MAPS_BROWSER_KEY ?? ""}
    />
  );
}

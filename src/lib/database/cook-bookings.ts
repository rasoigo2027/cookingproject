import type { SupabaseClient } from "@supabase/supabase-js";
import { requireLegacyVisit } from "@/lib/database/booking-visits";
import type { Database } from "@/types/database";

export type CookBookingAddress =
  Database["public"]["Tables"]["customer_addresses"]["Row"];

export type CookBookingRecord = Pick<
  Database["public"]["Tables"]["customer_bookings"]["Row"],
  | "id"
  | "address_id"
  | "schedule_type"
  | "recurrence_frequency"
  | "service_date"
  | "subscription_start_date"
  | "weekdays"
  | "start_time"
  | "end_time"
  | "party_size"
  | "selected_items"
  | "status"
  | "created_at"
>;

export type CookBookingVisit = Pick<
  Database["public"]["Tables"]["booking_visits"]["Row"],
  | "id"
  | "booking_id"
  | "service_date"
  | "arrived_at"
  | "started_at"
  | "completed_at"
>;

export type CookScheduleBooking = CookBookingRecord & {
  address: CookBookingAddress | null;
  visits: CookBookingVisit[];
  destination: { place_id: string; confirmed_at: string } | null;
  excludedDates?: string[];
};

export async function listCookSchedule(
  supabase: SupabaseClient<Database>,
  userId: string,
) {
  const [bookingsResult, assignmentsResult] = await Promise.all([
    supabase
      .from("customer_bookings")
      .select(
        "id, address_id, schedule_type, recurrence_frequency, service_date, subscription_start_date, weekdays, start_time, end_time, party_size, selected_items, status, created_at",
      )
      .eq("cook_id", userId)
      .eq("status", "confirmed")
      .order("service_date", { ascending: true, nullsFirst: false }),
    supabase
      .from("booking_occurrence_assignments")
      .select(
        "booking_id, service_date, original_cook_id, assigned_cook_id, status",
      ),
  ]);

  if (bookingsResult.error || assignmentsResult.error) {
    return {
      data: null,
      error: bookingsResult.error ?? assignmentsResult.error,
    };
  }
  const replacements = assignmentsResult.data.filter(
    (assignment) =>
      assignment.status === "reassigned" &&
      assignment.assigned_cook_id === userId,
  );
  const replacementIds = [
    ...new Set(replacements.map((assignment) => assignment.booking_id)),
  ];
  const replacementResult = replacementIds.length
    ? await supabase
        .from("customer_bookings")
        .select(
          "id, address_id, schedule_type, recurrence_frequency, service_date, subscription_start_date, weekdays, start_time, end_time, party_size, selected_items, status, created_at",
        )
        .eq("status", "confirmed")
        .in("id", replacementIds)
    : { data: [], error: null };
  if (replacementResult.error)
    return { data: null, error: replacementResult.error };
  const bookings = [...bookingsResult.data, ...replacementResult.data];
  if (bookings.length === 0) return { data: [], error: null };

  const addressIds = [...new Set(bookings.map(({ address_id }) => address_id))];
  const bookingIds = [...new Set(bookings.map(({ id }) => id))];
  const [addressesResult, visitsResult, destinationsResult] = await Promise.all(
    [
      supabase
        .from("customer_addresses")
        .select(
          "id, user_id, label, address_line_1, address_line_2, landmark, city, state, postal_code, service_area_id, is_default, created_at",
        )
        .in("id", addressIds),
      supabase
        .from("booking_visits")
        .select(
          "id, booking_id, service_date, arrived_at, started_at, completed_at",
        )
        .in("booking_id", bookingIds)
        .order("service_date", { ascending: true }),
      supabase
        .from("booking_destinations")
        .select("booking_id, place_id, confirmed_at")
        .in("booking_id", bookingIds),
    ],
  );

  if (addressesResult.error) {
    return { data: null, error: addressesResult.error };
  }
  if (visitsResult.error) {
    return { data: null, error: visitsResult.error };
  }
  if (destinationsResult.error) {
    return { data: null, error: destinationsResult.error };
  }

  const addressesById = new Map(
    addressesResult.data.map((address) => [address.id, address]),
  );
  const destinationsById = new Map(
    destinationsResult.data.map((destination) => [
      destination.booking_id,
      destination,
    ]),
  );
  const visitsByBookingId = new Map<string, CookBookingVisit[]>();
  for (const row of visitsResult.data) {
    const visit = requireLegacyVisit(row);
    const visits = visitsByBookingId.get(visit.booking_id) ?? [];
    visits.push(visit);
    visitsByBookingId.set(visit.booking_id, visits);
  }

  return {
    data: [
      ...bookingsResult.data.map((booking) => {
        const excludedDates = assignmentsResult.data
          .filter(
            (assignment) =>
              assignment.booking_id === booking.id &&
              assignment.original_cook_id === userId &&
              assignment.assigned_cook_id !== userId,
          )
          .map((assignment) => assignment.service_date);
        return {
          ...booking,
          address: addressesById.get(booking.address_id) ?? null,
          visits: (visitsByBookingId.get(booking.id) ?? []).filter(
            (visit) => !excludedDates.includes(visit.service_date),
          ),
          destination: destinationsById.get(booking.id) ?? null,
          excludedDates,
        };
      }),
      ...replacements.flatMap((assignment) => {
        const booking = replacementResult.data.find(
          (item) => item.id === assignment.booking_id,
        );
        if (!booking) return [];
        return [
          {
            ...booking,
            schedule_type: "one_time" as const,
            recurrence_frequency: null,
            service_date: assignment.service_date,
            subscription_start_date: null,
            weekdays: null,
            address: addressesById.get(booking.address_id) ?? null,
            visits: (visitsByBookingId.get(booking.id) ?? []).filter(
              (visit) => visit.service_date === assignment.service_date,
            ),
            destination: destinationsById.get(booking.id) ?? null,
            excludedDates: [],
          },
        ];
      }),
    ],
    error: null,
  };
}

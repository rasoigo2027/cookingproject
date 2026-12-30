import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "@/types/database";
import {
  loadWorkforceBookability,
  loadWorkforceData,
} from "@/lib/database/workforce";

const bookingId = "ef000000-0000-4000-8000-000000000001";
const occurrenceId = "ef000000-0000-4000-8000-000000000002";
const cookId = "ef000000-0000-4000-8000-000000000003";
const date = "2030-01-05";

describe("workforce database integration", () => {
  it("retains legacy reservations without ordering the RPC by a nonexistent cook column", async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      let rows: object[] = [];
      if (url.pathname.endsWith("/customer_bookings")) {
        rows = [
          {
            id: bookingId,
            cook_id: cookId,
            schedule_type: "one_time",
            recurrence_frequency: null,
            service_date: date,
            subscription_start_date: null,
            weekdays: null,
            start_time: "09:00:00",
            end_time: "10:00:00",
          },
        ];
      }
      if (url.pathname.endsWith("/admin_workforce_legacy_parent_ids")) {
        if (url.searchParams.get("order") !== "booking_id.asc") {
          return Response.json(
            { code: "42703", message: "column uuid.cook_id does not exist" },
            { status: 400 },
          );
        }
        rows = [{ booking_id: bookingId }];
      }
      return Response.json(rows);
    });
    const admin = createClient<Database>(
      "https://database.example.test",
      "test",
      {
        global: { fetch },
        auth: { persistSession: false, autoRefreshToken: false },
      },
    );

    const result = await loadWorkforceData(admin, date);

    expect(result.bookings).toHaveLength(1);
    expect(result.bookings[0].cook_id).toBe(cookId);
  });

  it("loads bookability for the explicit occurrence context with stable cook ordering", async () => {
    const fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        expect(url.pathname).toBe("/rest/v1/rpc/admin_workforce_bookability");
        expect(url.searchParams.get("order")).toBe("cook_id.asc");
        expect(JSON.parse(String(init?.body))).toEqual({
          p_booking_id: bookingId,
          p_occurrence_id: occurrenceId,
          p_date: date,
        });
        return Response.json([{ cook_id: cookId }]);
      },
    );
    const admin = createClient<Database>(
      "https://database.example.test",
      "test",
      {
        global: { fetch },
        auth: { persistSession: false, autoRefreshToken: false },
      },
    );

    expect(
      await loadWorkforceBookability(admin, date, {
        booking_id: bookingId,
        occurrence_id: occurrenceId,
      }),
    ).toEqual([{ cook_id: cookId }]);
  });
});

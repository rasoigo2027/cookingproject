import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { ensureCustomerBookingVisit } from "@/lib/database/booking-visits";
import type { Database } from "@/types/database";

function fixture() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const client = createClient<Database>(
    "https://fixture.invalid",
    "fixture-anon",
    {
      global: { fetch },
      auth: { persistSession: false, autoRefreshToken: false },
    },
  );
  return { client, fetch };
}
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
describe("legacy visit preparation for occurrence-backed bookings", () => {
  it("does not create shadow legacy history while an individual date needs materialization", async () => {
    const { client, fetch } = fixture();
    fetch.mockResolvedValueOnce(json(false));
    expect(
      await ensureCustomerBookingVisit(client, "booking", "2030-01-28", true),
    ).toMatchObject({
      data: null,
      error: null,
      needsScheduling: true,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).toContain(
      "/rpc/can_prepare_customer_legacy_visit",
    );
  });
  it("preserves code preparation for an already protected legacy visit", async () => {
    const { client, fetch } = fixture();
    fetch
      .mockResolvedValueOnce(json(true))
      .mockResolvedValueOnce(json([{ visit_id: "existing" }]));
    expect(
      await ensureCustomerBookingVisit(client, "booking", "2030-01-07", true),
    ).toMatchObject({
      data: [{ visit_id: "existing" }],
      error: null,
      needsScheduling: false,
    });
    expect(String(fetch.mock.calls[1][0])).toContain(
      "/rpc/ensure_customer_booking_visit",
    );
  });
  it("surfaces lookup failures without creating records or claiming scheduling success", async () => {
    const { client, fetch } = fixture();
    fetch.mockResolvedValueOnce(
      json({ message: "Lookup unavailable", code: "XX000" }, 500),
    );
    expect(
      await ensureCustomerBookingVisit(client, "booking", "2030-01-07", true),
    ).toMatchObject({
      data: null,
      error: { message: "Lookup unavailable" },
      needsScheduling: false,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("retains the existing creation path for an untouched legacy booking", async () => {
    const { client, fetch } = fixture();
    fetch.mockResolvedValueOnce(json([{ visit_id: "legacy" }]));
    expect(
      (await ensureCustomerBookingVisit(client, "booking", "2030-01-07")).data,
    ).toEqual([{ visit_id: "legacy" }]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).toContain(
      "/rpc/ensure_customer_booking_visit",
    );
  });
});

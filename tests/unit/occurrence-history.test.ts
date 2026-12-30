import { createClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CompletedVisitHistory } from "@/components/portals/completed-visit-history";
import {
  listAdminCompletedVisitsPage,
  listCookCompletedVisitsPage,
} from "@/lib/database/completed-visits";
import { AdminOccurrencePayoutReview } from "@/components/portals/admin-occurrence-payout-review";
import type { Database } from "@/types/database";

const row = {
  visit_id: "execution-1",
  occurrence_id: "occurrence-1",
  booking_id: "booking-1",
  service_date: "2030-01-05",
  scheduled_start: "09:00:00",
  scheduled_end: "10:00:00",
  started_at: "2030-01-05T03:30:00Z",
  completed_at: "2030-01-05T04:30:00Z",
  status: "completed",
  cook_id: "cook-1",
  cook_name: "Cook one",
  customer_name: null,
  selected_items: [],
  exception_resolved: true,
  ambiguous_history: false,
  sort_at: "2030-01-05T04:30:00Z",
};

function historyClient() {
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    void input;
    return new Response(
      JSON.stringify([
        row,
        {
          ...row,
          visit_id: null,
          occurrence_id: "occurrence-2",
          status: "cancelled",
          started_at: null,
          completed_at: null,
          ambiguous_history: true,
        },
        { ...row, visit_id: "legacy-1", occurrence_id: null, exception_resolved: false },
      ]),
      { headers: { "Content-Type": "application/json", "Content-Range": "0-2/3" } },
    );
  });
  return {
    client: createClient<Database>("http://localhost:54321", "test-key", {
      global: { fetch: fetcher },
    }),
    fetcher,
  };
}

describe("occurrence visit history", () => {
  it("shows a booking's verified payment reference in visit history", async () => {
    const { client } = historyClient();
    const result = await listCookCompletedVisitsPage(client, 1, 20);
    const html = renderToStaticMarkup(
      createElement(CompletedVisitHistory, {
        visits: result.data ?? [],
        paymentSummaries: {
          "booking-1": {
            status: "paid",
            payments: [{
              booking_id: "booking-1",
              provider_payment_id: "pay_HistoryVerified",
              provider_order_id: "order_History",
              amount_paise: 17900,
              currency: "INR",
              verified_at: "2030-01-05T03:00:00Z",
            }],
            reviewReferences: [],
          },
        },
      }),
    );
    expect(html).toContain("Paid");
    expect(html).toContain("Test Mode");
    expect(html.match(/pay_HistoryVerified/g)).toHaveLength(3);
  });

  it("uses occurrence IDs and displays status without inventing timestamps", async () => {
    const { client, fetcher } = historyClient();
    const result = await listCookCompletedVisitsPage(client, 1, 20);
    expect(new URL(String(fetcher.mock.calls[0]?.[0])).pathname).toContain(
      "my_service_history",
    );
    expect(result.data?.map(({ id }) => id)).toEqual([
      "occurrence-1",
      "occurrence-2",
      "legacy-1",
    ]);
    const html = renderToStaticMarkup(
      createElement(CompletedVisitHistory, { visits: result.data ?? [] }),
    );
    expect(html).toContain("Individual visit occurrence-1");
    expect(html).toContain("Historical legacy visit");
    expect(html).toContain("Cancelled");
    expect(html).toContain("Not started");
    expect(html).toContain("Not completed");
    expect(html).toContain("An earlier exception was resolved");
    expect(html).toContain("records have not been linked");
  });

  it("loads admin history from the service-role history RPC", async () => {
    const { client, fetcher } = historyClient();
    const result = await listAdminCompletedVisitsPage(client, 1, 20);
    expect(result.data).toHaveLength(3);
    expect(new URL(String(fetcher.mock.calls[0]?.[0])).pathname).toContain(
      "admin_service_history",
    );
  });

  it("shows blocked, paid and reconciliation states without an estimated payout", () => {
    const html = renderToStaticMarkup(
      createElement(AdminOccurrencePayoutReview, {
        rows: [
          {
            occurrence_id: "occurrence-1",
            booking_id: "booking-1",
            visit_id: "execution-1",
            service_date: "2030-01-05",
            cook_id: "cook-1",
            execution_status: "completed",
            payout_id: null,
            review_state: "blocked_compensation_policy",
          },
          {
            occurrence_id: "occurrence-2",
            booking_id: "booking-2",
            visit_id: "execution-2",
            service_date: "2030-01-05",
            cook_id: "cook-1",
            execution_status: "completed",
            payout_id: "payout-1",
            review_state: "paid",
          },
        ],
        counts: [{ classification: "legacy_occurrence_overlap", total: 1 }],
        blockers: [{
          occurrence_id: "occurrence-1",
          booking_id: "booking-1",
          entry_type: "completed_service",
          blocker: "verified_service_value_and_collection_allocation_unavailable",
        }],
        page: 1,
        total: 2,
      }),
    );
    expect(html).toContain("Blocked: assignment and financial review");
    expect(html).toContain("Payout recorded");
    expect(html).toContain("Possible legacy and individual-visit overlaps");
    expect(html).toContain("Service value and receipt allocation need verification");
    expect(html).not.toContain("₹");
  });
});

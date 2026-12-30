import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const requireAdminSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin-session", () => ({ requireAdminSession }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  allocateOccurrenceReceipt,
  recordManualCollection,
  recordQuoteBreakdownObservation,
  releaseOccurrenceReceipt,
  reviewManualCollection,
} from "@/app/actions/admin-customer-collections";
import { AdminCustomerCollections } from "@/components/portals/admin-customer-collections";
import type { Database } from "@/types/database";

const id = "d17c0000-0000-4000-8000-000000000001";

function recordForm() {
  const form = new FormData();
  form.set("requestId", id);
  form.set("bookingId", id);
  form.set("amount", "123.45");
  form.set("paymentMethod", "upi");
  form.set("reference", "UTR-ONE");
  form.set("receivedAt", "2020-01-01T10:00");
  form.set("notes", "Reported by customer");
  return form;
}

function reviewForm() {
  const form = new FormData();
  form.set("requestId", id);
  form.set("collectionId", id);
  form.set("action", "verified");
  form.set("reason", "Bank statement reviewed");
  form.set("bankReview", "on");
  return form;
}

describe("manual customer collections", () => {
  beforeEach(() => {
    rpc.mockReset().mockResolvedValue({ data: id, error: null });
    requireAdminSession.mockReset().mockResolvedValue({
      admin: { rpc },
      userId: "verified-admin",
    });
  });

  it("uses the verified admin and converts rupees to integer paise", async () => {
    const form = recordForm();
    form.set("actor", "untrusted");
    form.set("customerId", "untrusted");
    expect(await recordManualCollection({}, form)).toMatchObject({
      status: "success",
    });
    expect(rpc).toHaveBeenCalledWith(
      "admin_record_manual_customer_collection",
      {
        p_request_id: id,
        p_booking_id: id,
        p_amount_paise: 12345,
        p_payment_method: "upi",
        p_transaction_reference: "UTR-ONE",
        p_received_at: "2020-01-01T10:00:00+05:30",
        p_notes: "Reported by customer",
        p_actor: "verified-admin",
      },
    );
  });

  it("rejects fractional paise and invalid dates", async () => {
    const form = recordForm();
    form.set("amount", "1.001");
    expect(await recordManualCollection({}, form)).toMatchObject({
      status: "error",
    });
    form.set("amount", "1.00");
    form.set("receivedAt", "not-a-date");
    expect(await recordManualCollection({}, form)).toMatchObject({
      status: "error",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("requires a bank review before verification or refund", async () => {
    const form = reviewForm();
    form.delete("bankReview");
    expect(await reviewManualCollection({}, form)).toMatchObject({
      status: "error",
    });
    form.set("action", "refund");
    form.set("amount", "10.00");
    form.set("refundReference", "REF-1");
    form.set("postPayoutReview", "on");
    expect(await reviewManualCollection({}, form)).toMatchObject({
      status: "error",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("requires payout-history review before a refund or reversal", async () => {
    const form = reviewForm();
    form.set("action", "reversed");
    expect(await reviewManualCollection({}, form)).toMatchObject({
      status: "error",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("records the review with the session actor", async () => {
    rpc.mockResolvedValueOnce({ data: "verified", error: null });
    const form = reviewForm();
    form.set("actor", "untrusted");
    expect(await reviewManualCollection({}, form)).toMatchObject({
      status: "success",
    });

    expect(rpc).toHaveBeenCalledWith(
      "admin_review_manual_customer_collection",
      {
        p_request_id: id,
        p_collection_id: id,
        p_action: "verified",
        p_amount_paise: null,
        p_refund_reference: null,
        p_reason: "Bank statement reviewed",
        p_bank_review_attested: true,
        p_post_payout_reviewed: false,
        p_actor: "verified-admin",
      },
    );
  });

  it("reports blocked verification without claiming it was recorded", async () => {
    rpc.mockResolvedValueOnce({ data: "approval_required", error: null });
    expect(await reviewManualCollection({}, reviewForm())).toMatchObject({
      status: "error",
      message: expect.stringContaining("approval"),
    });
  });

  it("blocks unauthenticated administration before accessing the database", async () => {
    requireAdminSession.mockRejectedValueOnce(new Error("not authorized"));
    await expect(recordManualCollection({}, recordForm())).rejects.toThrow(
      "not authorized",
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it("allocates only through the session-bound database operation", async () => {
    const form = new FormData();
    form.set("requestId", id);
    form.set("sourceId", id);
    form.set("occurrenceId", id);
    form.set("amount", "123.45");
    form.set("reason", "Bank allocation review");
    form.set("actor", "untrusted");
    expect(await allocateOccurrenceReceipt({}, form)).toMatchObject({
      status: "success",
    });
    expect(rpc).toHaveBeenCalledWith("admin_allocate_occurrence_receipt", {
      p_request_id: id,
      p_collection_id: id,
      p_occurrence_id: id,
      p_amount_paise: 12345,
      p_reason: "Bank allocation review",
      p_actor: "verified-admin",
    });
  });

  it("records allocation releases with an explicit reason", async () => {
    const form = new FormData();
    form.set("requestId", id);
    form.set("sourceId", id);
    form.set("amount", "10.00");
    form.set("reason", "Refund reconciliation");
    expect(await releaseOccurrenceReceipt({}, form)).toMatchObject({
      status: "success",
    });
    expect(rpc).toHaveBeenCalledWith("admin_release_occurrence_receipt", {
      p_request_id: id,
      p_allocation_id: id,
      p_amount_paise: 1000,
      p_reason: "Refund reconciliation",
      p_actor: "verified-admin",
    });
  });

  it("requires explicit reported breakdown values and never marks them verified", async () => {
    const form = new FormData();
    form.set("requestId", id);
    form.set("bookingId", id);
    form.set("tax", "0");
    form.set("discount", "10");
    form.set("sourceNote", "Reported invoice details");
    expect(await recordQuoteBreakdownObservation({}, form)).toMatchObject({
      status: "error",
    });
    expect(rpc).not.toHaveBeenCalled();
    form.set("subsidy", "10");
    expect(await recordQuoteBreakdownObservation({}, form)).toMatchObject({
      status: "success",
    });
    expect(rpc).toHaveBeenCalledWith(
      "admin_record_quote_breakdown_observation",
      {
        p_request_id: id,
        p_booking_id: id,
        p_tax_paise: 0,
        p_discount_paise: 1000,
        p_subsidy_paise: 1000,
        p_source_note: "Reported invoice details",
        p_actor: "verified-admin",
      },
    );
  });

  it("labels pending amounts as unverified and keeps earnings blocked", () => {
    const collection = {
      id,
      booking_id: id,
      customer_id: id,
      customer_name: "Customer",
      amount_paise: 12345,
      payment_method: "upi",
      transaction_reference: "UTR-ONE",
      received_at: "2020-01-01T04:30:00Z",
      notes: "Reported by customer",
      recorded_by: id,
      created_at: "2020-01-01T05:30:00Z",
      collection_status: "pending",
      refunded_paise: 0,
      reversed_paise: 0,
      history: [],
      occurrence_ids: [],
      reviewRequestId: id,
    } satisfies Database["public"]["Functions"]["admin_manual_customer_collections"]["Returns"][number] & {
      reviewRequestId: string;
    };
    const html = renderToStaticMarkup(
      createElement(AdminCustomerCollections, {
        collections: [collection],
        claims: [],
        requestId: id,
      }),
    );
    expect(html).toContain("Pending review");
    expect(html).toContain("not proof");
    expect(html).toContain("Occurrence earnings remain blocked");
    expect(html).not.toContain("Net verified receipt");
  });

  it("distinguishes gross allocations and unverified breakdown reports from earnings", () => {
    const collection = {
      id,
      booking_id: id,
      customer_id: id,
      customer_name: "Customer",
      amount_paise: 12345,
      payment_method: "upi" as const,
      transaction_reference: "UTR-ONE",
      received_at: "2020-01-01T04:30:00Z",
      notes: "Reported by customer",
      recorded_by: id,
      created_at: "2020-01-01T05:30:00Z",
      collection_status: "verified" as const,
      refunded_paise: 1000,
      reversed_paise: 0,
      history: [],
      occurrence_ids: [id],
      reviewRequestId: id,
      allocationRequestId: id,
    };
    const html = renderToStaticMarkup(
      createElement(AdminCustomerCollections, {
        collections: [collection],
        claims: [],
        requestId: id,
        breakdownRequestId: id,
        breakdowns: [
          {
            id,
            booking_id: id,
            quoted_total_paise: 12345,
            claimed_tax_paise: 100,
            claimed_discount_paise: 200,
            claimed_rasoigo_subsidy_paise: 200,
            source_note: "Reported invoice details",
            actor_id: id,
            created_at: "2020-01-01T05:30:00Z",
          },
        ],
        allocations: [
          {
            allocation_id: id,
            collection_id: id,
            booking_id: id,
            occurrence_id: id,
            amount_paise: 12000,
            released_paise: 0,
            source_disputed: true,
            reason: "Bank allocation review",
            actor_id: id,
            created_at: "2020-01-01T05:30:00Z",
            release_history: [],
            releaseRequestId: id,
          },
        ],
      }),
    );
    expect(html).toContain("Provisional gross reference");
    expect(html).toContain("does not calculate earnings");
    expect(html).toContain("Refund or reversal exceeds");
    expect(html).toContain("Unverified report");
  });
});

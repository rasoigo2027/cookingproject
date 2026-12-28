import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/actions/admin-occurrence", () => ({
  findOccurrenceCooks: vi.fn(),
  reassignOccurrence: vi.fn(),
}));
import { AdminOccurrenceAssignment } from "@/components/portals/admin-occurrence-assignment";

const occurrence = {
  id: "a4000000-0000-4000-8000-000000000009",
  booking_id: "a4000000-0000-4000-8000-000000000008",
  service_date: "2030-01-08",
  start_time: "09:00:00",
  end_time: "10:30:00",
  duration_minutes: 90,
  status: "planned" as const,
  assigned_cook_id: null,
};

describe("admin occurrence assignment", () => {
  it("shows individual visit details and checks eligibility by occurrence", () => {
    const html = renderToStaticMarkup(
      createElement(AdminOccurrenceAssignment, {
        occurrence,
        assignedCook: null,
        bookingConfirmed: true,
      }),
    );
    expect(html).toContain("8 Jan 2030");
    expect(html).toContain("09:00–10:30");
    expect(html).toContain("90 minutes");
    expect(html).toContain("Status: planned");
    expect(html).toContain("Check eligible cooks");
    expect(html).toContain(`name="occurrenceId" value="${occurrence.id}"`);
    expect(html).toContain("not yet available in the cook schedule");
  });

  it("shows the assigned cook without allowing a duplicate assignment", () => {
    const html = renderToStaticMarkup(
      createElement(AdminOccurrenceAssignment, {
        occurrence: {
          ...occurrence,
          status: "scheduled",
          assigned_cook_id: "cook",
        },
        assignedCook: "Cook A",
        bookingConfirmed: true,
      }),
    );
    expect(html).toContain("Status: scheduled");
    expect(html).toContain("Cook A");
    expect(html).not.toContain("Check eligible cooks");
  });

  it("does not offer assignment for a cancelled booking", () => {
    const html = renderToStaticMarkup(
      createElement(AdminOccurrenceAssignment, {
        occurrence,
        assignedCook: null,
        bookingConfirmed: false,
      }),
    );
    expect(html).not.toContain("Check eligible cooks");
  });

  it("keeps same-booking occurrences in separate forms", () => {
    const second = {
      ...occurrence,
      id: "a4000000-0000-4000-8000-000000000010",
      start_time: "11:00:00",
      end_time: "12:30:00",
    };
    const html = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(AdminOccurrenceAssignment, {
          occurrence,
          assignedCook: null,
          bookingConfirmed: true,
        }),
        createElement(AdminOccurrenceAssignment, {
          occurrence: second,
          assignedCook: null,
          bookingConfirmed: true,
        }),
      ),
    );
    expect(html).toContain(`name="occurrenceId" value="${occurrence.id}"`);
    expect(html).toContain(`name="occurrenceId" value="${second.id}"`);
    expect(html).toContain("11:00–12:30");
  });
});

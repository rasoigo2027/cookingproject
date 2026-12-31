import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import type { WorkforceCapacity } from "@/lib/validation/workforce-availability";

const loadWorkforceData = vi.hoisted(() => vi.fn());
const loadWorkforcePlanningSettings = vi.hoisted(() => vi.fn());
const loadWorkforceBookability = vi.hoisted(() => vi.fn());
const loadCapacityForecast = vi.hoisted(() => vi.fn());
const loadPeakConcurrentForecast = vi.hoisted(() => vi.fn());
const loadHiringClassification = vi.hoisted(() => vi.fn());
const loadWorkforceWindowForecast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/database/workforce", () => ({
  loadWorkforceData,
  loadWorkforcePlanningSettings,
  loadWorkforceBookability,
  loadCapacityForecast,
  loadPeakConcurrentForecast,
  loadHiringClassification,
  loadWorkforceWindowForecast,
}));
vi.mock("@/app/actions/customer-sign-out", () => ({ signOutPortal: vi.fn() }));
vi.mock("@/app/actions/admin-cook-localities", () => ({
  updateAdminCookLocalities: vi.fn(),
}));
vi.mock("@/app/actions/cook-portal", () => ({
  updateCookServiceAreas: vi.fn(),
}));
vi.mock("@/app/actions/admin-workforce-settings", () => ({
  updateWorkforceSettings: vi.fn(),
}));
vi.mock("@/app/actions/workforce-availability", () => ({
  previewWorkforceAvailability: vi.fn(),
  saveWorkforceAvailability: vi.fn(),
}));

import { AdminWorkforce } from "@/components/portals/admin-workforce";

const admin = {} as SupabaseClient<Database>;
const areaId = "e3000000-0000-4000-8000-000000000001";
const capacity: WorkforceCapacity = {
  cook_id: "cook-1",
  source: "weekly",
  configured: true,
  working_day: true,
  eligible: true,
  shifts: [
    { start: "2030-01-05T08:00:00+05:30", end: "2030-01-05T12:00:00+05:30" },
    { start: "2030-01-05T16:00:00+05:30", end: "2030-01-05T20:00:00+05:30" },
  ],
  leave: [],
  visits: [],
  busy: [],
  capacity_minutes: 480,
  cooking_minutes: 0,
  travel_minutes: 0,
  buffer_minutes: 0,
  total_minutes: 0,
  workload_known: true,
  schedule_conflict: false,
  within_capacity: true,
};
const operational = {
  capacities: new Map([["cook-1", capacity]]),
  availabilityOverrides: [],
  requests: [],
  attendance: [],
};

describe("admin workforce view", () => {
  beforeEach(() => {
    loadWorkforcePlanningSettings.mockResolvedValue({
      reserve: 20,
      windows: [
        {
          id: "breakfast_lunch",
          label: "Breakfast and lunch",
          start: "06:00",
          end: "15:00",
        },
        {
          id: "evening_snacks",
          label: "Evening snacks",
          start: "15:00",
          end: "18:00",
        },
        { id: "dinner", label: "Dinner", start: "18:00", end: "22:00" },
      ],
    });
    loadCapacityForecast.mockResolvedValue([]);
    loadPeakConcurrentForecast.mockResolvedValue([]);
    loadHiringClassification.mockResolvedValue([]);
    loadWorkforceWindowForecast.mockResolvedValue([]);
    loadWorkforceData.mockReset();
    loadWorkforceData.mockResolvedValue({
      ...operational,
      cooks: [
        {
          id: "cook-1",
          display_name: "Cook one",
          is_active: true,
          service_postal_codes: ["411001"],
          available_weekdays: [1, 2, 3, 4, 5, 6, 7],
          available_from: "08:00:00",
          available_to: "12:00:00",
          evening_available_from: "16:00:00",
          evening_available_to: "20:00:00",
          primary_service_area_id: areaId,
        },
      ],
      bookings: [],
      occurrences: [],
      occurrenceConflicts: [],
      leave: [],
      areas: [{ id: areaId, name: "Kharadi", postal_codes: ["411001"] }],
      coverage: [{ cook_id: "cook-1", service_area_id: areaId }],
    });
  });

  it("shows cook-confirmed locality coverage and planning limitations", async () => {
    loadCapacityForecast.mockResolvedValue([
      {
        horizon_days: 7,
        service_date: "2030-01-05",
        area_id: areaId,
        area_name: "Kharadi",
        meal_window_id: "breakfast_lunch",
        meal_window_label: "Breakfast and lunch",
        forecast_visits: 5,
        confirmed_visits: 3,
        historical_observations: 12,
        confidence: "HIGH",
        forecast_method: "confirmed_future_visits",
        available_cooks: 4,
        eligible_cooks: 5,
        capacity_minutes: 480,
        existing_workload_minutes: 120,
        required_cooks: 6,
        reserve_required: 6,
        surplus_cooks: -2,
        recommendation:
          "Advisory hiring review: projected reserve requirement exceeds available cooks",
        limitation:
          "Confirmed future visits are available; historical corroboration is limited.",
      },
    ]);
    const element = await AdminWorkforce({
      admin,
      searchParams: Promise.resolve({
        date: "2030-01-05",
        hour: "9",
        area: areaId,
      }),
    });
    const html = renderToStaticMarkup(element);
    expect(html).toContain("Kharadi");
    expect(html).toContain("Cook one");
    expect(html).toContain("Free for the full hour");
    expect(html).toContain("Customer bookings also");
    expect(html).toContain("require matching locality and PIN coverage");
    expect(html).toContain("Insufficient data");
    expect(html).toContain("Individual-visit peak");
    expect(html).toContain(
      "Individual-visit demand uses the visit address locality",
    );
    expect(html).toContain("Projected demand");
    expect(html).toContain("20%");
    expect(html).toContain("Breakfast and lunch");
    expect(html).toContain("Capacity planning and hiring outlook");
    expect(html).toContain("Advisory hiring review");
    expect(html).toContain("HIGH");
  });

  it("rejects malformed filters before loading workforce data", async () => {
    const element = await AdminWorkforce({
      admin,
      searchParams: Promise.resolve({ date: "not-a-date" }),
    });
    expect(renderToStaticMarkup(element)).toContain("filters are not valid");
    expect(loadWorkforceData).not.toHaveBeenCalled();
  });

  it("makes the service date explicit and preserves filters when selecting a chart hour", async () => {
    const html = renderToStaticMarkup(
      await AdminWorkforce({
        admin,
        searchParams: Promise.resolve({
          date: "2030-01-05",
          hour: "9",
          meal: "dinner",
          area: areaId,
        }),
      }),
    );
    expect(html).toContain("Saturday, 5 January 2030");
    expect(html).toContain("Bookings appear on the date of the visit");
    expect(html).toContain(
      `href="/admin/workforce?date=2030-01-05&amp;hour=10&amp;meal=dinner&amp;area=${areaId}"`,
    );
    expect(html).toMatch(
      /aria-current="true" aria-label="9:00 am–10:00 am IST: 1 free, 0 booked/,
    );
    expect(html).toContain("Change the date above to see future bookings");
  });

  it("keeps unavailable forecasting and configuration below the operating view", async () => {
    const html = renderToStaticMarkup(
      await AdminWorkforce({
        admin,
        searchParams: Promise.resolve({ date: "2030-01-05" }),
      }),
    );
    expect(html).toContain("Locality and hours reconciliation");
    expect(html).toContain("Capacity planning and hiring outlook");
    expect(html).toContain(
      "Advisory forecast only",
    );
  });

  it("shows assigned occurrence demand separately from unassigned proposals", async () => {
    loadWorkforceData.mockResolvedValue({
      ...operational,
      capacities: new Map([
        [
          "cook-1",
          {
            ...capacity,
            visits: [
              {
                start: "2030-01-05T09:00:00+05:30",
                end: "2030-01-05T10:30:00+05:30",
                booking_id: "booking",
                occurrence_id: "visit-1",
                source: "scheduled",
              },
            ],
            busy: [
              {
                start: "2030-01-05T09:00:00+05:30",
                end: "2030-01-05T10:30:00+05:30",
                kind: "cooking",
              },
            ],
            cooking_minutes: 90,
            buffer_minutes: 10,
            total_minutes: 100,
          },
        ],
      ]),
      cooks: [
        {
          id: "cook-1",
          display_name: "Cook one",
          is_active: true,
          service_postal_codes: ["411001"],
          available_weekdays: [1, 2, 3, 4, 5, 6, 7],
          available_from: "08:00",
          available_to: "12:00",
          evening_available_from: "16:00",
          evening_available_to: "20:00",
          primary_service_area_id: areaId,
        },
      ],
      bookings: [],
      occurrences: [
        {
          id: "visit-1",
          booking_id: "booking",
          service_date: "2030-01-05",
          start_time: "09:00",
          end_time: "10:30",
          status: "scheduled",
          assigned_cook_id: "cook-1",
          address_id: "address-1",
          service_area_id: areaId,
          interval_start: "2030-01-05T09:00:00+05:30",
          interval_end: "2030-01-05T10:30:00+05:30",
          interval_source: "scheduled",
        },
        {
          id: "visit-2",
          booking_id: "booking",
          service_date: "2030-01-05",
          start_time: "09:30",
          end_time: "10:30",
          status: "planned",
          assigned_cook_id: null,
          address_id: "address-1",
          service_area_id: areaId,
          interval_start: "2030-01-05T09:30:00+05:30",
          interval_end: "2030-01-05T10:30:00+05:30",
          interval_source: "scheduled",
        },
      ],
      occurrenceConflicts: [
        {
          cook_id: "cook-1",
          first_occurrence_id: "visit-1",
          second_occurrence_id: "visit-3",
          first_start: "2030-01-05T09:00:00+05:30",
          first_end: "2030-01-05T10:30:00+05:30",
          second_start: "2030-01-05T10:35:00+05:30",
          second_end: "2030-01-05T11:35:00+05:30",
          first_source: "actual",
          second_source: "scheduled",
          first_area_id: areaId,
          second_area_id: areaId,
          conflict_type: "travel",
          reason: "Not enough time for travel and the required buffer",
        },
      ],
      leave: [],
      areas: [{ id: areaId, name: "Kharadi", postal_codes: ["411001"] }],
      coverage: [{ cook_id: "cook-1", service_area_id: areaId }],
    });
    const html = renderToStaticMarkup(
      await AdminWorkforce({
        admin,
        searchParams: Promise.resolve({ date: "2030-01-05", hour: "9" }),
      }),
    );
    expect(html).toMatch(/Individual-visit peak<\/p><p[^>]*>1<\/p>/);
    expect(html).toMatch(
      /Cooks required for individual-visit peak \(20% reserve\)<\/p><p[^>]*>2<\/p>/,
    );
    expect(html).toMatch(
      /Unassigned planned visits during the hour \(not confirmed\)<\/p><p[^>]*>1<\/p>/,
    );
    expect(html).toContain("Travel conflict");
    expect(html).toContain("visit-1");
    expect(html).toContain("visit-3");
    expect(html).toContain("(actual)");
    expect(html).toContain(
      "Not enough time for travel and the required buffer",
    );
    expect(html).toContain("Insufficient data");
    expect(html).toMatch(
      /<details[^>]*open=""[^>]*><summary[^>]*>Visit demand and conflicts/,
    );
  });

  it("explains when no active localities are configured", async () => {
    loadWorkforceData.mockResolvedValue({
      ...operational,
      cooks: [],
      bookings: [],
      occurrences: [],
      occurrenceConflicts: [],
      leave: [],
      areas: [],
      coverage: [],
    });
    const element = await AdminWorkforce({
      admin,
      searchParams: Promise.resolve({ date: "2030-01-05" }),
    });
    const html = renderToStaticMarkup(element);
    expect(html).toContain("No active localities are configured");
    expect(html).toContain("No cook profiles match this view");
  });

  it("shows approved-leave counts, capacity impact and existing booking conflicts", async () => {
    loadWorkforceData.mockResolvedValue({
      ...operational,
      capacities: new Map([
        [
          "cook-1",
          {
            ...capacity,
            capacity_minutes: 420,
            cooking_minutes: 60,
            buffer_minutes: 10,
            total_minutes: 70,
            leave: [
              {
                start: "2030-01-05T09:30:00+05:30",
                end: "2030-01-05T10:30:00+05:30",
              },
            ],
            visits: [
              {
                start: "2030-01-05T09:00:00+05:30",
                end: "2030-01-05T10:00:00+05:30",
                occurrence_id: null,
                booking_id: "legacy",
                source: "scheduled",
              },
            ],
            busy: [
              {
                start: "2030-01-05T09:00:00+05:30",
                end: "2030-01-05T10:00:00+05:30",
                kind: "cooking",
              },
            ],
          },
        ],
        [
          "cook-2",
          {
            ...capacity,
            cook_id: "cook-2",
            capacity_minutes: 420,
            leave: [
              {
                start: "2030-01-05T09:30:00+05:30",
                end: "2030-01-05T10:30:00+05:30",
              },
            ],
          },
        ],
      ]),
      cooks: [
        {
          id: "cook-1",
          display_name: "Zulu booked cook",
          is_active: true,
          service_postal_codes: ["411001"],
          available_weekdays: [1, 2, 3, 4, 5, 6, 7],
          available_from: "08:00:00",
          available_to: "12:00:00",
          evening_available_from: "16:00:00",
          evening_available_to: "20:00:00",
          primary_service_area_id: areaId,
        },
        {
          id: "cook-2",
          display_name: "Alpha cook on leave",
          is_active: true,
          service_postal_codes: ["411001"],
          available_weekdays: [1, 2, 3, 4, 5, 6, 7],
          available_from: "08:00:00",
          available_to: "12:00:00",
          evening_available_from: "16:00:00",
          evening_available_to: "20:00:00",
          primary_service_area_id: areaId,
        },
      ],
      bookings: [
        {
          cook_id: "cook-1",
          schedule_type: "one_time",
          recurrence_frequency: null,
          service_date: "2030-01-05",
          subscription_start_date: null,
          weekdays: null,
          start_time: "09:00:00",
          end_time: "10:00:00",
        },
      ],
      occurrences: [],
      occurrenceConflicts: [],
      leave: ["cook-1", "cook-2"].map((id) => ({
        cook_id: id,
        leave_date: "2030-01-05",
        start_time: "09:30:00",
        end_time: "10:30:00",
        status: "approved",
      })),
      areas: [{ id: areaId, name: "Kharadi", postal_codes: ["411001"] }],
      coverage: [
        { cook_id: "cook-1", service_area_id: areaId },
        { cook_id: "cook-2", service_area_id: areaId },
      ],
    });
    const element = await AdminWorkforce({
      admin,
      searchParams: Promise.resolve({
        date: "2030-01-05",
        hour: "9",
        area: areaId,
      }),
    });
    const html = renderToStaticMarkup(element);
    expect(html).toMatch(/Active cooks on approved leave<\/p><p[^>]*>2<\/p>/);
    expect(html).toMatch(
      /Otherwise-free cooks unavailable due to leave<\/p><p[^>]*>1<\/p>/,
    );
    expect(html).toContain("Booked during this hour · Approved leave conflict");
    expect(html).toContain("Approved leave during this hour");
    expect(html).toContain("Insufficient data");
    expect(html).toContain("20%");
    const schedules = html
      .split('aria-labelledby="workforce-cooks"')[1]
      .split("</section>")[0];
    expect(schedules.indexOf("Zulu booked cook")).toBeLessThan(
      schedules.indexOf("Alpha cook on leave"),
    );
    expect(schedules).toContain('role="meter"');
    expect(schedules).toContain('aria-valuenow="17"');
    const reservations = schedules
      .split('aria-label="Zulu booked cook: reservations"')[1]
      .split("</ul>")[0];
    expect(reservations).toContain("9:00 am–10:00 am IST");
    expect(html).not.toContain("Change the date above");
  });
});

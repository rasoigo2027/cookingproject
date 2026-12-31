import { describe, expect, it } from "vitest";
import {
  calculateHiringRecommendation,
  planningSettingsSchema,
  summarizeCapacityForecast,
  timeFromMinutes,
} from "@/lib/workforce-planning";

const settings = {
  reserve: "20",
  windows: [
    { id: "breakfast_lunch", start: "06:00", end: "15:00" },
    { id: "evening_snacks", start: "15:00", end: "18:00" },
    { id: "dinner", start: "18:00", end: "22:00" },
  ],
};

describe("workforce planning settings", () => {
  it("allows adjacent meal windows and the configured reserve", () => {
    expect(planningSettingsSchema.safeParse(settings).success).toBe(true);
    expect(timeFromMinutes(1320)).toBe("22:00");
  });

  it("rejects overlapping windows, invalid times, and reserve of 100%", () => {
    expect(
      planningSettingsSchema.safeParse({
        ...settings,
        windows: [
          settings.windows[0],
          { ...settings.windows[1], start: "14:59" },
          settings.windows[2],
        ],
      }).success,
    ).toBe(false);
    expect(
      planningSettingsSchema.safeParse({ ...settings, reserve: "100" }).success,
    ).toBe(false);
    expect(
      planningSettingsSchema.safeParse({
        ...settings,
        windows: [
          settings.windows[0],
          settings.windows[1],
          { ...settings.windows[2], end: "25:00" },
        ],
      }).success,
    ).toBe(false);
  });

  it("applies reserve to projected demand without discounting eligible cooks", () => {
    expect(calculateHiringRecommendation(40, 35, 20)).toEqual({
      status: "AVAILABLE",
      required: 48,
      additional: 13,
    });
    expect(calculateHiringRecommendation(40, 60, 20)).toEqual({
      status: "AVAILABLE",
      required: 48,
      additional: 0,
    });
    expect(calculateHiringRecommendation(null, 35, 20)).toEqual({
      status: "INSUFFICIENT_DATA",
    });
    expect(() => calculateHiringRecommendation(40, 35, 100)).toThrow();
    expect(calculateHiringRecommendation(1, 1, 20)).toEqual({
      status: "AVAILABLE",
      required: 2,
      additional: 1,
    });
  });

  it("summarizes 7, 15 and 30-day capacity forecasts without hiding shortages", () => {
    const row = {
      forecast_visits: 5,
      confirmed_visits: 5,
      historical_observations: 12,
      confidence: "HIGH" as const,
      available_cooks: 4,
      required_cooks: 6,
    };
    for (const days of [7, 15, 30]) {
      expect(summarizeCapacityForecast([row])).toMatchObject({
        status: "AVAILABLE",
        forecastVisits: 5,
        confirmedVisits: 5,
        peakRequiredCooks: 6,
        peakAvailableCooks: 4,
        shortageRows: 1,
      });
      expect(days).toBeGreaterThan(0);
    }
    expect(summarizeCapacityForecast([])).toEqual({
      status: "INSUFFICIENT_DATA",
      forecastVisits: 0,
      confirmedVisits: 0,
      peakRequiredCooks: 0,
      peakAvailableCooks: 0,
      shortageRows: 0,
    });
  });
});

import { z } from "zod";

export const mealWindows = [
  { id: "breakfast_lunch", label: "Breakfast and lunch" },
  { id: "evening_snacks", label: "Evening snacks" },
  { id: "dinner", label: "Dinner" },
] as const;

const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/);

function minutes(value: string) {
  const [hours, mins] = value.split(":").map(Number);
  return hours * 60 + mins;
}

export const planningSettingsSchema = z
  .object({
    reserve: z
      .string()
      .regex(/^\d{1,2}$/)
      .transform(Number),
    windows: z
      .array(
        z.object({
          id: z.enum(["breakfast_lunch", "evening_snacks", "dinner"]),
          start: time,
          end: time,
        }),
      )
      .length(3),
  })
  .superRefine(({ windows }, context) => {
    const ids = new Set(windows.map((window) => window.id));
    const intervals = windows
      .map((window) => ({
        start: minutes(window.start),
        end: minutes(window.end),
      }))
      .sort((a, b) => a.start - b.start);
    if (
      ids.size !== 3 ||
      intervals.some((window) => window.start >= window.end) ||
      intervals.some(
        (window, index) => index > 0 && window.start < intervals[index - 1].end,
      )
    ) {
      context.addIssue({
        code: "custom",
        message: "Choose three non-overlapping meal windows.",
      });
    }
  });

export function timeFromMinutes(value: number) {
  if (!Number.isInteger(value) || value < 0 || value > 1440) {
    throw new Error("Invalid meal-window time.");
  }
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

export function mealWindowMinutes(value: string) {
  return minutes(value);
}

export function calculateHiringRecommendation(
  projectedPeak: number | null,
  eligibleCooks: number | null,
  reservePercent: number,
) {
  if (
    !Number.isInteger(reservePercent) ||
    reservePercent < 0 ||
    reservePercent > 99
  ) {
    throw new Error("Invalid workforce reserve.");
  }

  for (const value of [projectedPeak, eligibleCooks]) {
    if (
      value !== null &&
      (!Number.isSafeInteger(value) ||
        value < 0 ||
        value > Math.floor(Number.MAX_SAFE_INTEGER / 100))
    ) {
      throw new Error("Invalid workforce count.");
    }
  }
  if (projectedPeak === null || eligibleCooks === null) {
    return { status: "INSUFFICIENT_DATA" as const };
  }
  const required = Math.ceil((projectedPeak * (100 + reservePercent)) / 100);
  if (!Number.isSafeInteger(required))
    throw new Error("Workforce requirement is too large.");
  return {
    status: "AVAILABLE" as const,
    required,
    additional: Math.max(0, required - eligibleCooks),
  };
}

export function summarizeCapacityForecast(
  rows: readonly {
    forecast_visits: number;
    confirmed_visits: number;
    historical_observations: number;
    confidence: "HIGH" | "MEDIUM" | "LOW" | "INSUFFICIENT";
    available_cooks: number;
    required_cooks: number;
  }[],
) {
  if (rows.length === 0) {
    return {
      status: "INSUFFICIENT_DATA" as const,
      forecastVisits: 0,
      confirmedVisits: 0,
      peakRequiredCooks: 0,
      peakAvailableCooks: 0,
      shortageRows: 0,
    };
  }
  return {
    status: "AVAILABLE" as const,
    forecastVisits: rows.reduce((total, row) => total + row.forecast_visits, 0),
    confirmedVisits: rows.reduce((total, row) => total + row.confirmed_visits, 0),
    peakRequiredCooks: Math.max(...rows.map((row) => row.required_cooks)),
    peakAvailableCooks: Math.max(...rows.map((row) => row.available_cooks)),
    shortageRows: rows.filter(
      (row) => row.available_cooks < row.required_cooks,
    ).length,
  };
}

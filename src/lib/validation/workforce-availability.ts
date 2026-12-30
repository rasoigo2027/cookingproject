import { z } from "zod";
import { cookAvailabilityWindowsSchema } from "@/lib/validation/cook-portal";

const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

export const availabilityOverrideSchema = z
  .object({
    cookId: z.uuid(),
    replaceId: z.uuid().nullable(),
    remove: z.boolean(),
    validFrom: z.iso.date(),
    validUntil: z.iso.date(),
    weekday: z.coerce.number().int().min(1).max(7),
    dayOff: z.boolean(),
    morningFrom: z.string(),
    morningTo: z.string(),
    eveningFrom: z.string(),
    eveningTo: z.string(),
  })
  .superRefine((value, context) => {
    if (value.validFrom > value.validUntil) {
      context.addIssue({
        code: "custom",
        message: "The end date must be on or after the start date.",
      });
    }
    if (value.remove) {
      if (!value.replaceId)
        context.addIssue({
          code: "custom",
          message: "Choose an existing override to remove.",
        });
      return;
    }
    const first = new Date(`${value.validFrom}T12:00:00Z`);
    const last = new Date(`${value.validUntil}T12:00:00Z`);
    const daysUntilWeekday = (value.weekday - (first.getUTCDay() || 7) + 7) % 7;
    if (first.getTime() + daysUntilWeekday * 86_400_000 > last.getTime()) {
      context.addIssue({
        code: "custom",
        message: "The selected weekday does not occur in this date range.",
      });
    }
    if (!value.dayOff) {
      const windows = cookAvailabilityWindowsSchema.safeParse({
        availableFrom: value.morningFrom,
        availableTo: value.morningTo,
        eveningFrom: value.eveningFrom,
        eveningTo: value.eveningTo,
      });
      if (!windows.success) {
        context.addIssue({
          code: "custom",
          message:
            "Choose valid morning and evening windows totaling at most 8 hours.",
        });
      }
    }
  });

export function availabilityProposal(
  value: z.infer<typeof availabilityOverrideSchema>,
) {
  if (value.remove) return null;
  return {
    valid_from: value.validFrom,
    valid_until: value.validUntil,
    weekday: value.weekday,
    is_day_off: value.dayOff,
    morning_from: value.dayOff ? null : value.morningFrom,
    morning_to: value.dayOff ? null : value.morningTo,
    evening_from: value.dayOff ? null : value.eveningFrom,
    evening_to: value.dayOff ? null : value.eveningTo,
  };
}

export const availabilityConflictsSchema = z.array(
  z.object({
    cook_id: z.string(),
    cook_name: z.string(),
    booking_id: z.string(),
    occurrence_id: z.string().nullable(),
    date: z.iso.date(),
    start: clock,
    end: clock,
    recurring_series: z.boolean(),
    reason: z.string(),
  }),
);
export type AvailabilityConflict = z.infer<
  typeof availabilityConflictsSchema
>[number];

export const availabilitySaveResultSchema = z.object({
  saved: z.boolean(),
  conflicts: availabilityConflictsSchema,
});

const intervalSchema = z.object({
  start: z.iso.datetime({ offset: true }),
  end: z.iso.datetime({ offset: true }),
});
export const workforceCapacitySchema = z.object({
  cook_id: z.string(),
  source: z.enum(["weekly", "dated_override"]),
  configured: z.boolean(),
  working_day: z.boolean(),
  eligible: z.boolean(),
  shifts: z.array(intervalSchema),
  leave: z.array(intervalSchema),
  visits: z.array(
    intervalSchema.extend({
      occurrence_id: z.string().nullable(),
      booking_id: z.string().nullable(),
      source: z.enum(["actual", "scheduled"]),
    }),
  ),
  busy: z.array(
    intervalSchema.extend({ kind: z.enum(["cooking", "travel", "buffer"]) }),
  ),
  capacity_minutes: z.number().nonnegative(),
  cooking_minutes: z.number().nonnegative(),
  travel_minutes: z.number().nonnegative().nullable(),
  buffer_minutes: z.number().nonnegative(),
  total_minutes: z.number().nonnegative().nullable(),
  workload_known: z.boolean(),
  schedule_conflict: z.boolean(),
  within_capacity: z.boolean(),
});
export type WorkforceCapacity = z.infer<typeof workforceCapacitySchema>;

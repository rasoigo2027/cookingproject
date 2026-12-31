import { z } from "zod";

export const scheduleTimeSchema = z
  .string()
  .regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/);

export const materializationPreviewSchema = z.object({
  booking_id: z.uuid(),
  horizon_days: z.literal(28),
  signature: z.string().regex(/^[a-f0-9]{32}$/),
  created: z.number().int().nonnegative().optional(),
  visits: z.array(
    z.object({
      date: z.iso.date(),
      start: scheduleTimeSchema,
      end: scheduleTimeSchema,
      cook_id: z.uuid(),
      occurrence_id: z.uuid().nullable(),
      status: z.enum(["ready", "existing", "conflict", "created"]),
      reason: z.string().nullable(),
    }),
  ),
});
export const materializationResultSchema = materializationPreviewSchema.extend({
  created: z.number().int().nonnegative(),
});
export const scheduleCapacitySchema = z.object({
  eligible: z.boolean(),
  working_day: z.boolean(),
  configured: z.boolean(),
  capacity_minutes: z.number().nonnegative(),
  cooking_minutes: z.number().nonnegative(),
  travel_minutes: z.number().nonnegative().nullable(),
  buffer_minutes: z.number().nonnegative(),
  total_minutes: z.number().nonnegative().nullable(),
  within_capacity: z.boolean(),
  workload_known: z.boolean(),
  schedule_conflict: z.boolean(),
});
export const reschedulePreviewSchema = z.object({
  date: z.iso.date(),
  start: scheduleTimeSchema,
  end: scheduleTimeSchema,
  duration_minutes: z.number().int().positive(),
  cooks: z.array(
    z.object({
      id: z.uuid(),
      display_name: z.string(),
      capacity: scheduleCapacitySchema,
    }),
  ),
  current_capacity: scheduleCapacitySchema.nullable(),
  conflicts: z.array(z.string()),
});
export const occurrenceScheduleRequestSchema = z.object({
  bookingId: z.uuid(),
  occurrenceId: z.uuid(),
  date: z.iso.date(),
  start: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
});
export const legacyReassignmentPreviewSchema = z.object({
  booking_id: z.uuid(),
  service_date: z.iso.date(),
  current_cook_id: z.uuid(),
  cooks: reschedulePreviewSchema.shape.cooks,
  current_capacity: scheduleCapacitySchema,
  conflicts: z.array(z.string()),
});
export type LegacyReassignmentPreview = z.infer<
  typeof legacyReassignmentPreviewSchema
>;
export const bookingScheduleHealthSchema = z.object({
  booking_id: z.uuid(),
  missing_visits: z.number().int().nonnegative(),
  missed_visits: z.number().int().nonnegative(),
  horizon_until: z.iso.date(),
});
export type MaterializationPreview = z.infer<
  typeof materializationPreviewSchema
>;
export type ReschedulePreview = z.infer<typeof reschedulePreviewSchema>;

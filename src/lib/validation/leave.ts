import { z } from "zod";
import { availabilityConflictsSchema } from "@/lib/validation/workforce-availability";

export const leaveRequestSchema = z
  .object({
    date: z.iso.date(),
    until: z.iso.date(),
    type: z.enum(["full", "partial"]),
    start: z.string(),
    end: z.string(),
    reason: z.string().trim().max(500),
  })
  .refine(
    ({ date, until }) => {
      const days = (Date.parse(until) - Date.parse(date)) / 86400000;
      return days >= 0 && days < 31;
    },
    { message: "Choose an inclusive date range of at most 31 days." },
  )
  .refine(
    ({ date, until, type, start, end }) =>
      type === "full" ||
      (date === until &&
        /^([01]\d|2[0-3]):[0-5]\d$/.test(start) &&
        /^([01]\d|2[0-3]):[0-5]\d$/.test(end) &&
        start < end),
    { message: "Partial leave needs a single date and a valid time interval." },
  );

export const leavePreviewSchema = z.object({
  conflicts: availabilityConflictsSchema,
  entitlement: z.array(
    z.object({
      id: z.string(),
      date: z.iso.date(),
      days: z.number().min(0).max(1),
      paid: z.number().min(0).max(1),
      unpaid: z.number().min(0).max(1),
    }),
  ),
  impact: z.array(
    z.object({
      date: z.iso.date(),
      area_id: z.string(),
      locality: z.string(),
      hour: z.number().int().min(6).max(20),
      before: z.number().nonnegative(),
      after: z.number().nonnegative(),
      demand: z.number().nonnegative(),
      required: z.number().nonnegative(),
      shortage_before: z.number().nonnegative(),
      shortage_after: z.number().nonnegative(),
    }),
  ),
});
export type LeavePreview = z.infer<typeof leavePreviewSchema>;

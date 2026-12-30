import { formatTimeInIndia } from "@/lib/format-time";
import type { AvailabilityConflict } from "@/lib/validation/workforce-availability";

export function AvailabilityConflicts({
  conflicts,
}: {
  conflicts: readonly AvailabilityConflict[];
}) {
  if (conflicts.length === 0) return null;
  return (
    <ul
      className="mt-4 space-y-3"
      aria-label="Confirmed visits preventing this change"
    >
      {conflicts.map((conflict, index) => (
        <li
          key={`${conflict.booking_id}-${conflict.occurrence_id}-${conflict.date}-${index}`}
          className="border-border rounded-xl border p-4 text-sm"
        >
          <p className="font-semibold">
            {conflict.cook_name} · {conflict.date} ·{" "}
            {formatTimeInIndia(conflict.start)}–
            {formatTimeInIndia(conflict.end)}
          </p>
          <p className="mt-1">{conflict.reason}</p>
          <p className="text-muted-foreground mt-2 break-all">
            Booking {conflict.booking_id}
          </p>
          {conflict.occurrence_id && (
            <p className="text-muted-foreground break-all">
              Visit {conflict.occurrence_id}
            </p>
          )}
          {conflict.recurring_series && (
            <p className="mt-2">
              Recurring series: this is a representative affected date. The
              whole series is protected.
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

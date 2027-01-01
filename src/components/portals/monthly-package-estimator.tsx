"use client";

import { useState, useTransition, type FormEvent } from "react";
import { previewMonthlyPackage } from "@/app/actions/customer-bookings";
import { MonthlyPackagePurchase } from "@/components/portals/monthly-package-purchase";

const weekdays = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

function formatDate(date: string) {
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(new Date(`${date}T00:00:00+05:30`));
}

export function MonthlyPackageEstimator({
  enabledDurations,
  addressId,
  cookId,
  partySize,
  selectedItems,
  assignmentMode,
  startDate,
  startTime,
  duration,
}: {
  enabledDurations: number[];
  addressId?: string;
  cookId?: string;
  partySize?: number;
  selectedItems?: { kind: "dish" | "extra"; id: string; name: string; dietaryType?: "vegetarian" | "egg" | "non_vegetarian" }[];
  assignmentMode?: "choose" | "auto";
  startDate?: string;
  startTime?: string;
  duration?: number;
}) {
  const [frequency, setFrequency] = useState<"monthly_once" | "monthly_twice">(
    "monthly_once",
  );
  const [weeklyOff, setWeeklyOff] = useState(7);
  const [secondTime, setSecondTime] = useState("18:00");
  const [secondDuration, setSecondDuration] = useState(60);
  const [result, setResult] = useState<Awaited<
    ReturnType<typeof previewMonthlyPackage>
  > | null>(null);
  const [isPending, startTransition] = useTransition();
  const durations = [...new Set([60, 90, 120, 150, ...enabledDurations])].sort(
    (a, b) => a - b,
  );
  const packageStartDate = startDate ?? "";
  const firstTime = startTime ?? "09:00";
  const firstDuration = duration ?? 60;

  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setResult(null);
    startTransition(async () => {
      setResult(
        await previewMonthlyPackage({
          startDate: packageStartDate,
          frequency,
          weeklyOff,
          startTimes:
            frequency === "monthly_once"
              ? [firstTime]
              : [firstTime, secondTime],
          durations:
            frequency === "monthly_once"
              ? [firstDuration]
              : [firstDuration, secondDuration],
        }),
      );
    });
  }

  function clearResult() {
    setResult(null);
  }

  return (
    <section className="border-border bg-background rounded-2xl border p-5">
      <h3 className="font-semibold">Monthly package type</h3>
      <p className="text-muted-foreground mt-3 text-sm leading-relaxed">
        Choose your monthly visit frequency. The price, visits and terms are
        loaded from the current package configuration.
      </p>
      <form onSubmit={preview} className="mt-4 space-y-4">
        <fieldset
          disabled={isPending}
          className="grid gap-3 disabled:opacity-70 sm:grid-cols-2"
        >
          {[
            ["monthly_once", "Once daily", "26 visits"],
            ["monthly_twice", "Twice daily", "52 visits"],
          ].map(([value, label, visits]) => (
            <label
              key={value}
              className={`border-border flex cursor-pointer items-start gap-3 rounded-xl border p-4 ${
                frequency === value ? "border-primary bg-muted" : ""
              }`}
            >
              <input
                type="radio"
                name="monthlyPackageFrequency"
                value={value}
                checked={frequency === value}
                onChange={() => {
                  setFrequency(
                    value === "monthly_twice"
                      ? "monthly_twice"
                      : "monthly_once",
                  );
                  clearResult();
                }}
                className="accent-primary mt-1"
              />
              <span>
                <span className="block font-semibold">{label}</span>
                <span className="text-muted-foreground mt-1 block text-sm">
                  {visits} per monthly billing cycle
                </span>
              </span>
            </label>
          ))}
          {frequency === "monthly_twice" && (
            <>
              <label className="text-sm font-bold">
                Second visit start time
                <input
                  className="rg-field mt-2"
                  type="time"
                  value={secondTime}
                  required
                  onChange={(event) => {
                    setSecondTime(event.target.value);
                    clearResult();
                  }}
                />
              </label>
              <label className="text-sm font-bold">
                Second visit duration
                <select
                  className="rg-field mt-2"
                  value={secondDuration}
                  onChange={(event) => {
                    setSecondDuration(Number(event.target.value));
                    clearResult();
                  }}
                >
                  {durations.map((minutes) => (
                    <option key={minutes} value={minutes}>
                      {minutes} minutes
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <label className="text-sm font-bold">
            Weekly off
            <select
              className="rg-field mt-2"
              value={weeklyOff}
              onChange={(event) => {
                setWeeklyOff(Number(event.target.value));
                clearResult();
              }}
            >
              {weekdays.map((day, index) => (
                <option key={day} value={index + 1}>
                  {day}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
        <button
          type="submit"
          disabled={isPending || !packageStartDate}
          className="rg-action rg-action--primary disabled:opacity-70"
        >
          {isPending ? "Calculating…" : "Preview estimate"}
        </button>
      </form>
      {result?.error && (
        <p role="alert" className="text-warning-foreground mt-4 text-sm">
          {result.error}
        </p>
      )}
      {result?.preview && (
        <div
          className="bg-muted mt-4 rounded-xl p-4 text-sm"
          aria-live="polite"
        >
          <p className="font-semibold">
            Package estimate and purchase preview
          </p>
          <p className="mt-2">
            {formatDate(result.preview.activation_date)} to{" "}
            {formatDate(result.preview.expiry_date)} (
            {result.preview.duration_days} calendar days).{" "}
            {result.preview.visit_count} visits:{" "}
            <strong>
              {new Intl.NumberFormat("en-IN", {
                style: "currency",
                currency: "INR",
                minimumFractionDigits: result.preview.price_paise % 100 ? 2 : 0,
                maximumFractionDigits: 2,
              }).format(result.preview.price_paise / 100)}
            </strong>
            . Approximately{" "}
            {new Intl.NumberFormat("en-IN", {
              style: "currency",
              currency: "INR",
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            }).format(
              result.preview.price_paise / 100 / result.preview.visit_count,
            )}{" "}
            per visit.
          </p>
          {result.occurrences && (
            <details className="border-border mt-4 border-t pt-3">
              <summary className="cursor-pointer font-semibold">
                View {result.occurrences.length} proposed visits
              </summary>
              <p className="text-muted-foreground mt-2">
                No cooks are assigned. Times and eligibility must be confirmed
                before booking.
              </p>
              <ol className="mt-2 space-y-1">
                {result.occurrences.map((visit) => (
                  <li key={`${visit.service_date}-${visit.visit_slot}`}>
                    {formatDate(visit.service_date)} · Visit {visit.visit_slot}{" "}
                    · {visit.start_time.slice(0, 5)}–
                    {visit.end_time.slice(0, 5)} IST
                  </li>
                ))}
              </ol>
            </details>
          )}
          <p className="mt-2">
            Planned non-service dates:{" "}
            {result.preview.weekly_off_dates.map(formatDate).join(", ") ||
              "not yet available"}
            .{" "}
            {result.preview.duration_days === 30 &&
              " Any fifth occurrence of the chosen weekday is a service day."}
            {!result.preview.schedule_supported &&
              " This configuration needs a scheduling policy before it can be offered."}
          </p>
          {addressId && cookId && partySize && selectedItems && selectedItems.length > 0 && (
            <MonthlyPackagePurchase
              amountPaise={result.preview.price_paise}
              visitCount={result.preview.visit_count}
              startDate={result.preview.activation_date}
              expiryDate={result.preview.expiry_date}
              entitlementInput={{
                addressId,
                cookId,
                frequency,
                startDate: packageStartDate,
                weeklyOff,
                startTimes: frequency === "monthly_once" ? [firstTime] : [firstTime, secondTime],
                durations: frequency === "monthly_once" ? [firstDuration] : [firstDuration, secondDuration],
                partySize,
                assignmentMode: assignmentMode ?? "choose",
                selectedItems,
              }}
            />
          )}
          <p className="mt-2">
            You provide groceries; their cost is excluded. No taxes, fees or
            discounts are included. Unused visits expire at the end of the
            cycle. Customer cancellations use a visit; RasoiGo or cook
            cancellations are restored or rescheduled without extra charge.
          </p>
        </div>
      )}
    </section>
  );
}

import Link from "next/link";
import { CalendarDays, ChefHat, Clock3, MapPin, Users } from "lucide-react";
import { z } from "zod";
import { PortalShell } from "@/components/portals/portal-shell";
import { WorkforceOfflineNotice } from "@/components/portals/workforce-offline-notice";
import { CookServiceAreaSettings } from "@/components/portals/cook-service-area-settings";
import { AdminWorkforceSettings } from "@/components/portals/admin-workforce-settings";
import { WorkforceAvailabilityEditor } from "@/components/portals/workforce-availability-editor";
import {
  loadWorkforceData,
  loadWorkforcePlanningSettings,
  loadWorkforceBookability,
  loadCapacityForecast,
  loadPeakConcurrentForecast,
  loadHiringClassification,
  loadWorkforceWindowForecast,
} from "@/lib/database/workforce";
import { getIndiaDateKey } from "@/lib/cook-schedule";
import { formatTimeInIndia } from "@/lib/format-time";
import {
  projectWorkforceCapacity,
  summarizeOccurrenceDemand,
  workforceHour,
} from "@/lib/workforce";
import {
  calculateHiringRecommendation,
  summarizeCapacityForecast,
} from "@/lib/workforce-planning";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function InvalidFilters() {
  return (
    <PortalShell kind="admin" section="workforce">
      <div
        role="alert"
        className="border-border bg-background mt-8 rounded-xl border p-5"
      >
        <p className="font-semibold">Those workforce filters are not valid.</p>
        <Link
          href="/admin/workforce"
          className="text-primary mt-3 inline-flex min-h-11 items-center underline"
        >
          Reset filters
        </Link>
      </div>
    </PortalShell>
  );
}

export async function AdminWorkforce({
  admin,
  searchParams,
}: {
  admin: SupabaseClient<Database>;
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const date = first(params.date) ?? getIndiaDateKey(new Date());
  const rawHour = first(params.hour) ?? "9";
  const areaId = first(params.area) || null;
  const forecastHorizon = Number(first(params.forecast) ?? "7");
  const hour = Number(rawHour);
  const requestId = first(params.request) || null;
  if (
    !z.iso.date().safeParse(date).success ||
    !/^(?:[6-9]|1[0-9]|20)$/.test(rawHour) ||
    ![7, 15, 30].includes(forecastHorizon) ||
    (areaId !== null && !z.uuid().safeParse(areaId).success) ||
    (requestId !== null &&
      !/^(?:legacy|occurrence):[0-9a-f-]{36}$/i.test(requestId))
  ) {
    return <InvalidFilters />;
  }

  const [
    {
      cooks,
      areas,
      coverage,
      occurrences,
      occurrenceConflicts,
      capacities,
      availabilityOverrides,
      requests,
      attendance,
      leave,
    },
    planningSettings,
    forecast7,
    forecast15,
    forecast30,
    peakForecast7,
    hiring7,
    windowForecast7,
    hiring15,
    hiring30,
  ] = await Promise.all([
    loadWorkforceData(admin, date),
    loadWorkforcePlanningSettings(admin),
    loadCapacityForecast(admin, date, 7, areaId),
    loadCapacityForecast(admin, date, 15, areaId),
    loadCapacityForecast(admin, date, 30, areaId),
    loadPeakConcurrentForecast(admin, date, 7, areaId),
    loadHiringClassification(admin, date, 7, areaId),
    loadWorkforceWindowForecast(admin, date, 7, areaId),
    loadHiringClassification(admin, date, 15, areaId),
    loadHiringClassification(admin, date, 30, areaId),
  ]);
  const mealId = first(params.meal) ?? "breakfast_lunch";
  const selectedMeal = planningSettings.windows.find(
    (window) => window.id === mealId,
  );
  if (!selectedMeal) return <InvalidFilters />;
  const hiring = calculateHiringRecommendation(
    null,
    null,
    planningSettings.reserve,
  );
  const sortedAreas = [...areas].sort((a, b) => a.name.localeCompare(b.name));
  if (areaId !== null && !areas.some((area) => area.id === areaId)) {
    return <InvalidFilters />;
  }
  const coverageByCook = new Map<string, string[]>();
  for (const entry of coverage) {
    const areaIds = coverageByCook.get(entry.cook_id) ?? [];
    areaIds.push(entry.service_area_id);
    coverageByCook.set(entry.cook_id, areaIds);
  }
  const workforce = projectWorkforceCapacity(
    cooks,
    coverageByCook,
    areaId,
    capacities,
  );
  const requestKey = (request: {
    booking_id: string;
    occurrence_id: string | null;
  }) =>
    request.occurrence_id
      ? `occurrence:${request.occurrence_id}`
      : `legacy:${request.booking_id}`;
  const selectedRequest = requests.find(
    (request) => requestKey(request) === requestId,
  );
  if (requestId !== null && !selectedRequest) return <InvalidFilters />;
  const bookableCooks = selectedRequest
    ? new Set(
        (await loadWorkforceBookability(admin, date, selectedRequest)).map(
          ({ cook_id }) => cook_id,
        ),
      )
    : null;
  const selected = workforceHour(workforce, date, hour);
  const occurrenceDemand = summarizeOccurrenceDemand(
    occurrences,
    date,
    hour,
    areaId,
  );
  const occurrenceRequirement = calculateHiringRecommendation(
    occurrenceDemand.peak,
    0,
    20,
  );
  const conflicts = occurrenceConflicts.filter(
    (conflict) =>
      areaId === null ||
      conflict.first_area_id === areaId ||
      conflict.second_area_id === areaId,
  );
  const unknownOccurrenceLocalities = occurrences.filter(
    (occurrence) => occurrence.service_area_id === null,
  ).length;
  const unconfiguredCount = cooks.filter(
    (cook) =>
      cook.is_active &&
      !(coverageByCook.get(cook.id) ?? []).some((id) =>
        areas.some((area) => area.id === id),
      ),
  ).length;
  const activeCount = workforce.filter((entry) => entry.cook.is_active).length;
  const registeredCount = cooks.length;
  const inactiveCount = cooks.filter((cook) => !cook.is_active).length;
  const pendingLeaveCount = leave.filter(
    (request) => request.status === "pending",
  ).length;
  const approvedLeaveCount = leave.filter(
    (request) => request.status === "approved",
  ).length;
  const scheduledCookIds = new Set(
    occurrences
      .filter(
        (occurrence) =>
          occurrence.assigned_cook_id !== null &&
          occurrence.status !== "cancelled",
      )
      .map((occurrence) => occurrence.assigned_cook_id as string),
  );
  const attendanceCount = attendance.filter(
    (visit) => visit.arrived_at !== null || visit.completed_at !== null,
  ).length;
  const overloadedCount = [...capacities.values()].filter(
    (capacity) =>
      capacity.schedule_conflict ||
      !capacity.within_capacity ||
      (capacity.total_minutes !== null &&
        capacity.total_minutes > capacity.capacity_minutes),
  ).length;
  const underutilizedCount = [...capacities.values()].filter(
    (capacity) =>
      capacity.workload_known &&
      capacity.within_capacity &&
      capacity.capacity_minutes > 0 &&
      (capacity.total_minutes ?? 0) <= capacity.capacity_minutes * 0.25,
  ).length;
  const localityPending = cooks.filter(
    (cook) =>
      !cook.primary_service_area_id ||
      !areas.some((area) => area.id === cook.primary_service_area_id) ||
      !(coverageByCook.get(cook.id) ?? []).includes(
        cook.primary_service_area_id,
      ),
  );
  const hoursPending = cooks.filter(
    (cook) => !cook.evening_available_from || !cook.evening_available_to,
  );
  const selectedAvailable = new Set(
    selected.available.map((entry) => entry.cook.id),
  );
  const selectedAssigned = new Set(
    selected.assigned.map((entry) => entry.cook.id),
  );
  const selectedOnLeave = new Set(
    selected.onLeave.map((entry) => entry.cook.id),
  );
  const period = (startHour: number) =>
    `${formatTimeInIndia(`${String(startHour).padStart(2, "0")}:00`).replace(" IST", "")}–${formatTimeInIndia(`${String(startHour + 1).padStart(2, "0")}:00`)}`;
  const visitTime = (value: string) =>
    new Intl.DateTimeFormat("en-IN", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Asia/Kolkata",
    }).format(new Date(value));
  const dateLabel = new Intl.DateTimeFormat("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(new Date(`${date}T12:00:00+05:30`));
  const localityLabel =
    areas.find((area) => area.id === areaId)?.name ?? "All localities";
  const hourly = Array.from({ length: 15 }, (_, index) => {
    const value = index + 6;
    return { hour: value, ...workforceHour(workforce, date, value) };
  });
  const chartMaximum = Math.max(
    1,
    ...hourly.flatMap((slot) => [slot.available.length, slot.assigned.length]),
  );
  const hourHref = (value: number, serviceDate = date) => {
    const query = new URLSearchParams({
      date: serviceDate,
      hour: String(value),
      meal: mealId,
    });
    if (areaId) query.set("area", areaId);
    if (requestId && serviceDate === date) query.set("request", requestId);
    return `/admin/workforce?${query}`;
  };
  const timeFormatter = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Asia/Kolkata",
  });
  const reservationTime = (start: number, end: number) =>
    [start, end].every((value) => getIndiaDateKey(new Date(value)) === date)
      ? `${formatTimeInIndia(timeFormatter.format(start)).replace(" IST", "")}–${formatTimeInIndia(timeFormatter.format(end))}`
      : `${visitTime(new Date(start).toISOString())}–${visitTime(new Date(end).toISOString())}`;
  const sortedWorkforce = [...workforce].sort(
    (a, b) =>
      Number(selectedAssigned.has(b.cook.id)) -
        Number(selectedAssigned.has(a.cook.id)) ||
      Number(selectedOnLeave.has(b.cook.id)) -
        Number(selectedOnLeave.has(a.cook.id)) ||
      a.cook.display_name.localeCompare(b.cook.display_name),
  );
  const forecastOutlooks = [
    { days: 7 as const, rows: forecast7 },
    { days: 15 as const, rows: forecast15 },
    { days: 30 as const, rows: forecast30 },
  ];
  const selectedForecastRows =
    forecastHorizon === 15
      ? forecast15
      : forecastHorizon === 30
        ? forecast30
        : forecast7;
  const selectedMealForecastRows = selectedForecastRows.filter(
    (row) => row.meal_window_id === mealId,
  );

  return (
    <PortalShell kind="admin" section="workforce">
      <WorkforceOfflineNotice />
      <section
        aria-labelledby="selected-workforce-date"
        className="rg-card mt-6 overflow-hidden"
      >
        <div className="bg-sage-soft flex flex-wrap items-start justify-between gap-4 p-5 sm:p-6">
          <div className="flex min-w-0 items-start gap-3">
            <CalendarDays
              aria-hidden="true"
              className="text-primary mt-1 size-6 shrink-0"
            />
            <div className="min-w-0">
              <p className="text-primary text-sm font-bold">Service date</p>
              <h2
                id="selected-workforce-date"
                className="mt-1 font-serif text-2xl break-words sm:text-3xl"
              >
                {dateLabel}
              </h2>
              <p className="text-muted-foreground mt-2 text-sm">
                Bookings appear on the date of the visit, not the date they were
                created.
              </p>
            </div>
          </div>
          <Link
            href={hourHref(hour, getIndiaDateKey(new Date()))}
            className="rg-action rg-action--secondary shrink-0"
          >
            View today
          </Link>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2 px-5 py-4 text-sm sm:px-6">
          <p className="flex min-w-0 items-center gap-2">
            <MapPin
              aria-hidden="true"
              className="text-primary size-4 shrink-0"
            />
            <span className="min-w-0 break-words">{localityLabel}</span>
          </p>
          <p className="flex items-center gap-2">
            <Clock3
              aria-hidden="true"
              className="text-primary size-4 shrink-0"
            />
            {period(hour)}
          </p>
        </div>
      </section>
      <form
        key={`${date}:${rawHour}:${areaId ?? "all"}:${mealId}`}
        className="rg-card mt-4 grid gap-4 p-5 sm:grid-cols-2 sm:p-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(13rem,1.3fr)_auto]"
        method="get"
        action="/admin/workforce"
      >
        <input type="hidden" name="meal" value={mealId} />
        <div>
          <label htmlFor="workforce-date" className="text-sm font-bold">
            Date
          </label>
          <input
            id="workforce-date"
            className="rg-field mt-2"
            type="date"
            name="date"
            defaultValue={date}
            required
          />
        </div>
        <div>
          <label htmlFor="workforce-area" className="text-sm font-bold">
            Locality
          </label>
          <select
            id="workforce-area"
            name="area"
            defaultValue={areaId ?? ""}
            className="rg-field mt-2"
          >
            <option value="">All localities</option>
            {sortedAreas.map((area) => (
              <option key={area.id} value={area.id}>
                {area.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="workforce-hour" className="text-sm font-bold">
            Time window
          </label>
          <select
            id="workforce-hour"
            name="hour"
            defaultValue={rawHour}
            className="rg-field mt-2"
          >
            {Array.from({ length: 15 }, (_, index) => index + 6).map(
              (value) => (
                <option key={value} value={value}>
                  {period(value)}
                </option>
              ),
            )}
          </select>
        </div>
        <button className="rg-action rg-action--primary self-end" type="submit">
          Update view
        </button>
      </form>

      {areas.length === 0 && (
        <p
          role="status"
          className="border-border bg-background mt-5 rounded-xl border p-4"
        >
          No active localities are configured. Cooks cannot select localities
          until they are added.
        </p>
      )}
      {unknownOccurrenceLocalities > 0 && (
        <p role="status" className="bg-sun-soft mt-4 rounded-xl p-4 text-sm">
          {unknownOccurrenceLocalities} individual visits have no saved
          locality. They are included in all localities, but not a specific
          locality.
        </p>
      )}

      <section
        aria-label={`Workforce for ${period(hour)}`}
        className="mt-6 grid grid-cols-2 gap-3 xl:grid-cols-3"
      >
        {[
          {
            label: "Registered cooks",
            value: registeredCount,
            icon: Users,
            tone: "bg-muted text-foreground",
            note: "All stored cook profiles",
          },
          {
            label: "Inactive cooks",
            value: inactiveCount,
            icon: Users,
            tone: "bg-muted text-foreground",
            note: "Profiles not currently active",
          },
          {
            label: "Scheduled cooks",
            value: scheduledCookIds.size,
            icon: CalendarDays,
            tone: "bg-clay-soft text-accent",
            note: "Assigned to an occurrence",
          },
          {
            label: "Free for the full hour",
            value: selected.available.length,
            icon: ChefHat,
            tone: "bg-sage-soft text-primary",
            note: "Working time and residual daily capacity",
          },
          {
            label: "Eligible and free for the hour",
            value: selected.eligible.length,
            icon: ChefHat,
            tone: "bg-sage-soft text-primary",
            note: "Primary locality and approved documents",
          },
          {
            label: "Unavailable for the full hour",
            value: selected.unavailable.length,
            icon: Clock3,
            tone: "bg-muted text-foreground",
            note: "Includes booked, off, leave and inactive cooks",
          },
          {
            label: "Booked during the hour",
            value: selected.assigned.length,
            icon: CalendarDays,
            tone: "bg-clay-soft text-accent",
            note: "Any booking overlap",
          },
          {
            label: "Active cooks on approved leave",
            value: selected.onLeave.length,
            icon: Clock3,
            tone: "bg-sun-soft text-warning-foreground",
            note: "May also have a booking",
          },
          {
            label: "Active cooks",
            value: activeCount,
            icon: Users,
            tone: "bg-muted text-foreground",
            note: `${workforce.length - activeCount} inactive profiles`,
          },
          {
            label: "Approved leave today",
            value: approvedLeaveCount,
            icon: Clock3,
            tone: "bg-sun-soft text-warning-foreground",
            note: "Blocks the selected date",
          },
          {
            label: "Pending leave today",
            value: pendingLeaveCount,
            icon: Clock3,
            tone: "bg-muted text-foreground",
            note: "Does not block allocation",
          },
          {
            label: "Attendance recorded",
            value: attendanceCount,
            icon: Clock3,
            tone: "bg-sage-soft text-primary",
            note: "Arrived or completed today",
          },
          {
            label: "Overloaded cooks",
            value: overloadedCount,
            icon: Clock3,
            tone: "bg-sun-soft text-warning-foreground",
            note: "Conflict or workload above capacity",
          },
          {
            label: "Underutilized cooks",
            value: underutilizedCount,
            icon: ChefHat,
            tone: "bg-muted text-foreground",
            note: "Known workload at or below 25%",
          },
        ].map(({ label, value, icon: Icon, tone, note }) => (
          <div className="rg-card min-w-0 p-4 sm:p-5" key={label}>
            <span className={`mb-3 inline-flex rounded-xl p-2 ${tone}`}>
              <Icon aria-hidden="true" className="size-5" />
            </span>
            <p className="text-muted-foreground text-sm font-semibold">
              {label}
            </p>
            <p className="mt-2 font-serif text-4xl tabular-nums">{value}</p>
            <p className="text-muted-foreground mt-2 text-xs">{note}</p>
          </div>
        ))}
      </section>
      <p className="text-muted-foreground mt-3 text-xs leading-relaxed">
        General availability includes dated working hours, leave, cooking, saved
        travel, buffers and remaining daily capacity. Eligibility adds
        primary-locality and document checks; only the request-specific check
        below establishes bookability.
      </p>
      <section
        className="rg-card mt-6 p-5"
        aria-labelledby="request-bookability"
      >
        <h2 id="request-bookability" className="font-serif text-2xl">
          Request-specific bookability
        </h2>
        <p className="text-muted-foreground mt-2 text-sm">
          Check an existing future visit using its actual address, cuisine,
          start time and duration. SQL also checks locality, assignments,
          travel, leave and workload. This does not assign or change a booking.
          Counts apply to the selected request, not the chart hour.
        </p>
        <form
          method="get"
          className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
        >
          <input type="hidden" name="date" value={date} />
          <input type="hidden" name="hour" value={rawHour} />
          <input type="hidden" name="meal" value={mealId} />
          {areaId && <input type="hidden" name="area" value={areaId} />}
          <label
            htmlFor="workforce-request"
            className="min-w-0 flex-1 text-sm font-bold"
          >
            Future request on this date
            <select
              id="workforce-request"
              name="request"
              className="rg-field mt-2"
              defaultValue={requestId ?? ""}
            >
              <option value="">Choose a request</option>
              {requests.map((request) => (
                <option key={requestKey(request)} value={requestKey(request)}>
                  {request.occurrence_id ? "Visit" : "Legacy booking"}{" "}
                  {(request.occurrence_id ?? request.booking_id).slice(0, 8)} ·{" "}
                  {formatTimeInIndia(request.start_time)}–
                  {formatTimeInIndia(request.end_time)}
                </option>
              ))}
            </select>
          </label>
          <button className="rg-action rg-action--secondary sm:shrink-0">
            Check bookability
          </button>
        </form>
        <p className="mt-4 font-semibold" role="status">
          {bookableCooks === null
            ? "Bookable cooks: not checked"
            : `Bookable cooks in this locality view: ${workforce.filter(({ cook }) => bookableCooks.has(cook.id)).length}`}
        </p>
        {requests.length === 0 && (
          <p className="text-muted-foreground mt-2 text-sm">
            No future requests on this date. Choose a future service date to
            check an existing request.
          </p>
        )}
      </section>
        <section
          aria-labelledby="capacity-forecast"
          className="rg-card mt-6 p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 id="capacity-forecast" className="font-serif text-2xl">
                Capacity planning and hiring outlook
              </h2>
              <p className="text-muted-foreground mt-2 max-w-3xl text-sm">
                Advisory forecast only. Demand uses confirmed future visits and,
                when available, matching weekday history. Capacity uses Phase 2
                SQL eligibility, dated availability, approved leave, travel,
                buffers and the 480-minute daily workload cap.
              </p>
            </div>
            <form method="get" className="flex items-end gap-3">
              <input type="hidden" name="date" value={date} />
              <input type="hidden" name="hour" value={rawHour} />
              <input type="hidden" name="meal" value={mealId} />
              {areaId && <input type="hidden" name="area" value={areaId} />}
              <label htmlFor="forecast-horizon" className="text-sm font-bold">
                Outlook
                <select
                  id="forecast-horizon"
                  name="forecast"
                  defaultValue={String(forecastHorizon)}
                  className="rg-field mt-2"
                >
                  <option value="7">Next 7 days</option>
                  <option value="15">Next 15 days</option>
                  <option value="30">Next 30 days</option>
                </select>
              </label>
              <button className="rg-action rg-action--secondary" type="submit">
                View
              </button>
            </form>
          </div>

          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            {forecastOutlooks.map(({ days, rows }) => {
              const summary = summarizeCapacityForecast(rows);
              return (
                <div key={days} className="border-border rounded-xl border p-4">
                  <p className="text-sm font-bold">{days}-day outlook</p>
                  <p className="mt-2 font-serif text-3xl tabular-nums">
                    {summary.status === "INSUFFICIENT_DATA"
                      ? "No data"
                      : summary.forecastVisits}
                  </p>
                  <p className="text-muted-foreground mt-1 text-xs">
                    forecast visits · peak reserve {summary.peakRequiredCooks}
                  </p>
                  <p className="text-muted-foreground mt-2 text-xs">
                    {summary.shortageRows > 0
                      ? `${summary.shortageRows} locality/window shortage rows`
                      : "No forecast reserve shortages"}
                  </p>
                </div>
              );
            })}
          </div>

          {windowForecast7.length > 0 && (
            <section
              aria-labelledby="hourly-window-demand"
              className="mt-5 border-border rounded-xl border p-4"
            >
              <h3 id="hourly-window-demand" className="font-serif text-xl">
                Hourly locality demand
              </h3>
              <p className="text-muted-foreground mt-1 text-sm">
                Observed overlapping visits use exact intervals; available cooks
                are free for the complete hour and remain within the 480-minute
                workload cap.
              </p>
              <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {windowForecast7
                  .filter((row) => row.service_date === date)
                  .map((row) => (
                    <div
                      key={`${row.service_date}:${row.area_id}:${row.hour}`}
                      className="border-border rounded-lg border p-3 text-sm"
                    >
                      <p className="font-bold">
                        {period(row.hour)} · {row.area_name}
                      </p>
                      <p className="mt-1 text-muted-foreground">
                        Peak {row.peak_concurrent_demand} · Available {row.available_cooks}
                      </p>
                      <p className="mt-1">
                        Required with reserve {row.required_cooks}
                        {row.surplus_cooks < 0
                          ? ` · Shortage ${Math.abs(row.surplus_cooks)}`
                          : " · No reserve shortage"}
                      </p>
                      <p className="text-muted-foreground mt-1 text-xs">
                        {row.confirmed_occurrences} observed intervals · {row.confidence}
                      </p>
                    </div>
                  ))}
              </div>
            </section>
          )}

          <section
            aria-labelledby="hiring-horizons"
            className="mt-5 border-border rounded-xl border p-4"
          >
            <h3 id="hiring-horizons" className="font-serif text-xl">
              Hiring horizon classifications
            </h3>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              {[
                { days: 7, rows: hiring7 },
                { days: 15, rows: hiring15 },
                { days: 30, rows: hiring30 },
              ].map(({ days, rows }) => (
                <div key={days} className="border-border rounded-lg border p-3 text-sm">
                  <p className="font-bold">{days}-day outlook</p>
                  {rows.length === 0 ? (
                    <p className="text-muted-foreground mt-2 text-xs">
                      Insufficient forecast data.
                    </p>
                  ) : (
                    rows.map((row) => (
                      <div key={row.area_id} className="mt-2">
                        <p>{row.area_name}</p>
                        <p className="text-muted-foreground text-xs">
                          {row.classification.replaceAll("_", " ").toLowerCase()} ·
                          {" "}{row.shortage_dates} shortage dates
                        </p>
                      </div>
                    ))
                  )}
                </div>
              ))}
            </div>
          </section>

          {selectedMealForecastRows.length === 0 ? (
            <p role="status" className="bg-sun-soft mt-5 rounded-xl p-4 text-sm">
              Insufficient data: no active locality or forecast row is available.
              Demand has not been fabricated.
            </p>
          ) : (
            <div className="mt-5 overflow-x-auto">
              <table className="w-full min-w-[760px] border-collapse text-sm">
                <caption className="sr-only">
                  Locality and meal-window capacity forecast
                </caption>
                <thead>
                  <tr className="border-border border-b text-left">
                    <th className="py-3 pr-4">Date / locality</th>
                    <th className="px-3 py-3">Demand</th>
                    <th className="px-3 py-3">Reserve requirement</th>
                    <th className="px-3 py-3">Available / eligible</th>
                    <th className="px-3 py-3">Capacity</th>
                    <th className="px-3 py-3">Confidence</th>
                    <th className="py-3 pl-3">Recommendation</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedMealForecastRows.map((row) => (
                    <tr
                      key={`${row.service_date}:${row.area_id}:${row.meal_window_id}`}
                      className="border-border border-b align-top"
                    >
                      <td className="py-3 pr-4">
                        <p className="font-semibold">
                          {new Intl.DateTimeFormat("en-IN", {
                            day: "numeric",
                            month: "short",
                            timeZone: "Asia/Kolkata",
                          }).format(new Date(`${row.service_date}T12:00:00+05:30`))}
                        </p>
                        <p className="text-muted-foreground text-xs">
                          {row.area_name}
                        </p>
                        <p className="text-muted-foreground mt-1 text-xs">
                          {row.meal_window_label}
                        </p>
                      </td>
                      <td className="px-3 py-3 tabular-nums">
                        {row.forecast_visits}
                        <span className="text-muted-foreground block text-xs">
                          {row.confirmed_visits} confirmed
                        </span>
                      </td>
                      <td className="px-3 py-3 tabular-nums">
                        {row.required_cooks}
                        <span className="text-muted-foreground block text-xs">
                          20% reserve
                        </span>
                      </td>
                      <td className="px-3 py-3 tabular-nums">
                        {row.available_cooks} / {row.eligible_cooks}
                        <span className="text-muted-foreground block text-xs">
                          available / eligible
                        </span>
                      </td>
                      <td className="px-3 py-3 tabular-nums">
                        {row.capacity_minutes - row.existing_workload_minutes} min
                        <span className="text-muted-foreground block text-xs">
                          residual before 480-min window cap
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <p className="font-semibold">{row.confidence}</p>
                        <p className="text-muted-foreground mt-1 text-xs">
                          {row.historical_observations} matching history rows
                        </p>
                      </td>
                      <td className="py-3 pl-3">
                        <p>{row.recommendation}</p>
                        <p className="text-muted-foreground mt-1 text-xs">
                          {row.limitation}
                        </p>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="mt-5 grid gap-4 lg:grid-cols-2">
            <section className="border-border rounded-xl border p-4" aria-labelledby="peak-concurrent-demand">
              <h3 id="peak-concurrent-demand" className="font-serif text-xl">
                Peak concurrent demand
              </h3>
              {peakForecast7.length === 0 ? (
                <p className="text-muted-foreground mt-2 text-sm">
                  Insufficient data: no confirmed interval demand is available.
                </p>
              ) : (
                <div className="mt-3 space-y-2">
                  {peakForecast7.slice(0, 7).map((row) => (
                    <div
                      key={`${row.service_date}:${row.area_id}`}
                      className="flex items-start justify-between gap-3 border-b pb-2 text-sm last:border-b-0"
                    >
                      <div>
                        <p className="font-semibold">
                          {row.service_date} · {row.area_name}
                        </p>
                        <p className="text-muted-foreground text-xs">
                          {row.confirmed_occurrences} confirmed intervals · {row.confidence}
                        </p>
                      </div>
                      <p className="shrink-0 text-right font-bold">
                        Peak {row.peak_concurrent_demand}
                        <span className="text-muted-foreground block text-xs">
                          Reserve {row.required_cooks}
                        </span>
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </section>
            <section className="border-border rounded-xl border p-4" aria-labelledby="hiring-classification">
              <h3 id="hiring-classification" className="font-serif text-xl">
                Intelligent hiring classification
              </h3>
              {hiring7.length === 0 ? (
                <p className="text-muted-foreground mt-2 text-sm">
                  Insufficient forecast data.
                </p>
              ) : (
                <div className="mt-3 space-y-3">
                  {hiring7.map((row) => (
                    <div
                      key={row.area_id}
                      className="border-border rounded-lg border p-3 text-sm"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <p className="font-semibold">{row.area_name}</p>
                        <p className="text-right font-bold">
                          {row.classification.replaceAll("_", " ").toLowerCase()}
                        </p>
                      </div>
                      <p className="text-muted-foreground mt-2 text-xs">
                        {row.shortage_dates} shortage dates · Peak reserve {row.peak_required_cooks} · Available {row.peak_available_cooks} · {row.confidence}
                      </p>
                      <p className="mt-2 text-xs leading-relaxed">{row.reason}</p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
          <p className="text-muted-foreground mt-4 text-xs leading-relaxed">
            Hiring recommendations are advisory and never activate, onboard or
            change cooks. Request-specific cook assignment must still use the SQL
            allocation/bookability checks.
          </p>
        </section>
      <WorkforceAvailabilityEditor
        cooks={cooks}
        overrides={availabilityOverrides}
        today={getIndiaDateKey(new Date())}
      />
      {!workforce.some((entry) => entry.visits.length > 0) && (
        <p role="status" className="bg-sage-soft mt-4 rounded-xl p-4 text-sm">
          No confirmed reservations match this service date and locality. Change
          the date above to see future bookings.
        </p>
      )}

      <section
        className="rg-card mt-6 p-4 sm:p-6"
        aria-labelledby="hourly-workforce"
      >
        <h2 id="hourly-workforce" className="font-serif text-2xl">
          Availability by hour
        </h2>
        <p className="text-muted-foreground mt-1 text-sm">
          Select an hour to inspect it. Free counts require the entire hour;
          booked counts include any overlap. All times are IST.
        </p>
        <div className="text-muted-foreground mt-4 flex flex-wrap gap-x-5 gap-y-2 text-xs">
          <span className="inline-flex items-center gap-2">
            <span
              aria-hidden="true"
              className="bg-primary h-2 w-5 rounded-full"
            />{" "}
            Free
          </span>
          <span className="inline-flex items-center gap-2">
            <span
              aria-hidden="true"
              className="bg-accent h-2 w-5 rounded-full"
            />{" "}
            Booked
          </span>
          <span>
            Shared scale: 0–{chartMaximum} cooks. Counts can overlap with leave.
          </span>
        </div>
        <ul className="mt-4 space-y-1">
          {hourly.map((slot) => (
            <li key={slot.hour}>
              <Link
                href={hourHref(slot.hour)}
                aria-current={slot.hour === hour ? "true" : undefined}
                aria-label={`${period(slot.hour)}: ${slot.available.length} free, ${slot.assigned.length} booked, ${slot.onLeave.length} on approved leave. Show this hour`}
                className={`focus-visible:outline-primary grid min-h-11 grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 rounded-xl border px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 sm:grid-cols-[5rem_minmax(0,1fr)_minmax(0,1fr)] ${
                  slot.hour === hour
                    ? "border-primary bg-sage-soft"
                    : "hover:bg-muted border-transparent"
                }`}
              >
                <span className="row-span-2 font-semibold sm:row-span-1">
                  {formatTimeInIndia(
                    `${String(slot.hour).padStart(2, "0")}:00`,
                  ).replace(" IST", "")}
                  {slot.hour === hour && (
                    <span className="text-primary mt-1 block text-xs">
                      Selected
                    </span>
                  )}
                </span>
                <span aria-hidden="true" className="grid gap-1">
                  <span className="bg-muted block h-2 overflow-hidden rounded-full">
                    <span
                      className="bg-primary block h-full rounded-full"
                      style={{
                        width: `${(slot.available.length / chartMaximum) * 100}%`,
                      }}
                    />
                  </span>
                  <span className="bg-muted block h-2 overflow-hidden rounded-full">
                    <span
                      className="bg-accent block h-full rounded-full"
                      style={{
                        width: `${(slot.assigned.length / chartMaximum) * 100}%`,
                      }}
                    />
                  </span>
                </span>
                <span className="text-muted-foreground text-xs leading-relaxed sm:text-right">
                  <span className="text-primary font-bold">
                    {slot.available.length} free
                  </span>
                  {" · "}
                  <span className="text-accent font-bold">
                    {slot.assigned.length} booked
                  </span>
                  {" · "}
                  {slot.onLeave.length} on approved leave
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8" aria-labelledby="workforce-cooks">
        <h2 id="workforce-cooks" className="font-serif text-2xl">
          Cook schedules
        </h2>
        <p className="text-muted-foreground mt-1 text-sm">
          Booked cooks appear first. Status is for {period(hour)}; workload and
          reservations cover the selected service date.
        </p>
        {workforce.length === 0 ? (
          <div className="border-border bg-background mt-4 rounded-xl border border-dashed p-5">
            <p className="font-semibold">No cook profiles match this view</p>
            <Link
              href="/admin/cooks"
              className="text-primary mt-2 inline-flex min-h-11 items-center underline"
            >
              View cooks
            </Link>
          </div>
        ) : (
          <ul className="mt-4 grid gap-4 lg:grid-cols-2">
            {sortedWorkforce.map((entry) => {
              const status = selectedAssigned.has(entry.cook.id)
                ? `Booked during this hour${selectedOnLeave.has(entry.cook.id) ? " · Approved leave conflict" : ""}`
                : !entry.cook.is_active
                  ? "Inactive"
                  : selectedOnLeave.has(entry.cook.id)
                    ? "Approved leave during this hour"
                    : !entry.configured
                      ? "Windows not confirmed"
                      : !entry.workingDay
                        ? "Weekly off"
                        : selectedAvailable.has(entry.cook.id)
                          ? "Free for the full hour"
                          : "Outside full-hour availability";
              return (
                <li key={entry.cook.id} className="rg-card min-w-0 p-5">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="bg-muted text-primary shrink-0 rounded-xl p-3">
                      <ChefHat aria-hidden="true" className="size-5" />
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold break-words">
                        {entry.cook.display_name}
                      </p>
                      <p
                        className={`mt-2 inline-flex rounded-lg px-2 py-1 text-sm font-semibold ${
                          selectedAssigned.has(entry.cook.id)
                            ? "bg-clay-soft text-accent"
                            : !entry.cook.is_active
                              ? "bg-muted text-muted-foreground"
                              : selectedOnLeave.has(entry.cook.id) ||
                                  !entry.configured
                                ? "bg-sun-soft text-warning-foreground"
                                : selectedAvailable.has(entry.cook.id)
                                  ? "bg-sage-soft text-primary"
                                  : "bg-muted text-muted-foreground"
                        }`}
                      >
                        {status}
                        {!entry.cook.is_active &&
                        selectedAssigned.has(entry.cook.id)
                          ? " · Inactive profile"
                          : ""}
                      </p>
                      {entry.occurrenceOverlap && (
                        <p className="mt-1 text-sm font-semibold">
                          Potential overlapping reservations; check for a
                          duplicate legacy schedule.
                        </p>
                      )}
                      <p className="text-muted-foreground mt-2 text-sm">
                        {entry.capacity.eligible
                          ? "Core eligibility verified"
                          : "Core eligibility incomplete"}
                        {bookableCooks &&
                          (bookableCooks.has(entry.cook.id)
                            ? " · Matches selected request"
                            : " · Not bookable for selected request")}
                      </p>
                    </div>
                  </div>
                  <p className="text-muted-foreground mt-4 text-sm">
                    {entry.capacity.capacity_minutes === 0
                      ? "No net working capacity"
                      : entry.utilization === null
                        ? "Utilization unavailable"
                        : `${entry.utilization}% of net daily capacity used`}
                  </p>
                  {entry.utilization !== null && (
                    <div
                      role="meter"
                      aria-label={`${entry.cook.display_name}: net daily capacity used`}
                      aria-valuemin={0}
                      aria-valuemax={Math.max(100, entry.utilization)}
                      aria-valuenow={entry.utilization}
                      className="bg-muted mt-2 h-2 overflow-hidden rounded-full"
                    >
                      <div
                        className="bg-accent h-full rounded-full"
                        style={{
                          width: `${Math.min(100, entry.utilization)}%`,
                        }}
                      />
                    </div>
                  )}
                  <p className="text-muted-foreground mt-3 text-xs leading-relaxed">
                    {entry.shifts.length > 0
                      ? `${entry.capacity.source === "dated_override" ? "Dated" : "Weekly"} windows: ${entry.shifts.map((shift) => reservationTime(shift.start, shift.end)).join(" · ")}`
                      : entry.workingDay
                        ? "Confirm split working hours to calculate availability."
                        : "Day off — no working window."}
                  </p>
                  <p className="text-muted-foreground mt-2 text-sm">
                    Cooking {Math.round(entry.capacity.cooking_minutes)} min ·
                    Travel{" "}
                    {entry.capacity.travel_minutes === null
                      ? "unknown"
                      : `${Math.round(entry.capacity.travel_minutes)} min`}{" "}
                    · Buffer {Math.round(entry.capacity.buffer_minutes)} min
                    {" · "}Net capacity{" "}
                    {Math.round(entry.capacity.capacity_minutes)} min
                  </p>
                  {(!entry.capacity.workload_known ||
                    !entry.capacity.within_capacity) && (
                    <p className="bg-sun-soft mt-2 rounded-lg p-3 text-sm">
                      Daily capacity or route conflict: not available for
                      additional work until reviewed.
                    </p>
                  )}
                  <div className="border-border mt-4 border-t pt-3">
                    <p className="text-sm font-bold">
                      Reservations on this date
                    </p>
                    {entry.visits.length === 0 ? (
                      <p className="text-muted-foreground mt-2 text-sm">
                        No confirmed reservations.
                      </p>
                    ) : (
                      <ul
                        className="mt-2 flex flex-wrap gap-2"
                        aria-label={`${entry.cook.display_name}: reservations`}
                      >
                        {[...entry.visits]
                          .sort((a, b) => a.start - b.start)
                          .map((visit, index) => (
                            <li
                              key={index}
                              className="bg-clay-soft text-accent max-w-full rounded-lg px-3 py-2 text-sm font-semibold break-words"
                            >
                              {reservationTime(visit.start, visit.end)}
                            </li>
                          ))}
                      </ul>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <p className="text-muted-foreground mt-3 text-xs leading-relaxed">
        Workload includes cooking, one saved travel leg between consecutive
        visits, and one configured buffer per visit, against leave-adjusted
        capacity (maximum 480 minutes). The workforce reserve never adds minutes
        to a visit. Completed individual visits use verified times where
        available. Reservations outside saved windows still count as booked.
      </p>

      <details
        className="rg-card mt-8"
        open={
          conflicts.length > 0 ||
          workforce.some((entry) => entry.occurrenceOverlap)
        }
      >
        <summary className="focus-visible:outline-primary min-h-11 cursor-pointer rounded-2xl p-5 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2">
          Visit demand and conflicts · {conflicts.length} individual visit
          conflicts
        </summary>
        <div className="border-border border-t p-5">
          <p className="text-muted-foreground mb-4 text-sm">
            Individual-visit figures exclude legacy reservations. Legacy
            reservations and assigned individual visits both contribute to the
            main booked-cook count.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {[
              [
                "Assigned individual visits during the hour",
                occurrenceDemand.assigned,
              ],
              ["Individual-visit peak", occurrenceDemand.peak],
              [
                "Cooks required for individual-visit peak (20% reserve)",
                occurrenceRequirement.status === "AVAILABLE"
                  ? occurrenceRequirement.required
                  : "Unavailable",
              ],
              [
                "Unassigned planned visits during the hour (not confirmed)",
                occurrenceDemand.unassignedPlanned,
              ],
              [
                "Potential overlapping schedules",
                workforce.filter((entry) => entry.occurrenceOverlap).length,
              ],
              [
                "Otherwise-free cooks unavailable due to leave",
                selected.leaveImpact.length,
              ],
            ].map(([label, value]) => (
              <div key={label} className="bg-muted rounded-xl p-4">
                <p className="text-muted-foreground text-sm">{label}</p>
                <p className="mt-2 font-serif text-2xl">{value}</p>
              </div>
            ))}
          </div>
          <h2 className="mt-6 font-serif text-2xl">
            Individual visit conflicts
          </h2>
          <p className="text-muted-foreground mt-2 text-sm">
            Travel checks use the saved directional route and required buffer.
            Missing travel times are treated as unsafe. Legacy schedules are not
            included here.
          </p>
          {conflicts.length === 0 ? (
            <p className="text-muted-foreground mt-3 text-sm">
              No individual visit conflicts found for this view.
            </p>
          ) : (
            <ul className="mt-4 space-y-3">
              {conflicts.map((conflict) => (
                <li
                  key={`${conflict.conflict_type}-${conflict.first_occurrence_id}-${conflict.second_occurrence_id}`}
                  className="border-border rounded-xl border p-4 text-sm"
                >
                  <p className="font-semibold">
                    {cooks.find((cook) => cook.id === conflict.cook_id)
                      ?.display_name ?? "Unknown cook"}
                    {" · "}
                    {conflict.conflict_type === "overlap"
                      ? "Time overlap"
                      : "Travel conflict"}
                  </p>
                  <p className="mt-1">{conflict.reason}.</p>
                  <p className="text-muted-foreground mt-2 break-all">
                    Visit {conflict.first_occurrence_id}:{" "}
                    {visitTime(conflict.first_start)}–
                    {visitTime(conflict.first_end)} ({conflict.first_source})
                  </p>
                  <p className="text-muted-foreground mt-1 break-all">
                    Visit {conflict.second_occurrence_id}:{" "}
                    {visitTime(conflict.second_start)}–
                    {visitTime(conflict.second_end)} ({conflict.second_source})
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>

      <details className="rg-card mt-4">
        <summary className="focus-visible:outline-primary min-h-11 cursor-pointer rounded-2xl p-5 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2">
          Locality and hours reconciliation · {localityPending.length} locality
          pending · {hoursPending.length} hours pending
        </summary>
        <div className="border-border border-t p-5">
          <h2 className="font-serif text-2xl">
            Locality and hours reconciliation
          </h2>
          <p className="text-muted-foreground mt-2 text-sm">
            {localityPending.length} cook profiles need a primary locality;{" "}
            {hoursPending.length} need split working hours. No locality is
            assigned automatically.
          </p>
          {cooks.length > 0 && (
            <ul className="mt-4 space-y-3">
              {cooks.map((cook) => (
                <li key={cook.id}>
                  <details className="border-border rounded-xl border">
                    <summary className="focus-visible:outline-primary min-h-11 cursor-pointer rounded-xl p-4 font-semibold break-words focus-visible:outline-2">
                      {cook.display_name}
                      {localityPending.some((entry) => entry.id === cook.id)
                        ? " · Locality pending"
                        : ""}
                      {hoursPending.some((entry) => entry.id === cook.id)
                        ? " · Hours pending"
                        : ""}
                    </summary>
                    <div className="p-4 pt-0">
                      <CookServiceAreaSettings
                        cookId={cook.id}
                        areas={areas}
                        selectedIds={coverageByCook.get(cook.id) ?? []}
                        primaryId={cook.primary_service_area_id}
                      />
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>

      <details className="rg-card mt-4">
        <summary className="focus-visible:outline-primary min-h-11 cursor-pointer rounded-2xl p-5 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2">
          Hiring forecast and planning settings · Not yet available
        </summary>
        <section
          className="border-border border-t p-5"
          aria-labelledby="hiring-forecast"
        >
          <h2 id="hiring-forecast" className="font-serif text-2xl">
            Hiring forecast
          </h2>
          <form method="get" className="mt-4 flex flex-wrap items-end gap-3">
            <input type="hidden" name="date" value={date} />
            <input type="hidden" name="hour" value={rawHour} />
            {areaId && <input type="hidden" name="area" value={areaId} />}
            <label className="min-w-0 text-sm font-bold">
              Meal window
              <select
                className="rg-field mt-1"
                name="meal"
                defaultValue={mealId}
              >
                {planningSettings.windows.map((window) => (
                  <option key={window.id} value={window.id}>
                    {window.label} ({window.start}–{window.end})
                  </option>
                ))}
              </select>
            </label>
            <button className="rg-action rg-action--secondary">
              Show forecast
            </button>
          </form>
          {hiring.status === "INSUFFICIENT_DATA" && (
            <>
              <p className="mt-4 font-semibold" role="status">
                Insufficient data
              </p>
              <p className="text-muted-foreground mt-1 text-sm">
                The hiring forecast is not connected to booking history yet.
                Projected demand and hiring recommendations are not available
                for {selectedMeal.label.toLowerCase()}. The configured hiring
                reserve is {planningSettings.reserve}% and does not remove cooks
                from booking availability.
              </p>
            </>
          )}
          <AdminWorkforceSettings settings={planningSettings} />
        </section>
      </details>

      <details className="bg-sun-soft mt-4 rounded-xl text-sm leading-relaxed">
        <summary className="focus-visible:outline-primary min-h-11 cursor-pointer rounded-xl p-5 font-semibold focus-visible:outline-2">
          How to read this view · Planning view, not a booking guarantee
        </summary>
        <div className="px-5 pb-5">
          <p>
            Localities are chosen by cooks. A cook is free only if their full
            hour fits the date-effective window, has no cooking, travel, buffer
            or approved leave overlap, and has sufficient remaining daily
            capacity. Eligibility includes primary locality and document
            verification. Request-specific bookability comes from the allocation
            SQL, not the free-hour count. Weekly hours are the fallback where no
            dated override exists; historical weekly-hour changes before this
            feature cannot be reconstructed. Customer bookings also require
            matching locality and PIN coverage. Legacy schedules and individual
            visits are both shown conservatively and may represent the same
            reservation. Check overlaps with support. Individual-visit demand
            uses the visit address locality; cook availability uses each
            cook&apos;s coverage. Completed visits use verified start and finish
            times where available, otherwise scheduled times. Approved leave
            also blocks any overlapping hour; pending and rejected requests do
            not.
          </p>
          <p className="mt-2">
            {unconfiguredCount} active{" "}
            {unconfiguredCount === 1 ? "cook has" : "cooks have"} not selected
            an active locality; they are included in the all-localities view but
            not in locality filters. A cook covering several localities can
            appear in each.
          </p>
        </div>
      </details>
    </PortalShell>
  );
}

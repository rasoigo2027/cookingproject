"use client";

import { useActionState, useState } from "react";
import {
  previewWorkforceAvailability,
  saveWorkforceAvailability,
  type AvailabilityChangeState,
} from "@/app/actions/workforce-availability";
import { AvailabilityConflicts } from "@/components/portals/availability-conflicts";
import { cookWeekdays } from "@/lib/validation/cook-application";
import type { Database } from "@/types/database";

type Override =
  Database["public"]["Tables"]["cook_availability_overrides"]["Row"];
type State = AvailabilityChangeState & { phase?: "preview" | "save" };

export function WorkforceAvailabilityEditor({
  cooks,
  overrides,
  today,
}: {
  cooks: readonly { id: string; display_name: string }[];
  overrides: readonly Override[];
  today: string;
}) {
  const [draft, setDraft] = useState({
    cookId: cooks[0]?.id ?? "",
    replaceId: "",
    validFrom: today,
    validUntil: today,
    weekday: String(new Date(`${today}T12:00:00Z`).getUTCDay() || 7),
    dayOff: false,
    remove: false,
    morningFrom: "08:00",
    morningTo: "12:00",
    eveningFrom: "16:00",
    eveningTo: "20:00",
  });
  const [changed, setChanged] = useState(false);
  const [state, action, pending] = useActionState<State, FormData>(
    async (_previous, formData) => {
      const phase = formData.get("intent") === "save" ? "save" : "preview";
      setChanged(false);
      if (!navigator.onLine)
        return {
          status: "error",
          phase,
          message:
            "You're offline. Your proposal is retained. Reconnect and check affected visits again.",
        };
      try {
        const result = await (
          phase === "save"
            ? saveWorkforceAvailability
            : previewWorkforceAvailability
        )({}, formData);
        if (phase === "save" && result.status === "success") {
          setDraft((current) => ({ ...current, replaceId: "", remove: false }));
        }
        return { ...result, phase };
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        console.error("workforce.availability_network_failed", error);
        return {
          status: "error",
          phase,
          message:
            "Couldn't reach the server. Your proposal is retained. Reconnect and check affected visits again before retrying.",
        };
      }
    },
    {},
  );
  const canSave =
    !changed &&
    state.phase === "preview" &&
    state.status === "success" &&
    state.checked;
  const cookOverrides = overrides.filter(
    (override) => override.cook_id === draft.cookId,
  );
  return (
    <details className="rg-card mt-6">
      <summary className="focus-visible:outline-primary min-h-11 cursor-pointer rounded-2xl p-5 font-semibold focus-visible:outline-2">
        Dated working hours and days off
      </summary>
      <div className="border-border border-t p-5">
        <p className="text-muted-foreground text-sm">
          Set a single date or date range for one weekday. Other dates keep the
          weekly schedule. Confirmed visits are protected: check conflicts
          before saving. There is no admin override.
        </p>
        {cooks.length === 0 ? (
          <p className="mt-4">
            Add a cook profile before setting dated availability.
          </p>
        ) : (
          <form
            action={action}
            aria-busy={pending}
            onReset={(event) => event.preventDefault()}
            onChange={() => setChanged(true)}
            className="mt-5 space-y-4"
          >
            <fieldset
              disabled={pending}
              className="space-y-4 disabled:opacity-70"
            >
              <legend className="sr-only">Dated availability proposal</legend>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="text-sm font-bold" htmlFor="dated-cook">
                  Cook
                  <select
                    id="dated-cook"
                    name="cookId"
                    className="rg-field mt-2"
                    value={draft.cookId}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        cookId: event.target.value,
                        replaceId: "",
                        remove: false,
                      })
                    }
                  >
                    {cooks.map((cook) => (
                      <option key={cook.id} value={cook.id}>
                        {cook.display_name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-sm font-bold" htmlFor="dated-replace">
                  Create or update
                  <select
                    id="dated-replace"
                    name="replaceId"
                    className="rg-field mt-2"
                    value={draft.replaceId}
                    onChange={(event) => {
                      const selected = cookOverrides.find(
                        ({ id }) => id === event.target.value,
                      );
                      setDraft(
                        selected
                          ? {
                              ...draft,
                              replaceId: selected.id,
                              remove: false,
                              validFrom:
                                selected.valid_from < today
                                  ? today
                                  : selected.valid_from,
                              validUntil: selected.valid_until,
                              weekday: String(selected.weekday),
                              dayOff: selected.is_day_off,
                              morningFrom:
                                selected.morning_from?.slice(0, 5) ?? "08:00",
                              morningTo:
                                selected.morning_to?.slice(0, 5) ?? "12:00",
                              eveningFrom:
                                selected.evening_from?.slice(0, 5) ?? "16:00",
                              eveningTo:
                                selected.evening_to?.slice(0, 5) ?? "20:00",
                            }
                          : { ...draft, replaceId: "", remove: false },
                      );
                    }}
                  >
                    <option value="">New dated availability</option>
                    {cookOverrides.map((override) => (
                      <option key={override.id} value={override.id}>
                        {override.valid_from} to {override.valid_until} ·{" "}
                        {
                          cookWeekdays.find(
                            ({ value }) => value === override.weekday,
                          )?.label
                        }{" "}
                        · {override.is_day_off ? "Day off" : "Working hours"}
                      </option>
                    ))}
                  </select>
                </label>
                {(["validFrom", "validUntil"] as const).map((field) => (
                  <label
                    key={field}
                    className="text-sm font-bold"
                    htmlFor={`dated-${field}`}
                  >
                    {field === "validFrom"
                      ? "From date (inclusive)"
                      : "Until date (inclusive)"}
                    <input
                      id={`dated-${field}`}
                      className="rg-field mt-2"
                      name={field}
                      type="date"
                      min={today}
                      required
                      value={draft[field]}
                      onChange={(event) =>
                        setDraft({ ...draft, [field]: event.target.value })
                      }
                    />
                  </label>
                ))}
                <label className="text-sm font-bold" htmlFor="dated-weekday">
                  Weekday within this range
                  <select
                    id="dated-weekday"
                    className="rg-field mt-2"
                    name="weekday"
                    value={draft.weekday}
                    onChange={(event) =>
                      setDraft({ ...draft, weekday: event.target.value })
                    }
                  >
                    {cookWeekdays.map(({ value, label }) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex min-h-11 items-center gap-3 text-sm font-bold">
                  <input
                    type="checkbox"
                    className="accent-primary size-5"
                    name="dayOff"
                    checked={draft.dayOff}
                    onChange={(event) =>
                      setDraft({ ...draft, dayOff: event.target.checked })
                    }
                  />
                  Day off on this weekday
                </label>
              </div>
              {!draft.dayOff && !draft.remove && (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  {(
                    [
                      ["morningFrom", "Morning from", "06:00", "16:00"],
                      ["morningTo", "Morning until", "06:00", "16:00"],
                      ["eveningFrom", "Evening from", "16:00", "21:00"],
                      ["eveningTo", "Evening until", "16:00", "21:00"],
                    ] as const
                  ).map(([field, label, min, max]) => (
                    <label
                      key={field}
                      className="text-sm font-bold"
                      htmlFor={`dated-${field}`}
                    >
                      {label}
                      <input
                        id={`dated-${field}`}
                        className="rg-field mt-2"
                        name={field}
                        type="time"
                        min={min}
                        max={max}
                        required
                        value={draft[field]}
                        onChange={(event) =>
                          setDraft({ ...draft, [field]: event.target.value })
                        }
                      />
                    </label>
                  ))}
                </div>
              )}
              {draft.replaceId && (
                <label className="flex min-h-11 items-center gap-3 text-sm font-bold">
                  <input
                    type="checkbox"
                    className="accent-primary size-5"
                    name="remove"
                    value="true"
                    checked={draft.remove}
                    onChange={(event) =>
                      setDraft({ ...draft, remove: event.target.checked })
                    }
                  />
                  Remove the future part of this override and use the weekly
                  schedule
                </label>
              )}
              <p
                id="dated-hours-help"
                className="text-muted-foreground text-sm"
              >
                Both working windows must total at most 8 hours. Times are IST.
                Existing dates are retained. Preview lists every conflicting
                visit in a finite range; an unbounded series uses representative
                affected dates.
              </p>
              <div className="flex flex-wrap gap-3">
                <button
                  className="rg-action rg-action--secondary"
                  type="submit"
                  name="intent"
                  value="preview"
                >
                  {pending ? "Checking…" : "Check affected visits"}
                </button>
                <button
                  className="rg-action rg-action--primary disabled:opacity-60"
                  type="submit"
                  name="intent"
                  value="save"
                  disabled={!canSave}
                  aria-describedby="dated-hours-help"
                >
                  Save checked availability
                </button>
              </div>
            </fieldset>
            {!changed && state.message && (
              <p
                role={state.status === "error" ? "alert" : "status"}
                className="bg-muted rounded-xl p-4 text-sm"
              >
                {state.message}
              </p>
            )}
            {!changed && (
              <AvailabilityConflicts conflicts={state.conflicts ?? []} />
            )}
          </form>
        )}
      </div>
    </details>
  );
}

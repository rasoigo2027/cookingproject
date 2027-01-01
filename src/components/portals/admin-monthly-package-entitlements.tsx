import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

export async function AdminMonthlyPackageEntitlements({
  admin,
}: {
  admin: SupabaseClient<Database>;
}) {
  const { data, error } = await admin
    .from("monthly_package_entitlements")
    .select(
      "id, customer_id, frequency, start_date, expiry_date, total_visits, used_visits, remaining_visits, status, payment_status, amount_paise",
    )
    .order("created_at", { ascending: false })
    .range(0, 99);
  return (
    <section className="rg-card mt-6 p-6" aria-labelledby="package-purchases">
      <h2 id="package-purchases" className="font-serif text-2xl">
        Monthly package purchases
      </h2>
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-800">
          Package purchase records could not be loaded.
        </p>
      )}
      {!error && (!data || data.length === 0) && (
        <p className="text-muted-foreground mt-3 text-sm">
          No package purchases have been recorded.
        </p>
      )}
      {!error && data && data.length > 0 && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-sm">
            <thead>
              <tr className="border-border border-b text-left">
                <th className="py-3 pr-3">Package</th>
                <th className="px-3 py-3">Cycle</th>
                <th className="px-3 py-3">Visits</th>
                <th className="px-3 py-3">Payment</th>
                <th className="px-3 py-3">Status</th>
                <th className="py-3 pl-3">Amount</th>
              </tr>
            </thead>
            <tbody>
              {data.map((entitlement) => (
                <tr
                  key={entitlement.id}
                  className="border-border border-b align-top"
                >
                  <td className="py-3 pr-3">
                    {entitlement.frequency === "monthly_once"
                      ? "Once daily"
                      : "Twice daily"}
                  </td>
                  <td className="px-3 py-3">
                    {entitlement.start_date} to {entitlement.expiry_date}
                  </td>
                  <td className="px-3 py-3">
                    {entitlement.remaining_visits} / {entitlement.total_visits}
                    <span className="text-muted-foreground block text-xs">
                      {entitlement.used_visits} used
                    </span>
                  </td>
                  <td className="px-3 py-3">{entitlement.payment_status}</td>
                  <td className="px-3 py-3">{entitlement.status}</td>
                  <td className="py-3 pl-3 tabular-nums">
                    ₹{(entitlement.amount_paise / 100).toLocaleString("en-IN")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

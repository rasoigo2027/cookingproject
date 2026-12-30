import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import { BookingPaymentRemark } from "@/components/portals/booking-payment-remark";
import { listBookingPaymentSummaries } from "@/lib/database/booking-payments";
import { formatIndianRupees } from "@/lib/pricing";
import type { Database } from "@/types/database";

const PAGE_SIZE = 20;

export async function AdminCustomerPayments({
  admin,
  page: requestedPage,
}: {
  admin: SupabaseClient<Database>;
  page: number;
}) {
  let page = requestedPage;
  const load = (number: number) =>
    admin
      .from("razorpay_test_orders")
      .select(
        "booking_id, customer_id, provider_order_id, amount_paise, currency, created_at",
        { count: "exact" },
      )
      .order("created_at", { ascending: false })
      .order("booking_id")
      .range((number - 1) * PAGE_SIZE, number * PAGE_SIZE - 1);
  let result = await load(page);
  if (result.error || !result.data || result.count === null)
    throw new Error("Unable to load customer payments.", {
      cause: result.error,
    });
  const totalPages = Math.max(1, Math.ceil(result.count / PAGE_SIZE));
  if (page > totalPages) {
    page = totalPages;
    result = await load(page);
  }
  if (result.error || !result.data)
    throw new Error("Unable to load customer payments.", {
      cause: result.error,
    });
  const orders = result.data;
  const ids = [...new Set(orders.map((order) => order.customer_id))];
  const [customers, payments] = await Promise.all([
    ids.length
      ? admin
          .from("customer_profiles")
          .select("user_id, full_name")
          .in("user_id", ids)
      : Promise.resolve({ data: [], error: null }),
    listBookingPaymentSummaries(
      orders.map((order) => order.booking_id),
      admin,
    ),
  ]);
  if (customers.error || !customers.data)
    throw new Error("Unable to load payment customer names.", {
      cause: customers.error,
    });
  const names = new Map(
    customers.data.map((customer) => [customer.user_id, customer.full_name]),
  );
  const href = (number: number) =>
    `/admin/payments?view=customer&paymentPage=${number}`;

  return (
    <section className="mt-8" aria-labelledby="customer-payments-title">
      <h2 id="customer-payments-title" className="font-serif text-2xl">
        Customer payments
      </h2>
      <p className="text-muted-foreground mt-2 max-w-2xl text-sm leading-relaxed">
        Razorpay Test Mode orders only. Paid means the server verified a test
        payment; no real money was transferred. Offline collections and cook
        payouts remain in Payouts &amp; collections.
      </p>
      <form action="/admin/payments" method="get" className="mt-4">
        <input type="hidden" name="view" value="customer" />
        <input type="hidden" name="paymentPage" value={page} />
        <button type="submit" className="rg-action rg-action--secondary">
          Refresh payments
        </button>
      </form>
      {orders.length === 0 ? (
        <p className="border-border text-muted-foreground mt-5 rounded-2xl border border-dashed p-5">
          No online payment orders yet. Orders will appear here when a customer
          opens Razorpay checkout for a booking.
        </p>
      ) : (
        <ol className="mt-5 grid gap-4 xl:grid-cols-2">
          {orders.map((order) => (
            <li
              key={order.booking_id}
              className="border-border bg-background min-w-0 rounded-2xl border p-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <h3 className="min-w-0 font-semibold break-words">
                  {names.get(order.customer_id) ??
                    "Customer profile unavailable"}
                </h3>
                <p className="text-lg font-bold">
                  {formatIndianRupees(order.amount_paise / 100)}
                </p>
              </div>
              <p className="text-muted-foreground mt-2 text-sm">
                Order created{" "}
                {new Intl.DateTimeFormat("en-IN", {
                  dateStyle: "medium",
                  timeStyle: "short",
                  timeZone: "Asia/Kolkata",
                }).format(new Date(order.created_at))}
              </p>
              <BookingPaymentRemark payment={payments[order.booking_id]} />
              <dl className="text-muted-foreground mt-4 space-y-3 text-sm">
                <div>
                  <dt className="font-semibold">Booking reference</dt>
                  <dd className="mt-1 font-mono break-all">
                    {order.booking_id}
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold">Razorpay order reference</dt>
                  <dd className="mt-1 font-mono break-all">
                    {order.provider_order_id ?? "Order not created yet"}
                  </dd>
                </div>
              </dl>
            </li>
          ))}
        </ol>
      )}
      {totalPages > 1 && (
        <nav
          aria-label="Customer payment pages"
          className="mt-6 flex flex-wrap items-center gap-4 text-sm"
        >
          {page > 1 && (
            <Link
              href={href(page - 1)}
              className="rg-action rg-action--secondary"
            >
              Previous payments
            </Link>
          )}
          <span>
            Page {page} of {totalPages}
          </span>
          {page < totalPages && (
            <Link
              href={href(page + 1)}
              className="rg-action rg-action--secondary"
            >
              Next payments
            </Link>
          )}
        </nav>
      )}
    </section>
  );
}

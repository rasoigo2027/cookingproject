import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarDays, ChefHat, ShoppingBasket } from "lucide-react";
import { z } from "zod";
import { PortalShell } from "@/components/portals/portal-shell";
import { CustomerPaymentCheckout } from "@/components/portals/customer-payment-checkout";
import { formatTimeInIndia } from "@/lib/format-time";
import { createRazorpayTestClient } from "@/lib/payments/razorpay-test";
import {
  getRazorpayTestPaymentState,
  type RazorpayTestPaymentState,
} from "@/lib/payments/razorpay-test-status";
import { formatIndianRupees } from "@/lib/pricing";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireCustomerSession } from "@/lib/supabase/customer-session";
import { bookingMenuItemsSnapshotSchema } from "@/lib/validation/customer-booking";

export const metadata: Metadata = {
  title: "Test payment",
  robots: { index: false, follow: false },
};

export default async function CustomerPaymentPage({
  params,
}: {
  params: Promise<{ bookingId: string }>;
}) {
  const { supabase, userId } = await requireCustomerSession();
  const parsed = z.uuid().safeParse((await params).bookingId);
  if (!parsed.success) notFound();
  const bookingId = parsed.data;
  const bookingResult = await supabase
    .from("customer_bookings")
    .select(
      "id, cook_name, schedule_type, service_date, start_time, end_time, service_duration_minutes, selected_items, status",
    )
    .eq("id", bookingId)
    .eq("customer_id", userId)
    .maybeSingle();
  if (bookingResult.error) {
    throw new Error("Unable to load your booking for payment.", {
      cause: bookingResult.error,
    });
  }
  const booking = bookingResult.data;
  if (!booking) notFound();

  const quoteResult = await supabase
    .from("booking_quotes")
    .select(
      "base_price, per_visit_price, total, currency, frequency, visit_count, service_duration_minutes, confirmed_at",
    )
    .eq("booking_id", bookingId)
    .eq("customer_id", userId)
    .maybeSingle();
  if (quoteResult.error) {
    throw new Error("Unable to load your saved service price.", {
      cause: quoteResult.error,
    });
  }
  const quote = quoteResult.data;
  const validQuote =
    quote !== null &&
    quote.frequency === "one_time" &&
    quote.visit_count === 1 &&
    quote.currency === "INR" &&
    Boolean(quote.confirmed_at) &&
    Number.isSafeInteger(quote.total * 100) &&
    quote.total >= 1 &&
    quote.service_duration_minutes === booking.service_duration_minutes;
  const paymentState: RazorpayTestPaymentState = validQuote
    ? await getRazorpayTestPaymentState(createAdminClient(), bookingId, userId)
    : {
        status: "unpaid",
        expiresAt: null,
        serverNow: new Date().toISOString(),
        holdStatus: null,
      };
  const unavailableReason =
    booking.schedule_type !== "one_time"
      ? "Test checkout is available for one-time visits only. Recurring visits and monthly packages are not enabled for payment."
      : !validQuote
        ? "This booking does not have an eligible saved price. Contact support before making a payment."
        : booking.status !== "confirmed" &&
            paymentState.holdStatus !== "expired"
          ? "This booking is no longer available for payment."
          : !createRazorpayTestClient()
            ? "Test payments are not configured in this environment yet. You can review your booking here and return when checkout is ready."
            : null;
  const menu = bookingMenuItemsSnapshotSchema.parse(booking.selected_items);

  return (
    <PortalShell kind="customer" section="payment">
      <Link
        href="/customer/bookings"
        className="text-primary inline-flex min-h-11 items-center font-bold underline underline-offset-4"
      >
        Back to bookings
      </Link>
      <div className="bg-sun-soft text-warning-foreground mt-5 rounded-2xl p-4 text-sm leading-relaxed">
        <strong>Test Mode only.</strong> Use Razorpay test payment details, not
        real card or bank details. This flow does not transfer real money or
        activate packages.
      </div>
      <div className="mt-6 grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]">
        <section
          aria-labelledby="payment-booking-heading"
          className="min-w-0 space-y-5"
        >
          <div className="rg-card p-5 sm:p-6">
            <h2 id="payment-booking-heading" className="font-serif text-2xl">
              Your cooking visit
            </h2>
            <dl className="mt-5 space-y-4 text-sm">
              <div>
                <dt className="text-muted-foreground flex items-center gap-2">
                  <CalendarDays size={17} aria-hidden="true" /> Schedule
                </dt>
                <dd className="mt-2 font-semibold">
                  {booking.service_date
                    ? new Intl.DateTimeFormat("en-IN", {
                        dateStyle: "long",
                        timeZone: "Asia/Kolkata",
                      }).format(
                        new Date(`${booking.service_date}T00:00:00+05:30`),
                      )
                    : "Recurring visit"}
                </dd>
                <dd className="text-muted-foreground mt-1">
                  {formatTimeInIndia(booking.start_time)} to{" "}
                  {formatTimeInIndia(booking.end_time)} ·{" "}
                  {booking.service_duration_minutes} minutes
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground flex items-center gap-2">
                  <ChefHat size={17} aria-hidden="true" /> Cook
                </dt>
                <dd className="mt-2 font-semibold break-words">
                  {booking.cook_name}
                </dd>
              </div>
            </dl>
          </div>
          <div className="rg-card p-5 sm:p-6">
            <h2 className="flex items-center gap-2 font-serif text-2xl">
              <ShoppingBasket size={20} aria-hidden="true" /> Your menu
            </h2>
            {menu.length ? (
              <ul className="mt-4 space-y-3">
                {menu.map((item) => (
                  <li
                    key={`${item.kind}-${item.id}`}
                    className="flex items-start gap-2 text-sm"
                  >
                    {item.kind === "dish" && (
                      <span
                        role="img"
                        aria-label={
                          item.dietaryType === "vegetarian"
                            ? "Vegetarian"
                            : item.dietaryType === "egg"
                              ? "Contains egg"
                              : "Non-vegetarian"
                        }
                        className={`mt-0.5 inline-flex size-4 shrink-0 items-center justify-center border ${item.dietaryType === "vegetarian" ? "text-primary" : "text-accent"}`}
                      >
                        <span className="size-2 rounded-full bg-current" />
                      </span>
                    )}
                    <span className="min-w-0 break-words">
                      {item.name}
                      {item.kind === "extra" ? " (extra)" : ""}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground mt-3 text-sm">
                No menu items were saved for this booking.
              </p>
            )}
            <p className="text-muted-foreground mt-4 text-sm">
              Please keep the groceries ready. Groceries are not included in the
              service price.
            </p>
          </div>
        </section>
        <section
          aria-labelledby="payment-total-heading"
          className="rg-card min-w-0 p-5 sm:p-6"
        >
          <h2 id="payment-total-heading" className="font-serif text-2xl">
            Payment summary
          </h2>
          {validQuote && quote ? (
            <dl className="mt-5 space-y-3 text-sm">
              <div className="flex justify-between gap-4">
                <dt>Base service price (60 minutes)</dt>
                <dd className="shrink-0">
                  {formatIndianRupees(quote.base_price)}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt>Duration adjustment</dt>
                <dd className="shrink-0">
                  {formatIndianRupees(quote.per_visit_price - quote.base_price)}
                </dd>
              </div>
              <div className="border-border flex justify-between gap-4 border-t pt-4 text-lg font-bold">
                <dt>Test payment total</dt>
                <dd className="shrink-0">{formatIndianRupees(quote.total)}</dd>
              </div>
            </dl>
          ) : (
            <p className="text-muted-foreground mt-4 text-sm">
              An eligible saved service price is not available.
            </p>
          )}
          <p className="text-muted-foreground mt-4 text-sm leading-relaxed">
            The test amount comes from your saved booking price. Taxes and fees
            are not finalized or included here. This is not a tax invoice or a
            live payment checkout.
          </p>
          <CustomerPaymentCheckout
            key={bookingId}
            bookingId={bookingId}
            initialPayment={paymentState}
            unavailableReason={unavailableReason}
          />
        </section>
      </div>
    </PortalShell>
  );
}

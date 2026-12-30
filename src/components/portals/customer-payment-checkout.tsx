"use client";

import Link from "next/link";
import Script from "next/script";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  CircleCheck,
  CreditCard,
  LoaderCircle,
  LockKeyhole,
} from "lucide-react";
import { z } from "zod";
import { createRazorpayTestOrder } from "@/app/actions/razorpay-test-orders";
import { verifyRazorpayTestPayment } from "@/app/actions/razorpay-test-payments";
import { checkRazorpayTestPayment } from "@/app/actions/razorpay-test-recovery";
import type { RazorpayTestPaymentState } from "@/lib/payments/razorpay-test-status";

const checkoutResponse = z.object({
  razorpay_order_id: z
    .string()
    .regex(/^order_[A-Za-z0-9]+$/)
    .max(128),
  razorpay_payment_id: z
    .string()
    .regex(/^pay_[A-Za-z0-9]+$/)
    .max(128),
  razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/),
});
type PaymentResponse = z.infer<typeof checkoutResponse>;
type CheckoutOptions = {
  key: string;
  amount: number;
  currency: "INR";
  name: string;
  description: string;
  order_id: string;
  handler: (response: unknown) => void;
  modal: { ondismiss: () => void };
  retry: { enabled: boolean };
};
type CheckoutInstance = {
  open: () => void;
  close: () => void;
  on: (event: "payment.failed", handler: () => void) => void;
};
declare global {
  interface Window {
    Razorpay?: new (options: CheckoutOptions) => CheckoutInstance;
  }
}

type Status =
  | "idle"
  | "creating"
  | "checkout"
  | "verifying"
  | "verified"
  | "review_required"
  | "checking"
  | "pending"
  | "expired"
  | "unconfirmed";

function secondsRemaining(payment: RazorpayTestPaymentState) {
  return payment.expiresAt === null
    ? null
    : Math.max(
        0,
        Math.ceil(
          (Date.parse(payment.expiresAt) - Date.parse(payment.serverNow)) /
            1000,
        ),
      );
}

export function CustomerPaymentCheckout({
  bookingId,
  initialPayment,
  unavailableReason,
}: {
  bookingId: string;
  initialPayment: RazorpayTestPaymentState;
  unavailableReason: string | null;
}) {
  const [status, setStatus] = useState<Status>(
    initialPayment.status === "unpaid"
      ? unavailableReason
        ? "idle"
        : "checking"
      : initialPayment.status,
  );
  const [payment, setPayment] = useState(initialPayment);
  const [remaining, setRemaining] = useState(() =>
    secondsRemaining(initialPayment),
  );
  const [scriptStatus, setScriptStatus] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [online, setOnline] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const inFlight = useRef(false);
  const checkoutInstance = useRef<CheckoutInstance | null>(null);
  const lastCheck = useRef(0);
  const expiryChecked = useRef(false);
  const [response, setResponse] = useState<PaymentResponse | null>(null);
  const settled = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const terminal =
    status === "verified" ||
    status === "review_required" ||
    status === "expired";
  const busy = ["creating", "checkout", "verifying", "checking"].includes(
    status,
  );
  const canLoad = !unavailableReason && !terminal;

  const checkPayment = useCallback(
    (force = false) => {
      if (
        inFlight.current ||
        !navigator.onLine ||
        unavailableReason ||
        (!force && Date.now() - lastCheck.current < 5_000)
      )
        return;
      inFlight.current = true;
      lastCheck.current = Date.now();
      void checkRazorpayTestPayment({ bookingId })
        .then((result) => {
          if ("error" in result) {
            setStatus("unconfirmed");
            setNotice(result.error);
            return;
          }
          setPayment(result.payment);
          setRemaining(secondsRemaining(result.payment));
          setStatus(
            result.payment.status === "unpaid" ? "idle" : result.payment.status,
          );
          setNotice(result.payment.message ?? null);
        })
        .catch(() => {
          console.error("Unable to check the saved test payment.");
          setStatus("unconfirmed");
          setNotice(
            "We could not check this payment. Try checking again; do not pay again.",
          );
        })
        .finally(() => {
          inFlight.current = false;
        });
    },
    [bookingId, unavailableReason],
  );

  useEffect(() => {
    if (
      unavailableReason ||
      status === "verified" ||
      (terminal && payment.holdStatus !== "pending")
    )
      return;
    const resume = () => {
      if (document.visibilityState === "visible") void checkPayment();
    };
    void checkPayment();
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    const poll = window.setInterval(resume, 15_000);
    return () => {
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
      window.clearInterval(poll);
    };
  }, [checkPayment, unavailableReason, status, terminal, payment.holdStatus]);

  useEffect(() => {
    if (payment.holdStatus !== "pending" || !payment.expiresAt) return;
    const initialMs =
      Date.parse(payment.expiresAt) - Date.parse(payment.serverNow);
    const started = performance.now();
    const timer = window.setInterval(() => {
      setRemaining(
        Math.max(
          0,
          Math.ceil((initialMs - (performance.now() - started)) / 1000),
        ),
      );
    }, 250);
    return () => window.clearInterval(timer);
  }, [payment]);

  useEffect(() => {
    if (
      remaining !== 0 ||
      payment.holdStatus !== "pending" ||
      status === "verified" ||
      expiryChecked.current
    )
      return;
    expiryChecked.current = true;
    if (checkoutInstance.current && !settled.current) {
      settled.current = true;
      checkoutInstance.current.close();
      inFlight.current = false;
    }
    void checkPayment(true);
  }, [remaining, payment.holdStatus, status, checkPayment]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    if (!canLoad || scriptStatus !== "loading") return;
    const timeout = window.setTimeout(() => setScriptStatus("error"), 20_000);
    return () => window.clearTimeout(timeout);
  }, [canLoad, scriptStatus]);

  async function verifyPayment(payment: PaymentResponse) {
    inFlight.current = true;
    setStatus("verifying");
    setNotice(null);
    try {
      const result = await verifyRazorpayTestPayment({
        bookingId,
        orderId: payment.razorpay_order_id,
        paymentId: payment.razorpay_payment_id,
        signature: payment.razorpay_signature,
      });
      if (result.status === "verified") {
        setStatus("verified");
      } else {
        setStatus(
          result.status === "review_required"
            ? "review_required"
            : "unconfirmed",
        );
        setNotice(result.message);
      }
    } catch {
      console.error("Unable to confirm the test payment.");
      setStatus("unconfirmed");
      setNotice(
        "We could not confirm the payment. Retry verification, not payment. If this continues, contact support.",
      );
    } finally {
      inFlight.current = false;
    }
  }

  async function pay() {
    if (
      inFlight.current ||
      terminal ||
      status === "checking" ||
      status === "pending" ||
      status === "unconfirmed" ||
      remaining === 0 ||
      unavailableReason
    )
      return;
    if (!navigator.onLine || !window.Razorpay) {
      setNotice(
        "Checkout is not ready. Check your connection and reload this page.",
      );
      return;
    }
    inFlight.current = true;
    settled.current = false;
    setStatus("creating");
    setNotice(null);
    try {
      const order = await createRazorpayTestOrder({ bookingId });
      if ("error" in order) {
        setStatus("checking");
        setNotice(order.error);
        inFlight.current = false;
        void checkPayment(true);
        return;
      }
      if (
        !/^rzp_test_[A-Za-z0-9]+$/.test(order.keyId) ||
        !/^order_[A-Za-z0-9]+$/.test(order.orderId) ||
        !Number.isSafeInteger(order.amount) ||
        order.amount < 100 ||
        order.currency !== "INR"
      ) {
        console.error("Invalid test checkout order.");
        setStatus("unconfirmed");
        setNotice(
          "The test order could not be confirmed. Contact support before trying again.",
        );
        inFlight.current = false;
        return;
      }
      const checkout = new window.Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: "RasoiGo",
        description: "One-time cooking visit · Test Mode",
        order_id: order.orderId,
        retry: { enabled: false },
        handler: (value) => {
          if (settled.current) return;
          settled.current = true;
          const parsed = checkoutResponse.safeParse(value);
          if (
            !parsed.success ||
            parsed.data.razorpay_order_id !== order.orderId
          ) {
            console.error("Invalid test checkout response.");
            setStatus("unconfirmed");
            setNotice(
              "Payment confirmation needs review. Do not pay again; contact support.",
            );
            inFlight.current = false;
            return;
          }
          setResponse(parsed.data);
          void verifyPayment(parsed.data);
        },
        modal: {
          ondismiss: () => {
            if (settled.current) return;
            settled.current = true;
            inFlight.current = false;
            setStatus("checking");
            setNotice(
              "Checkout closed. Checking your saved payment before allowing another attempt.",
            );
            void checkPayment(true);
            button.current?.focus();
          },
        },
      });
      checkout.on("payment.failed", () => {
        if (settled.current) return;
        settled.current = true;
        inFlight.current = false;
        setStatus("unconfirmed");
        setNotice(
          "The test payment was not confirmed. Check payment status before trying again.",
        );
        void checkPayment(true);
      });
      checkoutInstance.current = checkout;
      setStatus("checkout");
      checkout.open();
    } catch {
      console.error("Unable to open the test checkout.");
      inFlight.current = false;
      setStatus("unconfirmed");
      setNotice(
        "Checkout could not be opened or its status is uncertain. Check your bookings before another payment attempt.",
      );
    }
  }

  return (
    <div className="mt-6">
      {payment.holdStatus === "pending" &&
        status !== "verified" &&
        remaining !== null && (
          <div className="bg-sun-soft text-warning-foreground mb-4 rounded-xl p-4 text-sm">
            <p className="font-bold">
              {remaining > 0 ? (
                <>
                  Complete payment in{" "}
                  <span role="timer" aria-live="off">
                    {Math.floor(remaining / 60)}:
                    {String(remaining % 60).padStart(2, "0")}
                  </span>
                </>
              ) : (
                "Payment window ended. Checking your booking…"
              )}
            </p>
            <p className="mt-2">
              Your cook is held for two minutes from booking. Closing this page
              does not pause the timer.
            </p>
          </div>
        )}
      {payment.holdStatus === "expired" && status === "review_required" && (
        <p className="bg-muted mb-4 rounded-xl p-4 text-sm">
          Your payment window expired and the cook reservation was released. A
          payment received later needs support review.
        </p>
      )}
      {canLoad && (
        <Script
          src="https://checkout.razorpay.com/v1/checkout.js"
          strategy="afterInteractive"
          onReady={() => setScriptStatus(window.Razorpay ? "ready" : "error")}
          onError={() => setScriptStatus("error")}
        />
      )}
      {!online && (
        <p
          role="status"
          className="bg-sun-soft text-warning-foreground mb-4 rounded-xl p-3 text-sm"
        >
          You&apos;re offline. Reconnect before opening checkout or verifying a
          payment.
        </p>
      )}
      {status === "verified" ? (
        <div role="status" className="bg-sage-soft text-primary rounded-xl p-4">
          <p className="flex items-center gap-2 font-bold">
            <CircleCheck size={20} aria-hidden="true" /> Test payment verified
          </p>
          <p className="mt-2 text-sm">
            Your test payment has been verified by the server. No real money was
            transferred.
          </p>
        </div>
      ) : status === "expired" ? (
        <div role="status" className="bg-muted rounded-xl p-4">
          <p className="font-bold">Payment window expired</p>
          <p className="mt-2 text-sm">
            This booking was cancelled and the cook reservation released. If you
            attempted payment, check its status below. Do not pay for this
            expired booking.
          </p>
          <Link
            href="/customer/bookings/new"
            className="text-primary mt-3 inline-flex min-h-11 items-center text-sm font-bold underline underline-offset-4"
          >
            Book another visit
          </Link>
        </div>
      ) : status === "review_required" ? (
        <div
          role="status"
          className="bg-sun-soft text-warning-foreground rounded-xl p-4"
        >
          <p className="font-bold">Payment needs review</p>
          <p className="mt-2 text-sm">
            Do not pay again. Contact support with your booking reference:{" "}
            <span className="font-mono break-all">{bookingId}</span>.
          </p>
        </div>
      ) : unavailableReason ? (
        <p
          role="status"
          className="bg-muted rounded-xl p-4 text-sm leading-relaxed"
        >
          {unavailableReason}
        </p>
      ) : (
        <>
          {scriptStatus === "error" && (
            <div
              role="alert"
              className="bg-sun-soft text-warning-foreground mb-4 rounded-xl p-4 text-sm"
            >
              <p>
                Razorpay could not load. Check your connection or browser
                settings.
              </p>
              <button
                type="button"
                className="mt-2 min-h-11 font-bold underline underline-offset-4"
                onClick={() => window.location.reload()}
              >
                Reload checkout
              </button>
            </div>
          )}
          {status === "pending" ? (
            <p role="status" className="bg-muted rounded-xl p-4 text-sm">
              A payment may still be processing. We will check its saved status
              when you return. Do not start another payment while confirmation
              is pending.
            </p>
          ) : status === "unconfirmed" ? (
            response ? (
              <button
                type="button"
                disabled={!online}
                className="rg-action rg-action--primary w-full"
                onClick={() => {
                  if (!inFlight.current && response)
                    void verifyPayment(response);
                }}
              >
                Retry verification
              </button>
            ) : (
              <p role="status" className="bg-muted rounded-xl p-4 text-sm">
                Payment is not confirmed. Check the saved status below before
                another attempt.
              </p>
            )
          ) : (
            <button
              type="button"
              ref={button}
              onClick={() => void pay()}
              disabled={
                !online || scriptStatus !== "ready" || busy || remaining === 0
              }
              aria-describedby="test-payment-note"
              className="rg-action rg-action--primary w-full"
            >
              {busy || scriptStatus === "loading" ? (
                <LoaderCircle
                  size={18}
                  className="motion-safe:animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <CreditCard size={18} aria-hidden="true" />
              )}
              {status === "checking"
                ? "Checking saved payment…"
                : status === "creating"
                  ? "Preparing test payment…"
                  : status === "checkout"
                    ? "Checkout is open…"
                    : status === "verifying"
                      ? "Verifying test payment…"
                      : scriptStatus === "loading"
                        ? "Loading checkout…"
                        : "Pay with Razorpay · Test Mode"}
            </button>
          )}
          <p
            id="test-payment-note"
            className="text-muted-foreground mt-3 flex items-start gap-2 text-xs leading-relaxed"
          >
            <LockKeyhole
              size={15}
              className="mt-0.5 shrink-0"
              aria-hidden="true"
            />{" "}
            Payment details are entered in Razorpay checkout, not on RasoiGo.
          </p>
        </>
      )}
      {!unavailableReason && status !== "verified" && (
        <button
          type="button"
          disabled={!online || busy}
          className="text-primary mt-3 inline-flex min-h-11 w-full items-center justify-center text-sm font-bold underline underline-offset-4"
          onClick={() => {
            if (!inFlight.current) {
              setStatus("checking");
              void checkPayment(true);
            }
          }}
        >
          {status === "checking"
            ? "Checking payment status…"
            : "Check payment status"}
        </button>
      )}
      {notice && (
        <p
          role="alert"
          className="border-border mt-4 rounded-xl border p-3 text-sm leading-relaxed"
        >
          {notice}
        </p>
      )}
      <Link
        href="/customer/bookings"
        className="text-primary mt-4 inline-flex min-h-11 items-center text-sm font-bold underline underline-offset-4"
      >
        Return to bookings
      </Link>
    </div>
  );
}

"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  createMonthlyPackagePurchase,
  verifyMonthlyPackagePayment,
} from "@/app/actions/monthly-package-purchase";

export function MonthlyPackagePurchase({
  entitlementInput,
  amountPaise,
  visitCount,
  startDate,
  expiryDate,
}: {
  entitlementInput: unknown;
  amountPaise: number;
  visitCount: number;
  startDate: string;
  expiryDate: string;
}) {
  const [status, setStatus] = useState<"idle" | "creating" | "checkout" | "verified" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [scriptReady, setScriptReady] = useState(false);
  const inFlight = useRef(false);

  const openCheckout = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setStatus("creating");
    setMessage(null);
    const result = await createMonthlyPackagePurchase(entitlementInput);
    if ("error" in result) {
      setStatus("error");
      setMessage(result.error ?? "Package purchase could not be prepared.");
      inFlight.current = false;
      return;
    }
    if (!window.Razorpay) {
      setStatus("error");
      setMessage("Razorpay Checkout is unavailable. Refresh and try again.");
      inFlight.current = false;
      return;
    }
    setStatus("checkout");
    const checkout = new window.Razorpay({
      key: result.keyId,
      amount: result.amount,
      currency: "INR",
      name: "RasoiGo",
      description: "Monthly package — Test Mode",
      order_id: result.orderId,
      handler: (response) => {
        void (async () => {
          const parsed = response as {
            razorpay_order_id?: string;
            razorpay_payment_id?: string;
            razorpay_signature?: string;
          };
          if (!parsed.razorpay_order_id || !parsed.razorpay_payment_id || !parsed.razorpay_signature) {
            setStatus("error");
            setMessage("Payment response is incomplete.");
            inFlight.current = false;
            return;
          }
          const verification = await verifyMonthlyPackagePayment({
            entitlementId: result.entitlementId,
            orderId: parsed.razorpay_order_id,
            paymentId: parsed.razorpay_payment_id,
            signature: parsed.razorpay_signature,
          });
          if (verification.status === "verified") {
            setStatus("verified");
            setMessage("Package payment verified and entitlement activated.");
          } else {
            setStatus("error");
            setMessage(verification.message ?? "Payment needs review.");
          }
          inFlight.current = false;
        })();
      },
      modal: {
        ondismiss: () => {
          setStatus("idle");
          setMessage("Checkout closed. No package entitlement is active.");
          inFlight.current = false;
        },
      },
      retry: { enabled: true },
    });
    checkout.open();
  }, [entitlementInput]);

  useEffect(() => {
    if (scriptReady) return;
  }, [scriptReady]);

  return (
    <div className="mt-4">
      <Script
        src="https://checkout.razorpay.com/v1/checkout.js"
        onLoad={() => setScriptReady(true)}
        onError={() => setMessage("Razorpay Checkout could not load.")}
      />
      {status === "verified" ? (
        <p role="status" className="rounded-xl bg-sage-soft p-4 text-sm font-semibold">
          {message}
        </p>
      ) : (
        <>
          {message && (
            <p role={status === "error" ? "alert" : "status"} className="mb-3 text-sm">
              {message}
            </p>
          )}
          <button
            type="button"
            onClick={openCheckout}
            disabled={!scriptReady || status === "creating" || status === "checkout"}
            className="rg-action rg-action--primary"
          >
            {status === "creating" ? "Preparing test payment…" : "Buy Test Mode package"}
          </button>
          <p className="text-muted-foreground mt-2 text-xs">
            ₹{(amountPaise / 100).toLocaleString("en-IN")} · {visitCount} visits · {startDate} to {expiryDate}
          </p>
        </>
      )}
    </div>
  );
}

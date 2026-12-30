import type { BookingPaymentSummary } from "@/lib/database/booking-payments";

const labels: Record<BookingPaymentSummary["status"], string> = {
  paid: "Paid",
  unpaid: "No verified online payment",
  pending: "Awaiting payment",
  expired: "Payment window expired",
  review_required: "Payment needs review",
};

export function BookingPaymentRemark({
  payment,
}: {
  payment: BookingPaymentSummary;
}) {
  const references = [
    ...new Set([
      ...payment.payments.map((item) => item.provider_payment_id),
      ...payment.reviewReferences,
    ]),
  ];
  return (
    <div
      className={`mt-4 min-w-0 rounded-xl p-3 text-sm ${
        payment.status === "paid"
          ? "bg-sage-soft text-primary"
          : payment.status === "review_required"
            ? "bg-sun-soft text-warning-foreground"
            : "bg-muted text-muted-foreground"
      }`}
    >
      <p className="font-semibold">
        {labels[payment.status]}
        {payment.status !== "unpaid" && " · Test Mode"}
      </p>
      {references.map((reference) => (
        <p key={reference} className="mt-1 break-all">
          Payment reference: <span className="font-mono">{reference}</span>
        </p>
      ))}
    </div>
  );
}

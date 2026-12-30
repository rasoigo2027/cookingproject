import Link from "next/link";

export function AdminPaymentTabs({
  current,
}: {
  current: "customer" | "settlements";
}) {
  return (
    <nav aria-label="Payment views" className="mt-6 flex flex-wrap gap-3">
      {[
        {
          key: "customer",
          label: "Customer payments",
          href: "/admin/payments?view=customer",
        },
        {
          key: "settlements",
          label: "Payouts & collections",
          href: "/admin/payments",
        },
      ].map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          aria-current={current === tab.key ? "page" : undefined}
          className={`rg-action ${
            current === tab.key ? "rg-action--primary" : "rg-action--secondary"
          }`}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}

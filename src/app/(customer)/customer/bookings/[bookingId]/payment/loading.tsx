import { PortalShell } from "@/components/portals/portal-shell";

export default function CustomerPaymentLoading() {
  return (
    <PortalShell kind="customer" section="payment">
      <div
        aria-busy="true"
        aria-label="Loading payment summary"
        className="mt-6"
      >
        <div className="bg-muted h-16 rounded-2xl motion-safe:animate-pulse" />
        <div className="mt-6 grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]">
          <div className="space-y-5">
            <div className="bg-muted h-52 rounded-2xl motion-safe:animate-pulse" />
            <div className="bg-muted h-44 rounded-2xl motion-safe:animate-pulse" />
          </div>
          <div className="bg-muted h-96 rounded-2xl motion-safe:animate-pulse" />
        </div>
      </div>
    </PortalShell>
  );
}

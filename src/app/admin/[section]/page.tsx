import { notFound, redirect } from "next/navigation";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { AdminCustomers } from "@/components/portals/admin-customers";
import { AdminBookings } from "@/components/portals/admin-bookings";
import { AdminPayoutSettings } from "@/components/portals/admin-payout-settings";
import { AdminServicePricing } from "@/components/portals/admin-service-pricing";
import { AdminMonthlyPackagePricing } from "@/components/portals/admin-monthly-package-pricing";
import { AdminServiceDurations } from "@/components/portals/admin-service-durations";
import { getServiceDurationOptions } from "@/lib/service-durations";
import { AdminRisePricing } from "@/components/portals/admin-rise-pricing";
import { AdminRecordPayout } from "@/components/portals/admin-record-payout";
import { AdminHistoricalReconciliation } from "@/components/portals/admin-historical-reconciliation";
import { AdminOccurrencePayoutReview } from "@/components/portals/admin-occurrence-payout-review";
import { AdminCustomerCollections } from "@/components/portals/admin-customer-collections";
import { AdminCustomerPayments } from "@/components/portals/admin-customer-payments";
import { AdminPaymentTabs } from "@/components/portals/admin-payment-tabs";
import { AdminFinancialApproval } from "@/components/portals/admin-financial-approval";
import { AdminServiceAreas } from "@/components/portals/admin-service-areas";
import { AdminSupportRequests } from "@/components/portals/admin-support-requests";
import { AdminCompletedVisits } from "@/components/portals/admin-completed-visits";
import { AdminCookDirectory } from "@/components/portals/admin-cook-directory";
import { AdminCookReview } from "@/components/portals/admin-cook-review";
import { AdminWorkforce } from "@/components/portals/admin-workforce";
import { AdminLeave } from "@/components/portals/admin-leave";
import { AdminAnalytics } from "@/components/portals/admin-analytics";
import { loadAdminAnalytics } from "@/lib/database/admin-analytics";
import { getIndiaDateKey } from "@/lib/cook-schedule";
import { PortalShell } from "@/components/portals/portal-shell";
import { isFinancialApproverEmail, requireAdminSession } from "@/lib/supabase/admin-session";
import { getServiceBasePrices } from "@/lib/service-pricing-settings";
import { getRiseHourlyRates } from "@/lib/rise-pricing-settings";
import { AdminMonthlyPackageEntitlements } from "@/components/portals/admin-monthly-package-entitlements";

const adminSections = new Set([
  "overview",
  "analytics",
  "customers",
  "cooks",
  "workforce",
  "leave",
  "cook-verification",
  "bookings",
  "subscriptions",
  "payments",
  "pricing",
  "service-areas",
  "reports",
  "support-requests",
  "completed-visits",
]);

export default async function AdminSection({
  params,
  searchParams,
}: {
  params: Promise<{ section: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { section } = await params;

  if (!adminSections.has(section)) {
    notFound();
  }

  if (section === "overview") redirect("/admin");
  if (section === "reports") redirect("/admin/support-requests");

  const { admin, verifiedEmail } = await requireAdminSession();

  if (section === "customers") {
    return <AdminCustomers admin={admin} searchParams={searchParams} />;
  }

  if (section === "cook-verification") {
    return <AdminCookReview admin={admin} />;
  }

  if (section === "cooks") {
    return <AdminCookDirectory admin={admin} />;
  }

  if (section === "workforce") {
    return <AdminWorkforce admin={admin} searchParams={searchParams} />;
  }

  if (section === "leave")
    return <AdminLeave admin={admin} searchParams={searchParams} />;

  if (section === "analytics") {
    const resolvedSearchParams = await searchParams;
    const rawDays = Array.isArray(resolvedSearchParams.days)
      ? resolvedSearchParams.days[0]
      : resolvedSearchParams.days;
    const selectedDays = ["7", "30", "90"].includes(rawDays ?? "")
      ? Number(rawDays)
      : 30;
    const today = getIndiaDateKey(new Date());
    const periodStart = new Date(`${today}T00:00:00+05:30`);
    periodStart.setUTCDate(periodStart.getUTCDate() - (selectedDays - 1));
    const periodStartIso = periodStart.toISOString().slice(0, 10);
    const analytics = await loadAdminAnalytics(
      admin,
      today,
      periodStartIso,
      today,
    );
    return (
      <AdminAnalytics
        data={{
          ...analytics,
          hiring_classifications:
            "hiring_classifications" in analytics
              ? analytics.hiring_classifications
              : [],
        }}
      />
    );
  }

  if (section === "bookings") {
    return (
      <AdminBookings
        admin={admin}
        section="bookings"
        searchParams={searchParams}
      />
    );
  }

  if (section === "subscriptions") {
    return (
      <AdminBookings
        admin={admin}
        section="subscriptions"
        searchParams={searchParams}
      />
    );
  }

  if (section === "service-areas") {
    return <AdminServiceAreas admin={admin} />;
  }

  if (section === "pricing") {
    const [initialPrices, riseRates, durationOptions, packagePricing] =
      await Promise.all([
        getServiceBasePrices(admin),
        getRiseHourlyRates(admin),
        getServiceDurationOptions(admin),
        admin.rpc("get_monthly_package_pricing"),
      ]);
    if (packagePricing.error || packagePricing.data.length !== 2) {
      throw new Error("Unable to load monthly package pricing.", {
        cause: packagePricing.error,
      });
    }

    return (
      <PortalShell kind="admin" section="pricing">
        <p className="text-muted-foreground mt-8 max-w-2xl leading-relaxed">
          Configure the launch base price for 60-minute visits. Longer cooking
          sessions are priced proportionally; existing comparison prices are
          unchanged.
        </p>
        <AdminServicePricing initialPrices={initialPrices} />
        <AdminMonthlyPackagePricing settings={packagePricing.data} />
        <AdminMonthlyPackageEntitlements admin={admin} />
        <AdminServiceDurations options={durationOptions} />
        <AdminRisePricing rates={riseRates} />
      </PortalShell>
    );
  }

  if (section === "payments") {
    const paymentParams = await searchParams;
    if (paymentParams.view === "customer") {
      const requestedPage = Number(paymentParams.paymentPage);
      const page =
        Number.isSafeInteger(requestedPage) && requestedPage > 0
          ? Math.min(requestedPage, 100000)
          : 1;
      return (
        <PortalShell kind="admin" section="payments">
          <AdminPaymentTabs current="customer" />
          <AdminCustomerPayments admin={admin} page={page} />
        </PortalShell>
      );
    }
    const rawPage = Number(paymentParams.reviewPage);
    const reviewPage =
      Number.isSafeInteger(rawPage) && rawPage > 0
        ? Math.min(rawPage, 100000)
        : 1;
    const rawOccurrencePage = Number(paymentParams.occurrencePage);
    const occurrencePage = Number.isSafeInteger(rawOccurrencePage) && rawOccurrencePage > 0
      ? Math.min(rawOccurrencePage, 100000)
      : 1;
    const rawCollectionPage = Number(paymentParams.collectionPage);
    const collectionPage = Number.isSafeInteger(rawCollectionPage) && rawCollectionPage > 0
      ? Math.min(rawCollectionPage, 100000) : 1;
    const rawClaimPage = Number(paymentParams.claimPage);
    const claimPage = Number.isSafeInteger(rawClaimPage) && rawClaimPage > 0
      ? Math.min(rawClaimPage, 100000) : 1;
    const rawBreakdownPage = Number(paymentParams.breakdownPage);
    const breakdownPage = Number.isSafeInteger(rawBreakdownPage) && rawBreakdownPage > 0
      ? Math.min(rawBreakdownPage, 100000) : 1;
    const [settingResult, cooksResult, visitsResult, historicalResult, occurrenceResult, reconciliationResult, collectionResult, claimResult, breakdownResult, approvalResult, approvalHistoryResult] =
      await Promise.all([
        admin
          .from("platform_settings")
          .select("numeric_value")
          .eq("key", "cook_payout_percentage")
          .single(),
        admin
          .from("cook_profiles")
          .select("id, display_name")
          .order("display_name"),
        admin.rpc("unpaid_cook_payout_visits"),
        admin
          .rpc("historical_visits_for_reconciliation", {}, { count: "exact" })
          .range((reviewPage - 1) * 20, reviewPage * 20 - 1),
        admin
          .rpc("admin_occurrence_payout_review", {}, { count: "exact" })
          .order("service_date", { ascending: false })
          .order("occurrence_id")
          .range((occurrencePage - 1) * 20, occurrencePage * 20 - 1),
        admin.rpc("admin_occurrence_payout_reconciliation"),
        admin.rpc("admin_manual_customer_collections", {}, { count: "exact" })
          .range((collectionPage - 1) * 20, collectionPage * 20 - 1),
        admin.rpc("admin_pending_customer_collection_claims", {}, { count: "exact" })
          .range((claimPage - 1) * 20, claimPage * 20 - 1),
        admin.rpc("admin_quote_breakdown_observations", {}, { count: "exact" })
          .range((breakdownPage - 1) * 20, breakdownPage * 20 - 1),
        admin.rpc("admin_financial_approval_status"),
        admin.rpc("admin_financial_approval_history").range(0, 19),
      ]);
    const { data, error } = settingResult;
    if (error) {
      throw new Error("Unable to load payout settings.", { cause: error });
    }
    if (cooksResult.error) {
      throw new Error("Unable to load cooks for payouts.", {
        cause: cooksResult.error,
      });
    }
    if (visitsResult.error) {
      throw new Error("Unable to load unpaid visits.", {
        cause: visitsResult.error,
      });
    }
    if (historicalResult.error) {
      throw new Error("Unable to load historical visits for reconciliation.", {
        cause: historicalResult.error,
      });
    }
    if (occurrenceResult.error || reconciliationResult.error) {
      throw new Error("Unable to load individual visit earnings review.", {
        cause: occurrenceResult.error ?? reconciliationResult.error,
      });
    }
    if (collectionResult.error || claimResult.error || breakdownResult.error) {
      throw new Error("Unable to load customer collections.", {
        cause: collectionResult.error ?? claimResult.error ?? breakdownResult.error,
      });
    }
    if (approvalResult.error || approvalHistoryResult.error || approvalResult.data?.length !== 1) {
      throw new Error("Unable to load financial approval status and history.", {
        cause: approvalResult.error ?? approvalHistoryResult.error,
      });
    }
    const occurrenceIds = occurrenceResult.data.map((occurrence) => occurrence.occurrence_id);
    const collectionIds = collectionResult.data.map((collection) => collection.id);
    const [blockerResult, allocationResult] = await Promise.all([
      occurrenceIds.length
        ? admin.rpc("admin_occurrence_financial_blockers").in("occurrence_id", occurrenceIds)
        : Promise.resolve({ data: [], error: null }),
      collectionIds.length
        ? admin.rpc("admin_occurrence_receipt_allocations", {}, { count: "exact" })
          .in("collection_id", collectionIds).range(0, 999)
        : Promise.resolve({ data: [], error: null, count: 0 }),
    ]);
    if (blockerResult.error) {
      throw new Error("Unable to load individual visit financial blockers.", {
        cause: blockerResult.error,
      });
    }
    if (allocationResult.error || (allocationResult.count ?? 0) > allocationResult.data.length) {
      throw new Error("Unable to load complete receipt allocation history.", {
        cause: allocationResult.error,
      });
    }

    return (
      <PortalShell kind="admin" section="payments">
        <AdminPaymentTabs current="settlements" />
        <AdminFinancialApproval
          approval={approvalResult.data[0]}
          events={approvalHistoryResult.data}
          canManage={isFinancialApproverEmail(verifiedEmail)}
          approveRequestId={randomUUID()}
          revokeRequestId={randomUUID()}
        />
        <AdminCustomerCollections
          collections={collectionResult.data.map((collection) => ({
            ...collection,
            reviewRequestId: randomUUID(),
            allocationRequestId: randomUUID(),
          }))}
          allocations={allocationResult.data.map((allocation) => ({
            ...allocation,
            releaseRequestId: randomUUID(),
          }))}
          claims={claimResult.data}
          requestId={randomUUID()}
          breakdowns={breakdownResult.data}
          breakdownRequestId={randomUUID()}
        />
        {(breakdownResult.count ?? 0) > 20 && (
          <nav aria-label="Quote breakdown pages" className="mt-4 flex gap-4 text-sm">
            {breakdownPage > 1 && <Link href={`/admin/payments?breakdownPage=${breakdownPage - 1}`} className="text-primary underline">Previous breakdowns</Link>}
            <span>Breakdowns page {breakdownPage} of {Math.ceil((breakdownResult.count ?? 0) / 20)}</span>
            {breakdownPage * 20 < (breakdownResult.count ?? 0) && <Link href={`/admin/payments?breakdownPage=${breakdownPage + 1}`} className="text-primary underline">Next breakdowns</Link>}
          </nav>
        )}
        {(collectionResult.count ?? 0) > 20 && (
          <nav aria-label="Customer collection pages" className="mt-4 flex gap-4 text-sm">
            {collectionPage > 1 && <Link href={`/admin/payments?collectionPage=${collectionPage - 1}`} className="text-primary underline">Previous collections</Link>}
            <span>Collections page {collectionPage} of {Math.ceil((collectionResult.count ?? 0) / 20)}</span>
            {collectionPage * 20 < (collectionResult.count ?? 0) && <Link href={`/admin/payments?collectionPage=${collectionPage + 1}`} className="text-primary underline">Next collections</Link>}
          </nav>
        )}
        {(claimResult.count ?? 0) > 20 && (
          <nav aria-label="Customer claim pages" className="mt-4 flex gap-4 text-sm">
            {claimPage > 1 && <Link href={`/admin/payments?claimPage=${claimPage - 1}`} className="text-primary underline">Previous claims</Link>}
            <span>Claims page {claimPage} of {Math.ceil((claimResult.count ?? 0) / 20)}</span>
            {claimPage * 20 < (claimResult.count ?? 0) && <Link href={`/admin/payments?claimPage=${claimPage + 1}`} className="text-primary underline">Next claims</Link>}
          </nav>
        )}
        <p className="text-muted-foreground mt-8 max-w-2xl leading-relaxed">
          Legacy earnings estimates use the current percentage setting.
          Individual visits use their accepted compensation terms; recording
          an offline payout does not transfer money.
        </p>
        <div className="grid gap-6 xl:grid-cols-2">
          <AdminPayoutSettings initialPercentage={Number(data.numeric_value)} />
          <AdminRecordPayout
            cooks={cooksResult.data ?? []}
            visits={visitsResult.data ?? []}
          />
        </div>
        <AdminHistoricalReconciliation
          visits={historicalResult.data ?? []}
          cooks={cooksResult.data ?? []}
        />
        <AdminOccurrencePayoutReview
          rows={occurrenceResult.data}
          counts={reconciliationResult.data}
          page={occurrencePage}
          total={occurrenceResult.count ?? 0}
          blockers={blockerResult.data}
        />
        {(historicalResult.count ?? 0) > 20 && (
          <nav
            aria-label="Historical review pages"
            className="mt-4 flex gap-4 text-sm"
          >
            {reviewPage > 1 && (
              <Link
                href={`/admin/payments?reviewPage=${reviewPage - 1}`}
                className="text-primary underline"
              >
                Previous
              </Link>
            )}
            <span>
              Page {reviewPage} of{" "}
              {Math.ceil((historicalResult.count ?? 0) / 20)}
            </span>
            {reviewPage * 20 < (historicalResult.count ?? 0) && (
              <Link
                href={`/admin/payments?reviewPage=${reviewPage + 1}`}
                className="text-primary underline"
              >
                Next
              </Link>
            )}
          </nav>
        )}
      </PortalShell>
    );
  }

  if (section === "support-requests") {
    return <AdminSupportRequests admin={admin} />;
  }

  if (section === "completed-visits") {
    return <AdminCompletedVisits admin={admin} searchParams={searchParams} />;
  }

  return <PortalShell kind="admin" section={section} />;
}

import { createElement, useEffect, useState, type MouseEvent, type ReactNode } from "react";

type PreviewNoticeDetail = { message: string };

export function showPreviewNotice(message: string) {
  window.dispatchEvent(new CustomEvent<PreviewNoticeDetail>("invendis-preview-notice", {
    detail: { message },
  }));
}

export function Link({
  href,
  onClick,
  className,
  children,
}: {
  href: string;
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
  className?: string;
  children: ReactNode;
}) {
  return createElement("a", {
    href: "#",
    "data-preview-destination": href,
    className,
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
        event.preventDefault();
        onClick?.(event);
        showPreviewNotice("Navigation is disabled in this preview.");
    },
  }, children);
}

export function PreviewNotice() {
  const [message, setMessage] = useState("");

  useEffect(() => {
    const onNotice = (event: Event) => {
      setMessage((event as CustomEvent<PreviewNoticeDetail>).detail.message);
      window.setTimeout(() => setMessage(""), 2600);
    };
    window.addEventListener("invendis-preview-notice", onNotice);
    return () => window.removeEventListener("invendis-preview-notice", onNotice);
  }, []);

  if (!message) return null;
  return createElement("div", {
    className: "fixed bottom-4 right-4 z-[100] rounded-md bg-slate-900 px-3 py-2 text-xs text-white shadow-lg",
  }, message);
}

const user = { fullName: "Demo Coordinator", role: "admin" };

export function useAuth() {
  return {
    user,
    logout: () => showPreviewNotice("Sign out is disabled in this preview."),
  };
}

export function useLocation(): [string, (location: string) => void] {
  return ["/dashboard", () => undefined];
}

export function useQuery<T>({
  queryFn,
}: {
  queryKey: readonly unknown[];
  queryFn: () => T;
  refetchInterval?: number;
  staleTime?: number;
}) {
  return { data: queryFn(), isLoading: false };
}

export const KEYS = {
  dashboard: () => ["preview", "dashboard"],
  alertCounts: () => ["preview", "alert-counts"],
};

export function getAlertCounts() {
  return { pendingFarmers: 12, pendingPod: 8, openIncidents: 3 };
}

const activityTime = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 60 * 60 * 1000).toISOString();

export function getDashboardData() {
  return {
    summary: {
      totalFarmers: 4826,
      pendingFarmers: 12,
      femalePct: 54,
      activeCampaigns: 4,
      pendingPod: 8,
      totalDispatches: 1264,
      totalAllocations: 63,
      openIncidents: 3,
    },
    trends: {
      farmers: { pct: 6.4, dir: "up" as const },
      pod: { pct: 2.1, dir: "down" as const },
      dispatches: { pct: 8.7, dir: "up" as const },
    },
    campaignProgress: [
      { id: "example-campaign-1", name: "Seasonal Seed Distribution", status: "Active", pct: 76, deliveredCount: 1520, allocatedFarmers: 2000, targetBeneficiaries: 2000 },
      { id: "example-campaign-2", name: "Fertilizer Support Program", status: "Active", pct: 58, deliveredCount: 870, allocatedFarmers: 1500, targetBeneficiaries: 1500 },
      { id: "example-campaign-3", name: "Drought Resilience Kits", status: "Planned", pct: 24, deliveredCount: 240, allocatedFarmers: 1000, targetBeneficiaries: 1000 },
    ],
    stockAlerts: [
      { id: "example-stock-1", itemName: "Maize Seed — Hybrid", warehouseName: "Central Warehouse", available: 24, unit: "bags" },
      { id: "example-stock-2", itemName: "NPK Fertilizer", warehouseName: "North District Store", available: 0, unit: "bags" },
    ],
    charts: {
      farmerStatusChart: [
        { name: "Active", value: 3820 },
        { name: "Pending", value: 412 },
        { name: "Inactive", value: 594 },
      ],
      campaignCompletionChart: [
        { name: "Active", value: 4 },
        { name: "Planned", value: 2 },
        { name: "Completed", value: 7 },
      ],
      warehouseStockChart: [
        { name: "Central", stock: 1840 },
        { name: "North", stock: 1260 },
        { name: "East", stock: 980 },
        { name: "South", stock: 740 },
      ],
      podTrendChart: [
        { date: "Mon", verified: 42, pending: 8 },
        { date: "Tue", verified: 55, pending: 11 },
        { date: "Wed", verified: 48, pending: 6 },
        { date: "Thu", verified: 67, pending: 12 },
        { date: "Fri", verified: 61, pending: 9 },
        { date: "Sat", verified: 38, pending: 5 },
        { date: "Sun", verified: 44, pending: 7 },
      ],
      farmersByDistrictChart: [
        { name: "North District", farmers: 1240 },
        { name: "Central District", farmers: 1080 },
        { name: "East District", farmers: 960 },
        { name: "South District", farmers: 842 },
      ],
      beneficiaryTypeChart: [
        { name: "Smallholder", value: 2840 },
        { name: "Women-led", value: 1260 },
        { name: "Youth", value: 526 },
        { name: "Other", value: 200 },
      ],
    },
    recentActivity: [
      { id: "example-activity-1", action: "DISPATCH", description: "Seed allocation dispatched to North District", username: "Demo Operator", createdAt: activityTime(1) },
      { id: "example-activity-2", action: "APPROVE", description: "Farmer registration approved for Central District", username: "Demo Coordinator", createdAt: activityTime(3) },
      { id: "example-activity-3", action: "RECEIVE", description: "Fertilizer stock received at East Warehouse", username: "Demo Warehouse Lead", createdAt: activityTime(6) },
      { id: "example-activity-4", action: "UPDATE", description: "Campaign delivery target updated", username: "Demo Coordinator", createdAt: activityTime(11) },
      { id: "example-activity-5", action: "CREATE", description: "New proof of delivery record submitted", username: "Demo Field Officer", createdAt: activityTime(20) },
    ],
  };
}

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { AlertTriangle, ArrowRight, CheckCircle2, ClipboardCheck, Flag, Package, RefreshCw, Search, Truck, Users } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { canVisit } from "@/components/Layout";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { farmerDisplayName, listFarmers, listIncidents, listPod, getDashboardData, KEYS } from "@/lib/db";

type DashboardData = Awaited<ReturnType<typeof getDashboardData>>;
type ReviewRecord = {
  id: string;
  kind: string;
  name: string;
  detail: string;
  district: string;
  campaign: string;
  status: string;
  href: string;
  action: string;
};

function ReviewQueue() {
  const { user } = useAuth();
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [district, setDistrict] = useState("");
  const [campaign, setCampaign] = useState("");
  const [selected, setSelected] = useState<ReviewRecord | null>(null);
  const canSeeIncidents = canVisit("/incidents", user?.role);
  const farmers = useQuery({
    queryKey: [...KEYS.farmers(), "dashboard-review", user?.id],
    queryFn: () => listFarmers(1, 5, undefined, "pending"),
    staleTime: 30_000,
  });
  const pods = useQuery({
    queryKey: [...KEYS.pod(), "dashboard-review", user?.id],
    queryFn: () => listPod(1, 5, undefined, "Pending"),
    staleTime: 30_000,
  });
  const incidents = useQuery({
    queryKey: [...KEYS.incidents(), "dashboard-review", user?.id],
    queryFn: () => listIncidents(1, 5, "Open"),
    enabled: canSeeIncidents,
    staleTime: 30_000,
  });
  const rows = useMemo<ReviewRecord[]>(() => [
    ...(farmers.data?.data ?? []).map((r: any) => ({
      id: `FR-${r.id}`, kind: "Farmer approval", name: farmerDisplayName(r) || r.farmerCode || `Farmer ${r.id}`,
      detail: r.farmerCode || "Pending registration", district: r.districtName || "", campaign: "",
      status: "Pending", href: `/farmers/${r.id}`, action: "Open farmer record",
    })),
    ...(pods.data?.data ?? []).map((r: any) => ({
      id: `POD-${r.id}`, kind: "Proof of delivery", name: r.farmerName || r.farmerCode || `Farmer ${r.farmerId}`,
      detail: [r.inputItemName, r.quantity != null ? `${r.quantity} delivered` : ""].filter(Boolean).join(" · "),
      district: "", campaign: r.campaignName || "", status: r.status || "Pending",
      href: "/pod?status=Pending", action: "Open pending deliveries",
    })),
    ...(canSeeIncidents ? incidents.data?.data ?? [] : []).map((r: any) => ({
      id: `INC-${r.id}`, kind: "Incident", name: r.incidentType || r.type || `Incident ${r.id}`,
      detail: r.description || "Field incident", district: "", campaign: "", status: r.status || "Open",
      href: "/incidents", action: "Open incident registry",
    })),
  ], [farmers.data, pods.data, incidents.data, canSeeIncidents]);
  const filtered = rows.filter(row => (!kind || row.kind === kind)
    && (!district || row.district === district)
    && (!campaign || row.campaign === campaign)
    && `${row.id} ${row.kind} ${row.name} ${row.detail} ${row.district} ${row.campaign}`.toLowerCase().includes(search.toLowerCase()));
  const failed = [
    ...(farmers.isError ? ["farmer approvals"] : []),
    ...(pods.isError ? ["deliveries"] : []),
    ...(canSeeIncidents && incidents.isError ? ["incidents"] : []),
  ];
  const loading = farmers.isPending || pods.isPending || (canSeeIncidents && incidents.isPending);
  const clear = () => { setSearch(""); setKind(""); setDistrict(""); setCampaign(""); };
  return <section className="ops-panel" aria-labelledby="review-queue-heading">
    <div className="ops-panel-head">
      <div><h2 id="review-queue-heading" className="ops-panel-title">Your review queue</h2><p className="ops-panel-hint">Latest 5 records per category. Open each registry for the full queue.</p></div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <span className="ops-count">{filtered.length} shown</span>
        {(search || kind || district || campaign) && <button className="ops-text-action" onClick={clear}>Clear filters</button>}
      </div>
    </div>
    <div className="ops-queue-tools">
      <label className="ops-search-field"><Search size={15} /><input aria-label="Search review queue" placeholder="Search names, records…" value={search} onChange={e => setSearch(e.target.value)} /></label>
      <select className="ops-select" aria-label="Filter queue by category" value={kind} onChange={e => setKind(e.target.value)}><option value="">All categories</option>{["Farmer approval", "Proof of delivery", ...(canSeeIncidents ? ["Incident"] : [])].map(value => <option key={value}>{value}</option>)}</select>
      <select className="ops-select" aria-label="Filter queue by district" value={district} onChange={e => setDistrict(e.target.value)}><option value="">All districts</option>{[...new Set(rows.map(row => row.district).filter(Boolean))].map(value => <option key={value}>{value}</option>)}</select>
      <select className="ops-select" aria-label="Filter queue by campaign" value={campaign} onChange={e => setCampaign(e.target.value)}><option value="">All campaigns</option>{[...new Set(rows.map(row => row.campaign).filter(Boolean))].map(value => <option key={value}>{value}</option>)}</select>
    </div>
    {(district || campaign) && <p className="ops-filter-note">Filters apply only to this queue. Records without a matching district or campaign are excluded.</p>}
    {failed.length > 0 && <div className="ops-inline-error" role="alert">Could not load {failed.join(", ")}. <button onClick={() => { if (farmers.isError) void farmers.refetch(); if (pods.isError) void pods.refetch(); if (canSeeIncidents && incidents.isError) void incidents.refetch(); }}>Retry</button></div>}
    <div className="ops-table-scroll"><table className="ops-table">
      <thead><tr><th scope="col">Record</th><th scope="col" className="ops-hide-phone">Category</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
      <tbody>{filtered.map(row => <tr key={row.id}>
        <td><strong className="ops-name">{row.name}</strong><span className="ops-secondary">{row.id}{row.district ? ` · ${row.district}` : ""}</span><span className="ops-secondary ops-only-phone">{row.kind}</span></td>
        <td className="ops-hide-phone">{row.kind}</td><td><span className={`ops-status ${row.kind === "Incident" ? "critical" : ""}`}>{row.status}</span></td>
        <td><button className="ops-review-btn" onClick={() => setSelected(row)} aria-label={`View ${row.id}: ${row.name}`}>View <ArrowRight size={12} /></button></td>
      </tr>)}</tbody>
    </table></div>
    {loading && <div className="ops-empty" role="status">Loading review records…</div>}
    {!loading && !filtered.length && <div className="ops-empty">{search || kind || district || campaign ? <>No records match these filters. <button onClick={clear}>Clear filters</button></> : failed.length ? "Some records could not be loaded. Retry to see the full queue." : <><CheckCircle2 size={23} /> No pending records in the categories available to you.</>}</div>}
    <Dialog open={!!selected} onOpenChange={open => { if (!open) setSelected(null); }}>
      <DialogContent className="ops-record-dialog">
        <p className="ops-eyebrow">{selected?.kind} · {selected?.id}</p>
        <DialogTitle>{selected?.name}</DialogTitle>
        <DialogDescription>Record summary. Continue to the existing workspace to review evidence and take any permitted action.</DialogDescription>
        <dl className="ops-record-fields">
          <div><dt>Details</dt><dd>{selected?.detail || "No additional details recorded"}</dd></div>
          <div><dt>District</dt><dd>{selected?.district || "Not available in this record"}</dd></div>
          <div><dt>Campaign</dt><dd>{selected?.campaign || "Not applicable or not recorded"}</dd></div>
          <div><dt>Status</dt><dd>{selected?.status}</dd></div>
        </dl>
        {selected && <Link className="ops-button primary" href={selected.href}>{selected.action}<ArrowRight size={15} /></Link>}
      </DialogContent>
    </Dialog>
  </section>;
}

export function OperationsOverview({ data, isLoading, isFetching, error, onRefresh }: {
  data?: DashboardData; isLoading: boolean; isFetching: boolean; error: Error | null; onRefresh: () => void;
}) {
  const { user } = useAuth();
  const firstName = user?.fullName?.split(" ")[0] || "";
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const summary = data?.summary;
  const attention = [
    { label: "Farmer approvals", count: summary?.pendingFarmers, note: "Registrations awaiting review", href: "/farmers", target: "/farmers?status=pending", icon: Users },
    { label: "Delivery verification", count: summary?.pendingPod, note: "Proofs of delivery pending", href: "/pod", target: "/pod?status=Pending", icon: ClipboardCheck },
    { label: "Open incidents", count: summary?.openIncidents, note: "Unresolved field reports", href: "/incidents", target: "/incidents", icon: AlertTriangle },
  ].filter(item => canVisit(item.href, user?.role));
  const stats = [
    { label: "Registered farmers", value: summary?.totalFarmers, note: `${summary?.femalePct ?? 0}% female beneficiaries`, icon: Users, href: "/farmers" },
    { label: "Active campaigns", value: summary?.activeCampaigns, note: "Active and approved", icon: Flag, href: "/campaigns" },
    { label: "Total dispatches", value: summary?.totalDispatches, note: "Across all campaigns", icon: Truck, href: "/dispatch" },
    { label: "Total allocations", value: summary?.totalAllocations, note: "Across all campaigns", icon: Package, href: "/allocations" },
  ].filter(item => canVisit(item.href, user?.role));
  const canSeeCampaigns = canVisit("/campaigns", user?.role);
  const canSeeStock = canVisit("/inventory", user?.role);
  const canSeeAudit = canVisit("/audit", user?.role);
  return <div className="ops-overview">
    <div className="ops-heading-row">
      <div><p className="ops-eyebrow">Distribution desk · Workspace overview</p><h1 className="ops-heading">{greeting}{firstName ? `, ${firstName}` : ""}.</h1><p className="ops-subheading">A clear view of what needs attention before the next dispatch.</p></div>
      <button className="ops-button" onClick={onRefresh} disabled={isFetching}><RefreshCw size={15} className={isFetching ? "animate-spin" : ""} />{isFetching ? "Refreshing…" : "Refresh overview"}</button>
    </div>
    {error && <div className="ops-inline-error" role="alert">The overview could not be loaded: {error.message} <button onClick={onRefresh}>Try again</button></div>}
    <section id="attention" className="ops-priority" aria-labelledby="attention-heading">
      <div className="ops-priority-head"><h2 id="attention-heading" className="ops-priority-title"><AlertTriangle size={17} />Needs your attention</h2><span className="ops-count">Workspace totals</span></div>
      <div className="ops-priority-list">{attention.map(item => <Link key={item.href} href={item.target} className="ops-priority-row">
        <span className="ops-priority-icon"><item.icon size={17} /></span><span className="ops-priority-copy"><strong>{isLoading || error ? "—" : (item.count ?? 0).toLocaleString()} {item.label.toLowerCase()}</strong><span>{item.note}</span></span><ArrowRight size={16} />
      </Link>)}</div>
    </section>
    <div className="ops-stats">{stats.map(item => <Link key={item.label} href={item.href} className="ops-stat">
      <div className="ops-stat-label"><item.icon size={15} />{item.label}</div><strong className="ops-stat-value">{isLoading || error ? "—" : (item.value ?? 0).toLocaleString()}</strong><p className="ops-stat-note">{item.note}</p>
    </Link>)}</div>
    <div className={`ops-grid ${!canSeeCampaigns && !canSeeStock && !canSeeAudit ? "single" : ""}`}>
      <ReviewQueue />
      <div className="ops-side-stack">
        {canSeeCampaigns && <section className="ops-panel">
          <div className="ops-panel-head"><div><h2 className="ops-panel-title">Campaign delivery</h2><p className="ops-panel-hint">Active and approved campaigns</p></div><Link className="ops-text-action" href="/campaigns">View all <ArrowRight size={13} /></Link></div>
          {isLoading ? <p className="ops-empty">Loading campaigns…</p> : error ? <p className="ops-empty">Campaign overview unavailable.</p> : data?.campaignProgress.length ? data.campaignProgress.map(c => <Link key={c.id} href={`/campaigns/${c.id}`} className="ops-campaign">
            <div className="ops-campaign-top"><div><strong className="ops-campaign-name">{c.name}</strong><span className="ops-campaign-meta">{c.deliveredCount.toLocaleString()} / {Math.max(c.allocatedFarmers, c.targetBeneficiaries, 1).toLocaleString()} beneficiaries · {c.status}</span></div><span className="ops-campaign-pct">{c.pct}%</span></div>
            <span className="ops-progress" role="progressbar" aria-label={`${c.name} delivery progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={c.pct}><span style={{ width: `${c.pct}%` }} /></span>
          </Link>) : <p className="ops-empty">No active campaigns yet.</p>}
        </section>}
        {canSeeStock && <section className="ops-panel">
          <div className="ops-panel-head"><div><h2 className="ops-panel-title">Stock watch</h2><p className="ops-panel-hint">Available stock below 50 units</p></div><Link href="/inventory" className="ops-text-action">Inventory <ArrowRight size={13} /></Link></div>
          {isLoading ? <p className="ops-empty">Loading stock…</p> : error ? <p className="ops-empty">Stock overview unavailable.</p> : data?.stockAlerts.length ? data.stockAlerts.map((item: any) => <Link key={item.id} href="/inventory" className="ops-stock-row"><Package size={17} /><span className="ops-stock-copy"><strong>{item.itemName}</strong><span>{item.warehouseName}{item.available === 0 ? " · Out of stock" : ""}</span></span><strong className="ops-stock-qty">{item.available.toLocaleString()} {item.unit}</strong></Link>) : <p className="ops-empty">No low-stock alerts.</p>}
        </section>}
        {canSeeAudit && <section className="ops-panel"><div className="ops-panel-head"><h2 className="ops-panel-title">Recent activity</h2><Link className="ops-text-action" href="/audit">Audit log <ArrowRight size={13} /></Link></div>
          <div className="ops-activity">{isLoading ? <p className="ops-empty">Loading activity…</p> : error ? <p className="ops-empty">Activity overview unavailable.</p> : data?.recentActivity.length ? data.recentActivity.slice(0, 4).map((log: any) => <div key={log.id} className="ops-activity-row"><span className="ops-activity-dot" /><div><p>{log.description}</p><span>{log.username || "System"} · {new Date(log.createdAt).toLocaleString()}</span></div></div>) : <p className="ops-empty">No recent activity.</p>}</div>
        </section>}
      </div>
    </div>
  </div>;
}

import "./_group.css";
import "./_operations.css";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, AlertOctagon, AlertTriangle, ArrowRight, Bell,
  Boxes, Check, ChevronDown, ClipboardCheck, ClipboardList, FileText,
  Flag, Gauge, LayoutDashboard, Map, MapPin, Menu, Package, Search, Settings,
  ShieldCheck, ShoppingCart, Truck, Users, Warehouse, X,
} from "lucide-react";
import { getDashboardData, useAuth } from "./_fixtures";

type QueueItem = {
  id: string;
  category: "Farmer approval" | "Proof of delivery" | "Incident";
  title: string;
  detail: string;
  district: string;
  campaign: string;
  status: string;
  urgency?: "critical";
};

const queueItems: QueueItem[] = [
  { id: "FR-2048", category: "Farmer approval", title: "Mariatu Kallon", detail: "New registration · Kono District", district: "Kono District", campaign: "Seasonal Seed Distribution", status: "Needs review" },
  { id: "POD-0317", category: "Proof of delivery", title: "North District seed allocation", detail: "1,520 bags · submitted by Demo Field Officer", district: "North District", campaign: "Seasonal Seed Distribution", status: "Awaiting verification" },
  { id: "INC-0086", category: "Incident", title: "NPK stock variance", detail: "North District Store · 18 bags difference", district: "North District", campaign: "Fertilizer Support Program", status: "Open", urgency: "critical" },
  { id: "FR-2051", category: "Farmer approval", title: "Abdul Sesay", detail: "New registration · Central District", district: "Central District", campaign: "Drought Resilience Kits", status: "Needs review" },
];

const navGroups = [
  { label: "Workspace", items: [
    { label: "Dashboard", icon: LayoutDashboard },
  ] },
  { label: "Field operations", items: [
    { label: "Farmers", icon: Users }, { label: "Campaigns", icon: Flag }, { label: "Allocations", icon: MapPin },
  ] },
  { label: "Supply chain", items: [
    { label: "Inventory", icon: Boxes }, { label: "Procurement", icon: ShoppingCart },
  ] },
  { label: "Distribution", items: [
    { label: "Vehicles", icon: Truck }, { label: "Dispatch", icon: Package }, { label: "GPS Tracking", icon: MapPin },
    { label: "Road Mapping", icon: Map }, { label: "Proof of Delivery", icon: ClipboardCheck },
    { label: "Reconciliation", icon: ClipboardList }, { label: "Incidents", icon: AlertTriangle }, { label: "Supervisor View", icon: ShieldCheck },
  ] },
  { label: "Administration", items: [
    { label: "Reports", icon: FileText }, { label: "Audit Logs", icon: Activity }, { label: "Users", icon: Users }, { label: "Settings", icon: Settings },
  ] },
];

const districts = ["All districts", "North District", "Central District", "Kono District", "East District", "South District"];
const campaigns = ["All campaigns", "Seasonal Seed Distribution", "Fertilizer Support Program", "Drought Resilience Kits"];
const asNumber = (value: unknown) => Number(value ?? 0).toLocaleString();

export function OperationsOverview() {
  const { user } = useAuth();
  const data = getDashboardData();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [activeNav, setActiveNav] = useState("Dashboard");
  const [district, setDistrict] = useState("All districts");
  const [campaign, setCampaign] = useState("All campaigns");
  const [search, setSearch] = useState("");
  const [detail, setDetail] = useState<QueueItem | null>(null);
  const [toast, setToast] = useState("");
  const [isMobile, setIsMobile] = useState(() => window.matchMedia("(max-width: 760px)").matches);
  const sidebarRef = useRef<HTMLElement>(null);
  const detailRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px)");
    const update = () => { setIsMobile(media.matches); if (!media.matches) setMobileOpen(false); };
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!detail && !(mobileOpen && isMobile)) return;
    const root = detail ? detailRef.current : sidebarRef.current;
    if (!root) return;
    const previous = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const selector = 'button:not([disabled]), input, select, a[href], [tabindex="0"]';
    const focusables = () => Array.from(root.querySelectorAll<HTMLElement>(selector))
      .filter((element) => element.getClientRects().length > 0);
    focusables()[0]?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = focusables();
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !root.contains(document.activeElement))) {
        event.preventDefault(); last?.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !root.contains(document.activeElement))) {
        event.preventDefault(); first?.focus();
      }
    };
    document.addEventListener("keydown", trap);
    return () => {
      document.removeEventListener("keydown", trap);
      document.body.style.overflow = previousOverflow;
      previous?.focus();
    };
  }, [detail, mobileOpen, isMobile]);

  const notify = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 2800);
  };
  const filteredQueue = useMemo(() => queueItems.filter((item) => {
    const query = search.trim().toLowerCase();
    const matchesQuery = !query || `${item.id} ${item.category} ${item.title} ${item.detail} ${item.district} ${item.campaign}`.toLowerCase().includes(query);
    return matchesQuery && (district === "All districts" || item.district === district) &&
      (campaign === "All campaigns" || item.campaign === campaign);
  }), [search, district, campaign]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setDetail(null); setMobileOpen(false); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        document.getElementById("ops-search")?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const openNav = (label: string) => {
    setActiveNav(label);
    setMobileOpen(false);
    if (label !== "Dashboard") notify(`${label} is represented as a preview destination.`);
  };
  const openDetail = (item: QueueItem) => setDetail(item);
  const pendingCount = Number(data.summary.pendingFarmers) + Number(data.summary.pendingPod) + Number(data.summary.openIncidents);
  const firstName = user.fullName.split(" ")[0];

  return (
    <div className={`inv-ops${mobileOpen ? " menu-open" : ""}`}>
      <div className="ops-shell">
        {mobileOpen && <button className="ops-backdrop" aria-label="Close navigation menu" onClick={() => setMobileOpen(false)} />}
        <aside ref={sidebarRef} className="ops-sidebar" aria-label="Workspace navigation" inert={isMobile && !mobileOpen} role={isMobile && mobileOpen ? "dialog" : undefined} aria-modal={isMobile && mobileOpen ? true : undefined}>
          <div className="ops-brand">
            <div className="ops-brand-mark" aria-hidden="true">i</div>
            <div><div className="ops-brand-name">Invendis</div><div className="ops-brand-caption">Field operations</div></div>
            {mobileOpen && <button className="ops-drawer-close" aria-label="Close menu" onClick={() => setMobileOpen(false)}><X /></button>}
          </div>
          <button className="ops-workspace" onClick={() => notify("Workspace selector is a prototype control.")} aria-label="Select workspace: Sierra Leone">
            <span><small>WORKSPACE</small><strong>Sierra Leone</strong></span><ChevronDown size={15} />
          </button>
          <nav>
            {navGroups.map((group) => <div className="ops-nav-group" key={group.label}>
              <div className="ops-nav-label">{group.label}</div>
              <ul className="ops-nav-list">{group.items.map(({ label, icon: Icon }) => (
                <li key={label}>
                  <button className={`ops-nav-item${activeNav === label ? " active" : ""}`} onClick={() => openNav(label)}>
                    <Icon aria-hidden="true" /><span>{label}</span>
                    {label === "Incidents" && <span className="ops-nav-badge">3</span>}
                    {label === "Proof of Delivery" && <span className="ops-nav-badge">8</span>}
                  </button>
                </li>
              ))}</ul>
            </div>)}
          </nav>
          <div className="ops-sidebar-foot">
            <div className="ops-user">
              <div className="ops-avatar" aria-hidden="true">DC</div>
              <div className="ops-user-copy"><strong>{user.fullName}</strong><span>Coordinator · Admin</span></div>
            </div>
          </div>
        </aside>

        <main className="ops-main">
          <header className="ops-topbar">
            <button className="ops-mobile-menu" aria-label="Open navigation menu" aria-expanded={mobileOpen} onClick={() => setMobileOpen(true)}><Menu /></button>
            <div className="ops-crumb">Sierra Leone <span aria-hidden="true">/</span> <b>{activeNav}</b></div>
            <div className="ops-search-wrap">
              <Search aria-hidden="true" />
              <input id="ops-search" className="ops-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search tasks, districts, IDs…" aria-label="Search sample records" />
              <span className="ops-search-key" aria-hidden="true">⌘ K</span>
            </div>
            <button className="ops-top-action has-alert" aria-label="Open pending work summary" onClick={() => setDetail({
              id: "TODAY", category: "Proof of delivery", title: "Pending work", detail: "12 farmer approvals · 8 PoD records · 3 open incidents", district: "All districts", campaign: "All campaigns", status: "23 items across the workspace",
            })}><Bell /></button>
          </header>

          <div className="ops-content">
            <div className="ops-heading-row">
              <div>
              <div className="ops-eyebrow">Distribution desk · Sample overview</div>
                <h1 className="ops-heading">Good morning, {firstName}.</h1>
                <p className="ops-subheading">A clear view of what needs attention before the next dispatch.</p>
              </div>
              <div className="ops-heading-tools">
                <span className="ops-preview-label">Example data · Design preview</span>
                <button className="ops-button" onClick={() => notify("Report export is not available in this design preview.")}><FileText /> Export</button>
              </div>
            </div>

            <section className="ops-priority" aria-labelledby="priority-title">
              <div className="ops-priority-head">
                <h2 className="ops-priority-title" id="priority-title"><AlertOctagon aria-hidden="true" /> Needs attention today</h2>
                <span className="ops-priority-count">{pendingCount} open items</span>
              </div>
              <div className="ops-priority-list">
                <button className="ops-priority-row" onClick={() => openDetail(queueItems[0])}>
                  <span className="ops-priority-icon"><Users /></span><span className="ops-priority-copy"><strong>{data.summary.pendingFarmers} farmer registrations</strong><span>Awaiting coordinator approval</span></span><ArrowRight />
                </button>
                <button className="ops-priority-row" onClick={() => openDetail(queueItems[1])}>
                  <span className="ops-priority-icon"><ClipboardCheck /></span><span className="ops-priority-copy"><strong>{data.summary.pendingPod} PoD records</strong><span>Ready for verification</span></span><ArrowRight />
                </button>
                <button className="ops-priority-row" onClick={() => openDetail(queueItems[2])}>
                  <span className="ops-priority-icon"><AlertTriangle /></span><span className="ops-priority-copy"><strong>{data.summary.openIncidents} open incidents</strong><span>Stock and field issues to resolve</span></span><ArrowRight />
                </button>
              </div>
            </section>

            <section className="ops-stats" aria-label="Operational summary">
              <div className="ops-stat"><span className="ops-stat-label"><Users /> Farmers registered</span><strong className="ops-stat-value">{asNumber(data.summary.totalFarmers)}</strong><div className="ops-stat-note">Across all districts</div></div>
              <div className="ops-stat"><span className="ops-stat-label"><Flag /> Active campaigns</span><strong className="ops-stat-value">{data.summary.activeCampaigns}</strong><div className="ops-stat-note">Currently distributing</div></div>
              <div className="ops-stat"><span className="ops-stat-label"><Truck /> Dispatches recorded</span><strong className="ops-stat-value">{asNumber(data.summary.totalDispatches)}</strong><div className="ops-stat-note">All-time records</div></div>
              <div className="ops-stat"><span className="ops-stat-label"><Warehouse /> Allocations</span><strong className="ops-stat-value">{data.summary.totalAllocations}</strong><div className="ops-stat-note">Across all campaigns</div></div>
            </section>

            <div className="ops-grid">
              <section className="ops-panel" aria-labelledby="queue-title">
                <div className="ops-panel-head">
                  <div><h2 className="ops-panel-title" id="queue-title">Review queue</h2><p className="ops-panel-hint">A small sample of work that may need a coordinator.</p></div>
                  <button className="ops-text-action" onClick={() => { setSearch(""); setDistrict("All districts"); setCampaign("All campaigns"); notify("Showing all sample review records."); }}>Clear filters <ArrowRight /></button>
                </div>
                <div className="ops-heading-tools" style={{ padding: "0 16px 12px" }}>
                  <label className="sr-only" htmlFor="ops-district">Filter by district</label>
                  <select id="ops-district" className="ops-select" value={district} onChange={(event) => setDistrict(event.target.value)}>{districts.map((name) => <option key={name}>{name}</option>)}</select>
                  <label className="sr-only" htmlFor="ops-campaign">Filter by campaign</label>
                  <select id="ops-campaign" className="ops-select" value={campaign} onChange={(event) => setCampaign(event.target.value)}>{campaigns.map((name) => <option key={name}>{name}</option>)}</select>
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table className="ops-table">
                    <thead><tr><th>Item</th><th>Type</th><th>District</th><th>Status</th><th aria-label="Action" /></tr></thead>
                    <tbody>
                      {filteredQueue.length ? filteredQueue.map((item) => <tr className="data-row" key={item.id} onClick={() => openDetail(item)} onKeyDown={(event) => { if (event.key === "Enter") openDetail(item); }} tabIndex={0}>
                        <td><span className="ops-name">{item.title}</span><span className="ops-secondary">{item.id} · {item.detail}</span></td>
                        <td>{item.category}</td><td>{item.district.replace(" District", "")}</td>
                        <td><span className={`ops-status${item.urgency ? " critical" : ""}`}>{item.status}</span></td>
                        <td><button className="ops-review-btn" onClick={(event) => { event.stopPropagation(); openDetail(item); }}>Review</button></td>
                      </tr>) : <tr><td colSpan={5}><div className="ops-empty">No sample records match these filters. Try another district, campaign, or search term.</div></td></tr>}
                    </tbody>
                  </table>
                </div>
              </section>

              <div className="ops-side-stack">
                <section className="ops-panel" aria-labelledby="campaign-title">
                  <div className="ops-panel-head">
                    <div><h2 className="ops-panel-title" id="campaign-title">Campaign delivery</h2><p className="ops-panel-hint">Progress against allocated farmer targets</p></div>
                    <button className="ops-text-action" onClick={() => openNav("Campaigns")}>All campaigns <ArrowRight /></button>
                  </div>
                  {data.campaignProgress.filter((row) => campaign === "All campaigns" || row.name === campaign).map((row) => (
                    <button className="ops-campaign" key={row.id} style={{ display: "block", width: "100%", border: 0, background: "transparent", textAlign: "left", cursor: "pointer" }} onClick={() => notify(`${row.name}: ${row.deliveredCount.toLocaleString()} of ${row.targetBeneficiaries.toLocaleString()} delivered in example data.`)}>
                      <span className="ops-campaign-top"><span><span className="ops-campaign-name">{row.name}</span><span className="ops-campaign-meta">{row.deliveredCount.toLocaleString()} of {row.targetBeneficiaries.toLocaleString()} farmers</span></span><span className="ops-campaign-pct">{row.pct}%</span></span>
                      <span className="ops-progress"><span style={{ width: `${row.pct}%` }} /></span>
                    </button>
                  ))}
                  {!data.campaignProgress.some((row) => campaign === "All campaigns" || row.name === campaign) && <div className="ops-empty">No campaign sample for this selection.</div>}
                </section>

                <section className="ops-panel" aria-labelledby="stock-title">
                  <div className="ops-panel-head">
                    <div><h2 className="ops-panel-title" id="stock-title">Stock watch</h2><p className="ops-panel-hint">Items requiring warehouse attention</p></div>
                    <button className="ops-text-action" onClick={() => openNav("Inventory")}>Inventory <ArrowRight /></button>
                  </div>
                  {data.stockAlerts.map((item) => <button className="ops-stock-row" key={item.id} style={{ width: "100%", borderLeft: 0, borderRight: 0, borderBottom: 0, background: "transparent", textAlign: "left", cursor: "pointer" }} onClick={() => notify(`${item.itemName} at ${item.warehouseName}: ${item.available} ${item.unit} in example data.`)}>
                    <span className="ops-stock-mark"><Boxes /></span><span className="ops-stock-copy"><strong>{item.itemName}</strong><span>{item.warehouseName}</span></span>
                    <span className="ops-stock-qty">{item.available} {item.unit}</span>
                  </button>)}
                </section>

                <section className="ops-panel" aria-labelledby="activity-title">
                  <div className="ops-panel-head"><div><h2 className="ops-panel-title" id="activity-title">Recent activity</h2><p className="ops-panel-hint">Latest recorded workspace updates</p></div><Activity size={16} color="#778b69" /></div>
                  <div className="ops-activity">{data.recentActivity.slice(0, 3).map((row) => (
                    <div className="ops-activity-row" key={row.id}><span className="ops-activity-dot" /><div className="ops-activity-copy"><strong>{row.action.toLowerCase()}</strong> · {row.description}<span>{row.username} · example activity</span></div></div>
                  ))}</div>
                </section>
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 7, color: "#748071", fontSize: 9, marginTop: 17 }}>
              <Gauge size={13} /> Example data only. This design preview does not show live dispatch status or confirm vehicle arrival.
            </div>
          </div>
        </main>
      </div>

      {detail && <div className="ops-detail-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setDetail(null); }}>
        <section ref={detailRef} className="ops-drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title">
          <div className="ops-drawer-head"><div><div className="ops-eyebrow">{detail.category} · {detail.id}</div><h2 id="drawer-title">{detail.title}</h2></div><button className="ops-drawer-close" aria-label="Close details" onClick={() => setDetail(null)}><X /></button></div>
          <div className="ops-drawer-content">
            <div className="ops-detail-banner">Example record for interface review. No approvals or operational data will be changed from this preview.</div>
            <div className="ops-detail-field"><span>Review context</span><strong>{detail.detail}</strong></div>
            <div className="ops-detail-field"><span>District</span><strong>{detail.district}</strong></div>
            <div className="ops-detail-field"><span>Campaign</span><strong>{detail.campaign}</strong></div>
            <div className="ops-detail-field"><span>Current state</span><strong>{detail.status}</strong></div>
            <div className="ops-drawer-actions">
              <button className="ops-button primary" onClick={() => notify("Review actions are disabled; this preview does not save changes.")}><Check /> Continue review</button>
              <button className="ops-button" onClick={() => { setDetail(null); notify("Closed the sample record. No changes were made."); }}>Close record</button>
            </div>
          </div>
        </section>
      </div>}
      {toast && <div className="ops-toast" role="status" aria-live="polite">{toast}</div>}
    </div>
  );
}

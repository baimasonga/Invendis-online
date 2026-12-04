import { useAuth } from "@/hooks/use-auth";
import { Link, useLocation } from "wouter";
import {
  LayoutDashboard, Users, Box, ShoppingCart, Flag,
  MapPin, Truck, Map, CheckSquare, RefreshCcw,
  BarChart3, ShieldAlert, Settings, LogOut, Package,
  Navigation, ClipboardList, Menu, X, Lock, Bell, AlertTriangle, Search, Sprout,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useQuery } from "@tanstack/react-query";
import { getAlertCounts, KEYS } from "@/lib/db";

export function normaliseRole(role?: string | null) {
  return (role ?? "").toLowerCase().replace(/[\s_-]/g, "");
}

const NAV_GROUPS = [
  {
    label: "Overview",
    items: [
      { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, roles: [] as string[] },
    ],
  },
  {
    label: "Field Operations",
    items: [
      { href: "/farmers",     label: "Farmers",     icon: Users,    roles: [] },
      { href: "/campaigns",   label: "Campaigns",   icon: Flag,     roles: ["admin","projectmanager","districtcoordinator"] },
      { href: "/allocations", label: "Allocations", icon: MapPin,   roles: ["admin","projectmanager","districtcoordinator"] },
    ],
  },
  {
    label: "Supply Chain",
    items: [
      { href: "/inventory",   label: "Inventory",   icon: Box,          roles: ["admin","projectmanager","warehousemanager"] },
      { href: "/procurement", label: "Procurement", icon: ShoppingCart, roles: ["admin","projectmanager","warehousemanager"] },
    ],
  },
  {
    label: "Distribution",
    items: [
      { href: "/vehicles",       label: "Vehicles",          icon: Truck,       roles: ["admin","projectmanager","warehousemanager"] },
      { href: "/dispatch",       label: "Dispatch",          icon: Package,     roles: ["admin","projectmanager","warehousemanager"] },
      { href: "/gps-tracking",   label: "GPS Tracking",      icon: Navigation,  roles: ["admin","projectmanager","warehousemanager"] },
      { href: "/road-mapping",   label: "Road Mapping",      icon: Map,         roles: ["admin","projectmanager","warehousemanager"] },
      { href: "/pod",            label: "Proof of Delivery", icon: CheckSquare,    roles: [] },
      { href: "/reconciliation", label: "Reconciliation",    icon: RefreshCcw,     roles: ["admin","projectmanager","warehousemanager"] },
      { href: "/incidents",      label: "Incidents",         icon: AlertTriangle,  roles: ["admin","projectmanager","districtcoordinator"] },
      { href: "/supervisor",     label: "Supervisor View",   icon: ShieldAlert,    roles: ["admin","projectmanager","districtcoordinator"] },
    ],
  },
  {
    label: "Administration",
    items: [
      { href: "/reports",  label: "Reports",    icon: BarChart3,     roles: ["admin","projectmanager","districtcoordinator","warehousemanager"] },
      { href: "/audit",    label: "Audit Logs", icon: ShieldAlert,   roles: ["admin","projectmanager"] },
      { href: "/users",    label: "Users",      icon: ClipboardList, roles: ["admin"] },
      { href: "/settings", label: "Settings",   icon: Settings,      roles: ["admin","projectmanager"] },
    ],
  },
];

export function canVisit(href: string, role?: string | null) {
  const item = NAV_GROUPS.flatMap(group => group.items).find(item => item.href === href);
  return !!item && (item.roles.length === 0 || item.roles.includes(normaliseRole(role)));
}

function SidebarContent({ location, user, logout, onClose, openIncidents }: {
  location: string;
  user: { fullName?: string; role?: string } | null;
  logout: () => void;
  onClose?: () => void;
  openIncidents?: number;
}) {
  const role = normaliseRole(user?.role);
  const initials = (user?.fullName ?? "U")
    .split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase();

  const visibleGroups = NAV_GROUPS.map((g) => ({
    ...g,
    items: g.items.filter((item) =>
      item.roles.length === 0 || item.roles.includes(role)
    ),
  })).filter((g) => g.items.length > 0);

  return (
    <div className="portal-sidebar-content">
      {/* Logo */}
      <div className="portal-brand">
        <span className="portal-brand-mark"><Sprout size={23} /></span>
        <div>
          <p className="portal-brand-name">Invendis</p>
          <p className="portal-brand-caption">Field operations</p>
        </div>
        {onClose && (
          <button onClick={onClose} className="text-sidebar-foreground/60 hover:text-sidebar-foreground transition-colors">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Nav groups */}
      <div className="portal-workspace"><span>Distribution workspace</span><strong>Agricultural input distribution</strong></div>
      <nav aria-label="Main navigation" className="portal-nav">
        {visibleGroups.map((group) => (
          <div key={group.label} className="portal-nav-group">
            <p className="portal-nav-label">
              {group.label}
            </p>
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const active = location === item.href ||
                  (item.href !== "/dashboard" && location.startsWith(item.href));
                const badge = item.href === "/incidents" && (openIncidents ?? 0) > 0
                  ? openIncidents
                  : null;
                return (
                  <li key={item.href}>
                    <Link href={item.href} onClick={onClose} aria-current={active ? "page" : undefined} className={`portal-nav-item ${active ? "active" : ""}`}>
                      <div className="relative">
                        <div className="flex items-center gap-2.5 w-full">
                          <item.icon className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate flex-1">{item.label}</span>
                          {badge != null && (
                            <span className="ml-auto min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center leading-none">
                              {badge > 99 ? "99+" : badge}
                            </span>
                          )}
                        </div>
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* User footer */}
      <div className="portal-sidebar-footer">
        <div className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-sidebar-accent transition-colors">
          <div className="h-8 w-8 rounded-full bg-sidebar-primary flex items-center justify-center text-sidebar-primary-foreground text-[12px] font-bold shrink-0 ring-2 ring-sidebar-primary/30">
            {initials}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold truncate leading-tight">{user?.fullName}</p>
            <p className="text-[11px] text-sidebar-foreground/70 truncate leading-tight capitalize">{user?.role?.replace(/([A-Z])/g, " $1").trim()}</p>
          </div>
          <button
            onClick={logout}
            title="Sign out"
            aria-label="Sign out"
            className="text-sidebar-foreground/40 hover:text-sidebar-foreground transition-colors shrink-0 p-0.5 rounded"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

export function ReadOnlyBanner() {
  return (
    <div className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-md px-3 py-1.5">
      <Lock className="h-3 w-3 shrink-0" />
      <span>Your role has read-only access to this section.</span>
    </div>
  );
}

export function Layout({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const [location] = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [pageSearch, setPageSearch] = useState("");
  useEffect(() => { setMobileOpen(false); setPageSearch(""); }, [location]);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 761px)");
    const close = () => { if (query.matches) setMobileOpen(false); };
    query.addEventListener("change", close);
    return () => query.removeEventListener("change", close);
  }, []);
  const pages = NAV_GROUPS.flatMap(group => group.items).filter(item => canVisit(item.href, user?.role));
  const currentPage = pages.find(item => location === item.href || location.startsWith(`${item.href}/`));
  const matches = pages.filter(item => item.label.toLowerCase().includes(pageSearch.trim().toLowerCase()));

  const { data: alertData, isError: alertsFailed } = useQuery({
    queryKey: KEYS.alertCounts(),
    queryFn: getAlertCounts,
    refetchInterval: 60_000,
    staleTime: 30_000,
  });

  const pendingFarmers = alertData?.pendingFarmers ?? 0;
  const pendingPod     = alertData?.pendingPod     ?? 0;
  const openIncidents  = alertData?.openIncidents  ?? 0;

  const alertParts: React.ReactNode[] = [];
  if (pendingFarmers > 0 && canVisit("/farmers", user?.role)) {
    alertParts.push(
      <Link key="farmers" href="/farmers?status=pending">
        <span className="font-semibold underline underline-offset-2 cursor-pointer hover:text-amber-900">
          {pendingFarmers} farmer{pendingFarmers !== 1 ? "s" : ""} pending approval
        </span>
      </Link>
    );
  }
  if (pendingPod > 0) {
    alertParts.push(
      <Link key="pod" href="/pod?status=Pending">
        <span className="font-semibold underline underline-offset-2 cursor-pointer hover:text-amber-900">
          {pendingPod} PoD {pendingPod === 1 ? "record" : "records"} awaiting verification
        </span>
      </Link>
    );
  }

  return (
    <div className="portal-shell">
      <a href="#portal-main" className="portal-skip">Skip to content</a>
      {/* Desktop sidebar */}
      <aside className="portal-sidebar">
        <SidebarContent location={location} user={user} logout={logout} openIncidents={openIncidents} />
      </aside>

      {/* Main Content */}
      <div className="portal-main">
        <header className="portal-topbar">
          <Dialog open={mobileOpen} onOpenChange={setMobileOpen}>
            <DialogTrigger asChild>
              <button className="portal-mobile-menu" aria-label="Open navigation"><Menu size={21} /></button>
            </DialogTrigger>
            <DialogContent className="portal-mobile-drawer" aria-describedby={undefined}>
              <DialogTitle className="sr-only">Main navigation</DialogTitle>
              <SidebarContent location={location} user={user} logout={logout} openIncidents={openIncidents} />
            </DialogContent>
          </Dialog>
          <div className="portal-crumb">Workspace <span>/</span> <strong>{currentPage?.label ?? "Overview"}</strong></div>
          <div className="portal-page-search">
            <Search size={16} aria-hidden="true" />
            <input aria-label="Find a page" placeholder="Find a page…" value={pageSearch} onChange={event => setPageSearch(event.target.value)} onKeyDown={event => {
              if (event.key === "Escape") setPageSearch("");
            }} aria-controls={pageSearch.trim() ? "page-search-results" : undefined} aria-expanded={!!pageSearch.trim()} />
            {pageSearch.trim() && <div id="page-search-results" className="portal-search-results">
              {matches.length ? matches.map(item => <Link key={item.href} href={item.href} onClick={() => setPageSearch("")}><item.icon size={15} />{item.label}</Link>) : <p>No pages match “{pageSearch}”.</p>}
            </div>}
          </div>
          <Link href="/dashboard#attention" className="portal-alert-link" aria-label={alertsFailed ? "Review dashboard; alert counts unavailable" : `Review dashboard: ${pendingFarmers + pendingPod} pending records`}>
            <Bell size={19} />
            {!alertsFailed && pendingFarmers + pendingPod > 0 && <span />}
          </Link>
        </header>

        {/* Alert banner — pending farmers + PoDs */}
        {location !== "/dashboard" && alertParts.length > 0 && (
          <div className="bg-amber-50 border-b border-amber-200 text-amber-800 text-xs px-4 py-2 flex items-center gap-2 shrink-0">
            <Bell className="h-3.5 w-3.5 shrink-0 text-amber-600" />
            <span className="flex items-center gap-1.5 flex-wrap">
              {alertParts.reduce<React.ReactNode[]>((acc, node, i) => {
                if (i > 0) acc.push(<span key={`sep-${i}`} className="text-amber-400">·</span>);
                acc.push(node);
                return acc;
              }, [])}
            </span>
          </div>
        )}

        <main id="portal-main" tabIndex={-1} className="portal-content">
          {children}
        </main>
      </div>
    </div>
  );
}

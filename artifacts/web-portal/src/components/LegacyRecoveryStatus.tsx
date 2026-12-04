import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { listLegacyRecoveryStatus, type LegacyRecoveryRow } from "@/lib/db";
import { useAuth } from "@/hooks/use-auth";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { ChevronLeft, ChevronRight, RefreshCw, History, AlertCircle, Info, Smartphone } from "lucide-react";

const LIMIT = 20;
const SUPERVISOR_ROLES = new Set(["admin", "projectmanager"]);

export function isRecoverySupervisor(role?: string | null): boolean {
  return SUPERVISOR_ROLES.has((role ?? "").toLowerCase().replace(/[\s_-]/g, ""));
}

const STATUS_META: Record<LegacyRecoveryRow["status"], { label: string; cls: string }> = {
  approval_only: { label: "Approval only", cls: "bg-slate-100 text-slate-700 border-slate-200" },
  imported:      { label: "Imported on device", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  synced:        { label: "PoD synced", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
};

function fmt(d?: string | null) {
  if (!d) return "—";
  const t = new Date(d);
  return isNaN(t.getTime()) ? d : t.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function StatusPill({ status }: { status: LegacyRecoveryRow["status"] }) {
  const m = STATUS_META[status] ?? { label: String(status), cls: "bg-slate-50 text-slate-600 border-slate-200" };
  return <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold whitespace-nowrap ${m.cls}`}>{m.label}</span>;
}

function RecoveryRow({ row }: { row: LegacyRecoveryRow }) {
  return (
    <div className="p-3 space-y-2">
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-semibold">Audit #{row.auditId}</span>
            {row.index != null && <span className="text-[11px] text-muted-foreground">Record index {row.index}</span>}
            <StatusPill status={row.status} />
          </div>
          {row.recordSha256 && (
            <p className="text-[10px] font-mono text-muted-foreground truncate max-w-full" title={row.recordSha256}>SHA-256 {row.recordSha256}</p>
          )}
        </div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
        <div><p className="text-muted-foreground text-[10px] uppercase tracking-wide">Approved</p><p>{fmt(row.approvedAt)}</p></div>
        <div><p className="text-muted-foreground text-[10px] uppercase tracking-wide">Approver (user ID)</p><p>{row.verifiedByUserId ?? "—"}</p></div>
        <div><p className="text-muted-foreground text-[10px] uppercase tracking-wide">Owner</p><p>{row.ownerName ?? "—"}{row.ownerUserId != null ? <span className="text-muted-foreground"> (#{row.ownerUserId})</span> : null}</p></div>
        <div><p className="text-muted-foreground text-[10px] uppercase tracking-wide">Evidence</p><p className="break-words">{row.evidence || "—"}</p></div>
      </div>
      <div>
        <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Device acknowledgements ({row.imports?.length ?? 0})</p>
        {!row.imports?.length ? (
          <p className="text-xs text-muted-foreground">No device has acknowledged import yet. The device may be offline.</p>
        ) : (
          <div className="rounded-md border divide-y">
            {row.imports.map((imp, i) => (
              <div key={`${imp.device_id}-${i}`} className="grid grid-cols-1 sm:grid-cols-4 gap-1 px-2.5 py-1.5 text-xs">
                <span className="inline-flex items-center gap-1 font-mono truncate" title={imp.device_id}><Smartphone className="h-3 w-3 shrink-0" />{imp.device_id}</span>
                <span><span className="text-muted-foreground">Import acknowledged </span>{fmt(imp.imported_at)}</span>
                <span><span className="text-muted-foreground">Sync acknowledged </span>{imp.synced_at ? fmt(imp.synced_at) : "Pending acknowledgement"}</span>
                <span><span className="text-muted-foreground">PoD </span>{imp.pod_id != null ? `#${imp.pod_id}` : "—"}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function LegacyRecoveryStatus() {
  const { user } = useAuth();
  const allowed = isRecoverySupervisor(user?.role);
  const [page, setPage] = useState(1);
  const { data, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ["legacy-recovery-status", user?.id, page, LIMIT],
    queryFn: () => listLegacyRecoveryStatus(page, LIMIT),
    enabled: allowed,
    placeholderData: (prev) => prev,
  });
  if (!allowed) return null;

  const rows = data?.data ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / LIMIT));

  return (
    <Card>
      <CardContent className="p-0">
        <div className="flex items-center gap-2 px-4 py-3 border-b flex-wrap">
          <History className="h-4 w-4 text-green-700" />
          <span className="text-sm font-semibold">Legacy PoD Recovery Status</span>
          <span className="text-[11px] text-muted-foreground">{total} record{total !== 1 ? "s" : ""}</span>
          <Button size="sm" variant="outline" className="h-7 text-xs gap-1.5 ml-auto" disabled={isFetching} onClick={() => refetch()}>
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} /> Refresh
          </Button>
        </div>
        <div className="flex items-start gap-2 px-4 py-2.5 bg-muted/40 border-b text-[11px] text-muted-foreground">
          <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
          <p>
            Approval only: supervisor approved recovery, no device has acknowledged import. Imported on device: a device confirmed storing the record, but no PoD sync has been confirmed. PoD synced: the server confirmed a matching PoD submission. A missing acknowledgement may mean the device is offline. Times show when the server received acknowledgements. Sync is a submission only; it is not delivery verification or approval.
          </p>
        </div>
        {isLoading ? (
          <div className="p-4 space-y-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
        ) : isError ? (
          <div className="p-6 flex flex-col items-center gap-2 text-center">
            <AlertCircle className="h-5 w-5 text-red-600" />
            <p className="text-sm font-medium">Could not load recovery status</p>
            <p className="text-xs text-muted-foreground">{(error as Error)?.message}</p>
            <Button size="sm" variant="outline" onClick={() => refetch()}>Retry</Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="p-6 text-center">
            <p className="text-sm font-medium">No legacy recovery approvals</p>
            <p className="text-xs text-muted-foreground mt-0.5">Approved recovery records will appear here with their device acknowledgements.</p>
          </div>
        ) : (
          <div className={`divide-y ${isFetching ? "opacity-70" : ""}`}>
            {rows.map(r => <RecoveryRow key={String(r.auditId)} row={r} />)}
          </div>
        )}
        {total > LIMIT && (
          <div className="flex items-center justify-between px-4 py-2 border-t text-xs text-muted-foreground">
            <span>Page {page} of {totalPages}</span>
            <div className="flex gap-1">
              <Button aria-label="Previous recovery page" variant="ghost" size="icon" className="h-7 w-7" disabled={isFetching || page <= 1} onClick={() => setPage(p => p - 1)}><ChevronLeft className="h-3.5 w-3.5" /></Button>
              <Button aria-label="Next recovery page" variant="ghost" size="icon" className="h-7 w-7" disabled={isFetching || page >= totalPages} onClick={() => setPage(p => p + 1)}><ChevronRight className="h-3.5 w-3.5" /></Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

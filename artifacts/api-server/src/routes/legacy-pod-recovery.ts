import { Router } from "express";
import { createHash } from "node:crypto";
import { z } from "zod";
import { requireAuth, requireRoles, requireAnyAuth, requireRoleIfJwt } from "../lib/auth.js";
import { supa } from "../lib/supabase.js";

const router = Router();
// Recovery can attribute evidence to another user. Limit it to global supervisors,
// matching the operational user-directory permission, not dispatch assignees.
const supervisors = requireRoles("Admin", "ProjectManager");
const operationalRoles = ["FieldOfficer", "Admin", "ProjectManager", "DistrictCoordinator", "WarehouseManager"];
const requestSchema = z.object({
  index: z.number().int().nonnegative(),
  recordJson: z.string().min(2).max(80000),
  ownerUserId: z.number().int().positive(),
  evidence: z.string().trim().min(20).max(2000),
  confirmed: z.literal(true),
});

function validOriginal(recordJson: string): boolean {
  try {
    const original = JSON.parse(recordJson);
    const payload = original?.payload;
    return !!original && !Array.isArray(original) && !!payload && typeof payload === "object" && !Array.isArray(payload)
      && ["pending", "failed"].includes(original.status)
      && typeof original.createdAt === "string" && Number.isFinite(Date.parse(original.createdAt));
  } catch { return false; }
}

// Account access is distinct from delivery ownership and permission to submit.
// Both account flags and the audit commit in one server-only transaction.
router.post("/api/pod/legacy-recovery/reactivate", requireAuth, requireRoles("Admin"), async (req, res) => {
  const parsed = requestSchema.extend({
    reason: z.string().trim().min(20).max(2000),
    reactivationConfirmed: z.literal(true),
  }).strict().safeParse(req.body);
  if (!parsed.success || !validOriginal(parsed.data.recordJson)) {
    res.status(400).json({ error: "An intact unsynced original, ownership evidence, reactivation reason and both confirmations are required." });
    return;
  }
  const input = parsed.data;
  const { data, error } = await supa.rpc("reactivate_legacy_pod_owner", {
    p_actor_id: req.user!.userId, p_owner_id: input.ownerUserId,
    p_index: input.index, p_record_json: input.recordJson,
    p_evidence: input.evidence, p_reason: input.reason,
  });
  if (error) {
    const forbidden = /Forbidden/.test(error.message);
    const conflict = /Cannot reactivate|already active|Invalid recovery/.test(error.message);
    res.status(forbidden ? 403 : conflict ? 409 : 503).json({
      error: forbidden ? "Only an active Admin can approve account reactivation."
        : conflict ? error.message : "Reactivation unavailable. No new approval was returned; reload account status before retrying.",
    });
    return;
  }
  res.json(data); // Never issue a token or import approval for the owner.
});

router.post("/api/pod/legacy-recovery/acknowledge", requireAuth, async (req, res) => {
  const parsed = z.object({
    auditId: z.number().int().positive(),
    deviceId: z.string().regex(/^[A-Za-z0-9-]{16,100}$/),
    podId: z.number().int().positive().optional(),
  }).strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid recovery acknowledgement." }); return; }
  // Transaction validates original authorization, current actor, and the actual
  // persisted PoD. Client claims alone can never establish successful sync.
  const { data, error } = await supa.rpc("acknowledge_legacy_pod_recovery", {
    p_audit_id: parsed.data.auditId, p_device_id: parsed.data.deviceId,
    p_actor_id: req.user!.userId, p_pod_id: parsed.data.podId ?? null,
  });
  if (error) {
    const forbidden = /Forbidden/.test(error.message);
    const invalid = /not found|required before sync|does not match|already linked|Invalid device/.test(error.message);
    res.status(forbidden ? 403 : invalid ? 409 : 503).json({
      error: forbidden ? "Not authorized to acknowledge this recovery."
        : invalid ? error.message : "Recovery acknowledgement unavailable; saved receipt must be retried.",
    });
    return;
  }
  res.json(data);
});

router.get("/api/pod/legacy-recovery/status", requireAnyAuth,
  requireRoleIfJwt("Admin", "ProjectManager"), async (req, res) => {
    const parsed = z.object({
      page: z.coerce.number().int().min(1).max(100000).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    }).safeParse(req.query);
    if (!parsed.success) { res.status(400).json({ error: "Invalid recovery page." }); return; }
    const { page, limit } = parsed.data;
    const { data: approvals, error, count } = await supa.from("audit_logs")
      .select("id,created_at,user_id,metadata", { count: "exact" })
      .eq("action", "AUTHORIZE_LEGACY_RECOVERY").order("id", { ascending: false })
      .range((page - 1) * limit, page * limit - 1);
    if (error) { res.status(503).json({ error: "Recovery status unavailable." }); return; }
    const ids = (approvals ?? []).map(row => row.id);
    const imports = await supa.from("legacy_pod_recovery_imports")
      .select("audit_id,device_id,imported_at,synced_at,pod_id").in("audit_id", ids);
    if (imports.error) { res.status(503).json({ error: "Recovery acknowledgements unavailable." }); return; }
    res.json({ page, limit, total: count ?? 0, data: (approvals ?? []).map(row => {
      const meta = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata;
      const devices = (imports.data ?? []).filter(entry => String(entry.audit_id) === String(row.id));
      return {
        auditId: row.id, approvedAt: row.created_at, verifiedByUserId: row.user_id,
        ownerUserId: meta.ownerUserId, ownerName: meta.ownerName, evidence: meta.evidence,
        recordSha256: meta.recordSha256, index: meta.index,
        status: devices.some(entry => entry.pod_id !== null) ? "synced" : devices.length ? "imported" : "approval_only",
        imports: devices,
      };
    }) });
  });

router.get("/api/pod/legacy-recovery/officers", requireAuth, supervisors, async (req, res) => {
  const { data, error } = await supa.from("users").select("id,full_name,email,role,is_active")
    .in("role", operationalRoles).order("id");
  if (error) { res.status(503).json({ error: "Cannot verify officers. No recovery is available." }); return; }
  if (req.query.includeInactive === "true") {
    const { data: profiles, error: profileError } = await supa.from("profiles")
      .select("email,role,is_active").in("email", (data ?? []).map(user => user.email).filter(Boolean));
    if (profileError) { res.status(503).json({ error: "Cannot verify login profiles. No recovery is available." }); return; }
    res.json((data ?? []).map(user => {
      const matches = (profiles ?? []).filter(profile => profile.email === user.email);
      return {
        id: Number(user.id), fullName: String(user.full_name),
        isActive: (user.is_active === true || user.is_active === 1)
          && matches.length === 1 && matches[0].is_active === true && matches[0].role === user.role,
      };
    }));
    return;
  }
  res.json((data ?? []).filter(user => user.is_active === true || user.is_active === 1)
    .map(user => ({ id: Number(user.id), fullName: String(user.full_name) })));
});

router.post("/api/pod/legacy-recovery", requireAuth, supervisors, async (req, res) => {
  const parsed = requestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "A record, explicitly selected officer, verification evidence, and confirmation are required." });
    return;
  }
  const { index, recordJson, ownerUserId, evidence } = parsed.data;
  if (!validOriginal(recordJson)) {
    res.status(400).json({ error: "Malformed or already synced record. Original must remain preserved." }); return;
  }
  const { data: owner, error: ownerError } = await supa.from("users")
    .select("id,full_name,role,is_active").eq("id", ownerUserId).maybeSingle();
  if (ownerError) { res.status(503).json({ error: "Cannot verify the selected officer." }); return; }
  if (!owner || !(owner.is_active === true || owner.is_active === 1) || !operationalRoles.includes(owner.role)) {
    res.status(400).json({ error: "Select an active operational officer." }); return;
  }
  const verifiedAt = new Date().toISOString();
  const receipt = {
    ownerUserId, ownerName: String(owner.full_name), verifiedByUserId: req.user!.userId,
    verifiedAt, evidence, recordJson, index,
  };
  // Do NOT use the best-effort logAudit helper: an approval without a durable
  // server audit must never authorize import. This logs authorization, not sync.
  const { data: audit, error: auditError } = await supa.from("audit_logs").insert({
    user_id: req.user!.userId, username: req.user!.username,
    action: "AUTHORIZE_LEGACY_RECOVERY", module: "PoD",
    description: `Authorized recovery of older delivery for officer #${ownerUserId}; device import not yet confirmed`,
    entity_type: "legacy_pod", entity_id: null,
    ip_address: req.ip ?? null, user_agent: req.headers["user-agent"] ?? null,
    metadata: JSON.stringify({
      ...receipt, source: "@pod_queue", mediaOwnerUserId: ownerUserId,
      recordSha256: createHash("sha256").update(recordJson).digest("hex"),
    }),
  }).select("id").single();
  if (auditError || !audit || !Number.isSafeInteger(Number(audit.id)) || Number(audit.id) <= 0) {
    res.status(503).json({ error: "Approval could not be audited. Original preserved; retry when connected." }); return;
  }
  res.status(201).json({ ...receipt, auditId: Number(audit.id) });
});

export default router;

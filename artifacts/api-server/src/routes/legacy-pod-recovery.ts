import { Router } from "express";
import { createHash } from "node:crypto";
import { z } from "zod";
import { requireAuth, requireRoles } from "../lib/auth.js";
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

router.get("/api/pod/legacy-recovery/officers", requireAuth, supervisors, async (_req, res) => {
  const { data, error } = await supa.from("users").select("id,full_name,role,is_active")
    .in("role", operationalRoles).order("id");
  if (error) { res.status(503).json({ error: "Cannot verify officers. No recovery is available." }); return; }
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
  let original;
  try { original = JSON.parse(recordJson); } catch {
    res.status(400).json({ error: "Original record is not valid JSON." }); return;
  }
  const payload = original?.payload;
  if (!original || Array.isArray(original) || !payload || typeof payload !== "object" || Array.isArray(payload)
    || !["pending", "failed"].includes(original.status)
    || typeof original.createdAt !== "string" || !Number.isFinite(Date.parse(original.createdAt))) {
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

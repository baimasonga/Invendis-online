import type { Request } from "express";
import { supa } from "./supabase.js";
import { isDispatchInScope, type DispatchReadScope } from "./dispatch-scope.js";
import { resolveDispatchRequester } from "./dispatch-requester.js";

const DISPATCH_MANAGEMENT_ROLES = new Set(["admin", "projectmanager", "warehousemanager"]);

export type { DispatchReadScope } from "./dispatch-scope.js";

export async function getDispatchRequester(req: Request): Promise<{ role: string; userId: number | null; districtId: number | null }> {
  return resolveDispatchRequester(req, {
    async profile(id) {
      const { data } = await supa.from("profiles").select("role,district_id").eq("id", id).maybeSingle();
      return data;
    },
    async operationalUserId(email) {
      const { data } = await supa.from("users").select("id").eq("email", email).maybeSingle();
      return data?.id ?? null;
    },
  });
}

/** Resolve the dispatch records a request may read for either auth mechanism. */
export async function getDispatchReadScope(req: Request): Promise<DispatchReadScope> {
  const actor = await getDispatchRequester(req);
  if (DISPATCH_MANAGEMENT_ROLES.has(actor.role)) return { unrestricted: true };
  if (actor.role === "fieldofficer") {
    return actor.userId == null ? { unrestricted: false, fieldOfficerId: -1 } : { unrestricted: false, fieldOfficerId: actor.userId };
  }
  if (actor.districtId == null) return { unrestricted: false, campaignIds: [] };

  const { data } = await supa.from("campaigns").select("id").eq("district_id", actor.districtId);
  return { unrestricted: false, campaignIds: (data ?? []).map((campaign: any) => campaign.id) };
}

/** Check a loaded dispatch before any related or sensitive data is fetched. */
export async function canReadDispatch(req: Request, dispatch: { field_officer_id?: number | null; campaign_id?: number | null }): Promise<boolean> {
  const scope = await getDispatchReadScope(req);
  return isDispatchInScope(scope, dispatch);
}
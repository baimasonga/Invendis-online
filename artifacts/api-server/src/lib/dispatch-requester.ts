type RequestIdentity = {
  user?: { role: string; userId: number; districtId?: number | null };
  supabaseUser?: { id: string; email?: string; role?: string };
};
type Actor = { role: string; userId: number | null; districtId: number | null };
type Lookups = {
  profile(id: string): Promise<{ role: string; district_id: number | null } | null>;
  operationalUserId(email: string): Promise<number | null>;
};

/** Shared by GPS and dispatch access; a legacy user district is never authority. */
export async function resolveDispatchRequester(req: RequestIdentity, lookups: Lookups): Promise<Actor> {
  if (req.user) return {
    role: req.user.role.toLowerCase(), userId: req.user.userId, districtId: req.user.districtId ?? null,
  };
  if (!req.supabaseUser?.id) return { role: "", userId: null, districtId: null };
  const profile = await lookups.profile(req.supabaseUser.id);
  const role = (profile?.role ?? "").toLowerCase();
  const districtId = profile?.district_id ?? null;
  const userId = role === "fieldofficer" && req.supabaseUser.email
    ? await lookups.operationalUserId(req.supabaseUser.email) : null;
  return { role, userId, districtId };
}

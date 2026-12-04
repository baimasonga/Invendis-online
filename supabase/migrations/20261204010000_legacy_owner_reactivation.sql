-- A separate access decision, never an import/submission or impersonation grant.
CREATE OR REPLACE FUNCTION public.reactivate_legacy_pod_owner(
  p_actor_id integer, p_owner_id integer, p_index integer, p_record_json text,
  p_evidence text, p_reason text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  actor public.users%ROWTYPE;
  owner_account public.users%ROWTYPE;
  login_profile public.profiles%ROWTYPE;
  original jsonb;
  audit_id integer;
  before_user boolean;
  before_profile boolean;
BEGIN
  SELECT * INTO actor FROM public.users WHERE id = p_actor_id FOR UPDATE;
  IF NOT FOUND OR actor.is_active IS NOT TRUE OR actor.role IS DISTINCT FROM 'Admin' THEN
    RAISE EXCEPTION 'Forbidden account reactivation';
  END IF;
  IF p_actor_id = p_owner_id THEN RAISE EXCEPTION 'Forbidden self reactivation'; END IF;
  IF p_index IS NULL OR p_index < 0 OR p_record_json IS NULL OR length(p_record_json) > 80000
    OR length(btrim(COALESCE(p_evidence,''))) NOT BETWEEN 20 AND 2000
    OR length(btrim(COALESCE(p_reason,''))) NOT BETWEEN 20 AND 2000 THEN
    RAISE EXCEPTION 'Invalid recovery evidence or reason';
  END IF;
  original := p_record_json::jsonb;
  IF jsonb_typeof(original) IS DISTINCT FROM 'object'
    OR jsonb_typeof(original->'payload') IS DISTINCT FROM 'object'
    OR COALESCE(original->>'status','') NOT IN ('pending','failed')
    OR jsonb_typeof(original->'createdAt') IS DISTINCT FROM 'string'
    OR NOT isfinite((original->>'createdAt')::timestamptz) THEN
    RAISE EXCEPTION 'Invalid recovery original';
  END IF;
  SELECT * INTO owner_account FROM public.users WHERE id = p_owner_id FOR UPDATE;
  IF NOT FOUND OR COALESCE(owner_account.role,'') NOT IN
    ('FieldOfficer','Admin','ProjectManager','DistrictCoordinator','WarehouseManager')
    OR NULLIF(btrim(owner_account.email),'') IS NULL THEN
    RAISE EXCEPTION 'Cannot reactivate: original operational account is missing or ineligible. Preserve originals for account review.';
  END IF;
  -- Login resolves the integer user by exact email. Refuse ambiguous mappings,
  -- rather than creating/replacing an account or guessing a historical identity.
  IF (SELECT count(*) FROM public.users WHERE lower(email) = lower(owner_account.email)) <> 1
    OR (SELECT count(*) FROM public.profiles WHERE lower(email) = lower(owner_account.email)) <> 1 THEN
    RAISE EXCEPTION 'Cannot reactivate: account mapping is missing or ambiguous. Preserve originals for account review.';
  END IF;
  SELECT * INTO login_profile FROM public.profiles
    WHERE email = owner_account.email FOR UPDATE;
  IF NOT FOUND OR login_profile.role IS DISTINCT FROM owner_account.role
    OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = login_profile.id AND email = owner_account.email) THEN
    RAISE EXCEPTION 'Cannot reactivate: login identity or role does not match. Preserve originals for account review.';
  END IF;
  before_user := owner_account.is_active;
  before_profile := login_profile.is_active;
  IF before_user IS TRUE AND before_profile IS TRUE THEN
    RAISE EXCEPTION 'Account already active. Reload recovery and use normal approval.';
  END IF;
  UPDATE public.users SET is_active = true WHERE id = p_owner_id;
  UPDATE public.profiles SET is_active = true WHERE id = login_profile.id;
  INSERT INTO public.audit_logs(user_id,username,action,module,description,entity_type,entity_id,metadata)
    VALUES(p_actor_id,actor.username,'REACTIVATE_LEGACY_POD_OWNER','PoD',
      'Admin restored original officer account access; no import or sync authorized',
      'user',p_owner_id,jsonb_build_object(
        'ownerUserId',p_owner_id,'mediaOwnerUserId',p_owner_id,'profileId',login_profile.id,
        'verifiedByUserId',p_actor_id,'index',p_index,'recordJson',p_record_json,
        'recordSha256',encode(sha256(convert_to(p_record_json,'UTF8')),'hex'),
        'evidence',btrim(p_evidence),'reason',btrim(p_reason),'source','@pod_queue',
        'previousUserActive',before_user,'previousProfileActive',before_profile,
        'accessScope','normal_account_access','importAuthorized',false)::text)
    RETURNING id INTO audit_id;
  RETURN jsonb_build_object('auditId',audit_id,'ownerUserId',p_owner_id,
    'reactivatedByUserId',p_actor_id,'reactivatedAt',now(),'importAuthorized',false);
END;
$$;
REVOKE ALL ON FUNCTION public.reactivate_legacy_pod_owner(integer,integer,integer,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reactivate_legacy_pod_owner(integer,integer,integer,text,text,text)
  TO service_role;

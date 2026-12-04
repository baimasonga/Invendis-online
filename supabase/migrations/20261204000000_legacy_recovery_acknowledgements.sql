-- Authorization remains in audit_logs; only device acknowledgements enter this table.
CREATE TABLE IF NOT EXISTS public.legacy_pod_recovery_imports (
  audit_id integer NOT NULL REFERENCES public.audit_logs(id),
  device_id text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  synced_at timestamptz,
  pod_id integer REFERENCES public.pod(id),
  PRIMARY KEY (audit_id, device_id),
  CHECK ((synced_at IS NULL) = (pod_id IS NULL))
);
ALTER TABLE public.legacy_pod_recovery_imports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.legacy_pod_recovery_imports FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.legacy_pod_recovery_imports TO service_role;

CREATE OR REPLACE FUNCTION public.acknowledge_legacy_pod_recovery(
  p_audit_id integer, p_device_id text, p_actor_id integer, p_pod_id integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  approval public.audit_logs%ROWTYPE;
  actor public.users%ROWTYPE;
  receipt public.legacy_pod_recovery_imports%ROWTYPE;
  delivery public.pod%ROWTYPE;
  meta jsonb;
  original jsonb;
  event_action text;
BEGIN
  IF p_device_id IS NULL OR p_device_id !~ '^[A-Za-z0-9-]{16,100}$' THEN
    RAISE EXCEPTION 'Invalid device receipt identifier';
  END IF;
  SELECT * INTO actor FROM public.users WHERE id = p_actor_id;
  IF NOT FOUND OR COALESCE(actor.is_active::text, 'false') NOT IN ('true', '1')
    OR COALESCE(actor.role::text, '') NOT IN ('FieldOfficer','Admin','ProjectManager','DistrictCoordinator','WarehouseManager') THEN
    RAISE EXCEPTION 'Forbidden recovery acknowledgement';
  END IF;
  -- Serialize concurrent/lost-response retries, including the first insert.
  SELECT * INTO approval FROM public.audit_logs
    WHERE id = p_audit_id AND action = 'AUTHORIZE_LEGACY_RECOVERY' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Recovery approval not found'; END IF;
  meta := approval.metadata::jsonb;
  original := (meta->>'recordJson')::jsonb;
  IF p_actor_id <> (meta->>'ownerUserId')::integer AND NOT (
    p_pod_id IS NULL AND p_actor_id = approval.user_id
    AND actor.role IN ('Admin', 'ProjectManager')
  ) THEN RAISE EXCEPTION 'Forbidden recovery acknowledgement'; END IF;

  SELECT * INTO receipt FROM public.legacy_pod_recovery_imports
    WHERE audit_id = p_audit_id AND device_id = p_device_id;
  IF p_pod_id IS NOT NULL THEN
    IF receipt.audit_id IS NULL THEN RAISE EXCEPTION 'Import acknowledgement required before sync'; END IF;
    SELECT * INTO delivery FROM public.pod WHERE id = p_pod_id;
    IF NOT FOUND OR delivery.field_officer_id IS DISTINCT FROM (meta->>'ownerUserId')::integer
      OR delivery.dispatch_id IS DISTINCT FROM (original->'payload'->>'dispatchId')::integer
      OR delivery.farmer_id IS DISTINCT FROM (original->'payload'->>'farmerId')::integer
      OR delivery.submission_key IS DISTINCT FROM COALESCE(
        NULLIF(btrim(original->'payload'->>'submissionKey'), ''), 'legacy-recovery:' || p_audit_id)
    THEN RAISE EXCEPTION 'PoD does not match recovery approval'; END IF;
    IF receipt.pod_id IS NOT NULL AND receipt.pod_id <> p_pod_id THEN
      RAISE EXCEPTION 'Recovery already linked to another PoD';
    END IF;
    IF receipt.pod_id IS NULL THEN
      UPDATE public.legacy_pod_recovery_imports SET pod_id = p_pod_id, synced_at = now()
        WHERE audit_id = p_audit_id AND device_id = p_device_id RETURNING * INTO receipt;
      event_action := 'SYNC_LEGACY_RECOVERY';
    END IF;
  ELSIF receipt.audit_id IS NULL THEN
    INSERT INTO public.legacy_pod_recovery_imports(audit_id, device_id)
      VALUES (p_audit_id, p_device_id) RETURNING * INTO receipt;
    event_action := 'IMPORT_LEGACY_RECOVERY';
  END IF;
  IF event_action IS NOT NULL THEN
    INSERT INTO public.audit_logs(user_id, username, action, module, description, entity_type, entity_id, metadata)
    VALUES(p_actor_id, actor.username, event_action, 'PoD',
      CASE WHEN p_pod_id IS NULL THEN 'Device acknowledged durable recovery import; not a completed delivery'
        ELSE 'Recovered PoD submission confirmed; not delivery approval' END,
      'legacy_pod', p_audit_id, jsonb_build_object(
        'auditId', p_audit_id, 'deviceId', p_device_id, 'ownerUserId', meta->'ownerUserId',
        'recordSha256', meta->'recordSha256', 'podId', receipt.pod_id)::text);
  END IF;
  RETURN to_jsonb(receipt);
END;
$$;
REVOKE ALL ON FUNCTION public.acknowledge_legacy_pod_recovery(integer,text,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acknowledge_legacy_pod_recovery(integer,text,integer,integer) TO service_role;

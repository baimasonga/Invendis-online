-- Forward correction: keep applied migrations immutable.
BEGIN;

-- last_ping/last_latitude/last_longitude are now hardware-only fleet state.
-- Phone observations remain separately identified in gps_track.
ALTER TABLE public.vehicles ADD COLUMN IF NOT EXISTS last_hardware_ping timestamptz;
CREATE INDEX IF NOT EXISTS gps_track_hardware_vehicle_recorded_idx
  ON public.gps_track(vehicle_id, recorded_at DESC) WHERE source = 'hardware';
UPDATE public.vehicles v
SET last_hardware_ping = g.recorded_at,
    last_ping = g.recorded_at, last_latitude = g.latitude, last_longitude = g.longitude
FROM (
  SELECT DISTINCT ON (vehicle_id) vehicle_id, recorded_at, latitude, longitude
  FROM public.gps_track
  WHERE source = 'hardware' AND recorded_at <= now()
  ORDER BY vehicle_id, recorded_at DESC, id DESC
) g WHERE g.vehicle_id = v.id;
UPDATE public.vehicles SET last_ping = NULL, last_latitude = NULL, last_longitude = NULL
WHERE last_hardware_ping IS NULL;

CREATE OR REPLACE FUNCTION public.classify_linked_hardware_gps_track()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.source = 'hardware' OR (
    NEW.source = 'legacy' AND NEW.dispatch_id IS NULL AND NEW.accuracy IS NULL
    AND EXISTS (SELECT 1 FROM public.vehicles
                WHERE id = NEW.vehicle_id AND nullif(btrim(gps_device_id), '') IS NOT NULL)
  ) THEN
    IF NEW.recorded_at IS NULL OR NEW.recorded_at > now()
       OR NEW.latitude IS NULL OR NEW.longitude IS NULL
       OR NOT (NEW.latitude BETWEEN -90 AND 90 AND NEW.longitude BETWEEN -180 AND 180) THEN
      RAISE EXCEPTION 'invalid hardware position or timestamp' USING ERRCODE = '22023';
    END IF;
    -- Serialize poller/webhook retries per vehicle before checking duplicates.
    PERFORM pg_advisory_xact_lock(18427, NEW.vehicle_id);
    NEW.source := 'hardware';
    -- Always derive the active assignment; ignore caller-provided dispatch IDs.
    SELECT d.id INTO NEW.dispatch_id FROM public.dispatches d
    WHERE d.vehicle_id = NEW.vehicle_id AND d.status IN ('In Transit', 'Arrived')
      AND d.departed_at IS NOT NULL AND NEW.recorded_at >= d.departed_at
    ORDER BY d.departed_at DESC, d.id DESC LIMIT 1;
    IF EXISTS (SELECT 1 FROM public.gps_track g
               WHERE g.vehicle_id = NEW.vehicle_id AND g.source = 'hardware'
                 AND g.recorded_at = NEW.recorded_at
                 AND g.latitude = NEW.latitude AND g.longitude = NEW.longitude) THEN
      RETURN NULL;
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.classify_linked_hardware_gps_track() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.classify_linked_hardware_gps_track() TO service_role;

CREATE OR REPLACE FUNCTION public.update_hardware_fleet_position()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.source = 'hardware' AND NEW.recorded_at <= now() THEN
    UPDATE public.vehicles
    SET last_hardware_ping = NEW.recorded_at, last_ping = NEW.recorded_at,
        last_latitude = NEW.latitude, last_longitude = NEW.longitude
    WHERE id = NEW.vehicle_id
      AND (last_hardware_ping IS NULL OR last_hardware_ping < NEW.recorded_at);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.update_hardware_fleet_position() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_hardware_fleet_position() TO service_role;
DROP TRIGGER IF EXISTS update_hardware_fleet_position ON public.gps_track;
CREATE TRIGGER update_hardware_fleet_position AFTER INSERT ON public.gps_track
FOR EACH ROW EXECUTE FUNCTION public.update_hardware_fleet_position();

CREATE OR REPLACE FUNCTION public.record_hardware_arrival_evidence()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d record;
  v_radius integer;
  v_max_age double precision := 30;
  v_distance double precision;
  v_status text := 'Needs Review';
BEGIN
  IF NEW.source IS DISTINCT FROM 'hardware' OR NEW.dispatch_id IS NULL THEN RETURN NEW; END IF;
  SELECT dispatch.status, dispatch.departed_at, site.latitude, site.longitude,
         site.geofence_radius, vehicle.gps_device_id
  INTO d
  FROM public.dispatches dispatch
  JOIN public.campaigns campaign ON campaign.id = dispatch.campaign_id
  JOIN public.distribution_sites site ON site.id = campaign.distribution_site_id
  JOIN public.vehicles vehicle ON vehicle.id = dispatch.vehicle_id
  WHERE dispatch.id = NEW.dispatch_id AND dispatch.vehicle_id = NEW.vehicle_id
  FOR UPDATE OF dispatch;
  IF NOT FOUND OR d.status NOT IN ('In Transit', 'Arrived')
     OR d.departed_at IS NULL OR NEW.recorded_at < d.departed_at
     OR d.latitude IS NULL OR d.longitude IS NULL THEN RETURN NEW; END IF;
  v_radius := LEAST(20000, GREATEST(50, COALESCE(d.geofence_radius, 500)));
  SELECT COALESCE(max(value::double precision), 30) INTO v_max_age
  FROM public.system_settings
  WHERE key = 'pod_vehicle_gps_max_age_minutes' AND value ~ '^[0-9]+([.][0-9]+)?$';
  v_max_age := LEAST(1440, GREATEST(1, v_max_age));
  v_distance := 6371000 * 2 * asin(sqrt(LEAST(1, GREATEST(0,
    power(sin(radians(NEW.latitude - d.latitude) / 2), 2)
    + cos(radians(d.latitude)) * cos(radians(NEW.latitude))
    * power(sin(radians(NEW.longitude - d.longitude) / 2), 2)))));
  IF NEW.recorded_at <= now() AND NEW.recorded_at >= now() - make_interval(secs => v_max_age * 60)
     AND v_distance <= v_radius THEN v_status := 'GPS Verified'; END IF;
  INSERT INTO public.dispatch_arrival_evidence (
    evidence_key, dispatch_id, vehicle_id, source, verification_status,
    destination_latitude, destination_longitude, geofence_radius_m,
    fixes, fix_count, acceptable_fix_count, first_captured_at, last_captured_at,
    dwell_seconds, minimum_distance_m, best_accuracy_m, device_id
  ) VALUES (
    format('hardware-track:%s', NEW.id), NEW.dispatch_id, NEW.vehicle_id, 'hardware_tracker', v_status,
    d.latitude, d.longitude, v_radius,
    jsonb_build_array(jsonb_build_object('latitude', NEW.latitude, 'longitude', NEW.longitude,
      'accuracy', NEW.accuracy, 'capturedAt', NEW.recorded_at, 'source', 'hardware_tracker')),
    1, CASE WHEN v_status = 'GPS Verified' THEN 1 ELSE 0 END,
    NEW.recorded_at, NEW.recorded_at, 0, round(v_distance)::integer,
    CASE WHEN NEW.accuracy >= 0 THEN NEW.accuracy ELSE NULL END, d.gps_device_id
  ) ON CONFLICT (evidence_key) DO NOTHING;
  IF v_status = 'GPS Verified' AND d.status = 'In Transit' THEN
    UPDATE public.dispatches SET status = 'Arrived', arrived_at = NEW.recorded_at, updated_at = now()
    WHERE id = NEW.dispatch_id AND status = 'In Transit' AND arrived_at IS NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.record_hardware_arrival_evidence() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_hardware_arrival_evidence() TO service_role;

-- Correct misleading automatic labels; retain original evidence and approvals.
UPDATE public.pod p SET sync_verification_status = 'Needs Review'
WHERE p.beneficiary_verification_method IN ('offline_qr', 'offline_pin')
  AND p.sync_verification_status = 'Verified After Sync'
  AND NOT EXISTS (SELECT 1 FROM public.dispatch_arrival_evidence e
    WHERE e.id = p.arrival_evidence_id AND e.dispatch_id = p.dispatch_id
      AND e.source = 'hardware_tracker' AND e.verification_status = 'GPS Verified');

COMMIT;

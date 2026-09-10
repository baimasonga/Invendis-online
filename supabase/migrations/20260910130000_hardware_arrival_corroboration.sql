-- Make independent vehicle hardware tracking authoritative for dispatch arrival.
-- Mobile GNSS remains useful supporting evidence, but cannot transition a
-- dispatch to Arrived on its own.

BEGIN;

CREATE OR REPLACE FUNCTION public.record_hardware_arrival_evidence()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_dispatch_status text;
  v_site_lat double precision;
  v_site_lng double precision;
  v_geofence_radius double precision;
  v_device_id text;
  v_max_age_minutes double precision := 30;
  v_age_seconds integer;
  v_distance_m integer;
  v_haversine double precision;
  v_status text := 'Needs Review';
  v_acceptable_fix_count integer := 0;
  v_is_fresh boolean := false;
BEGIN
  IF NEW.source IS DISTINCT FROM 'hardware' OR NEW.dispatch_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT
    d.status,
    s.latitude,
    s.longitude,
    COALESCE(s.geofence_radius, 500),
    v.gps_device_id
  INTO
    v_dispatch_status,
    v_site_lat,
    v_site_lng,
    v_geofence_radius,
    v_device_id
  FROM public.dispatches d
  JOIN public.campaigns c ON c.id = d.campaign_id
  LEFT JOIN public.distribution_sites s ON s.id = c.distribution_site_id
  LEFT JOIN public.vehicles v ON v.id = NEW.vehicle_id
  WHERE d.id = NEW.dispatch_id
    AND d.vehicle_id = NEW.vehicle_id;

  -- Hardware evidence is authoritative only for a precise registered site.
  IF v_site_lat IS NULL OR v_site_lng IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(max(value::double precision), v_max_age_minutes)
  INTO v_max_age_minutes
  FROM public.system_settings
  WHERE key = 'pod_vehicle_gps_max_age_minutes'
    AND value ~ '^[0-9]+([.][0-9]+)?$';
  v_max_age_minutes := LEAST(1440, GREATEST(1, v_max_age_minutes));

  v_haversine :=
    power(sin(radians(NEW.latitude - v_site_lat) / 2), 2)
    + cos(radians(v_site_lat)) * cos(radians(NEW.latitude))
    * power(sin(radians(NEW.longitude - v_site_lng) / 2), 2);
  v_distance_m := round((
    6371000 * 2 * asin(sqrt(LEAST(1, GREATEST(0, v_haversine))))
  )::numeric)::integer;
  v_age_seconds := round(abs(extract(epoch FROM (now() - NEW.recorded_at))))::integer;
  v_is_fresh := NEW.recorded_at <= now() AND v_age_seconds <= v_max_age_minutes * 60;

  IF v_distance_m <= v_geofence_radius AND v_is_fresh THEN
    v_status := 'GPS Verified';
    v_acceptable_fix_count := 1;
  END IF;

  INSERT INTO public.dispatch_arrival_evidence (
    evidence_key,
    dispatch_id,
    vehicle_id,
    source,
    verification_status,
    destination_latitude,
    destination_longitude,
    geofence_radius_m,
    fixes,
    fix_count,
    acceptable_fix_count,
    first_captured_at,
    last_captured_at,
    dwell_seconds,
    minimum_distance_m,
    best_accuracy_m,
    device_id
  )
  VALUES (
    format('hardware-track:%s', NEW.id),
    NEW.dispatch_id,
    NEW.vehicle_id,
    'hardware_tracker',
    v_status,
    v_site_lat,
    v_site_lng,
    LEAST(20000, GREATEST(50, round(v_geofence_radius)::integer)),
    jsonb_build_array(jsonb_build_object(
      'latitude', NEW.latitude,
      'longitude', NEW.longitude,
      'accuracy', NEW.accuracy,
      'capturedAt', NEW.recorded_at,
      'source', 'hardware_tracker'
    )),
    1,
    v_acceptable_fix_count,
    NEW.recorded_at,
    NEW.recorded_at,
    0,
    v_distance_m,
    NEW.accuracy,
    v_device_id
  )
  ON CONFLICT (evidence_key) DO NOTHING;

  IF v_status = 'GPS Verified' AND v_dispatch_status = 'In Transit' THEN
    UPDATE public.dispatches
    SET status = 'Arrived',
        arrived_at = NEW.recorded_at,
        updated_at = now()
    WHERE id = NEW.dispatch_id
      AND status = 'In Transit'
      AND arrived_at IS NULL;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.record_hardware_arrival_evidence()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_hardware_arrival_evidence()
  TO service_role;

DROP TRIGGER IF EXISTS record_hardware_arrival_evidence ON public.gps_track;
CREATE TRIGGER record_hardware_arrival_evidence
AFTER INSERT ON public.gps_track
FOR EACH ROW EXECUTE FUNCTION public.record_hardware_arrival_evidence();

CREATE INDEX IF NOT EXISTS dispatch_arrival_evidence_hardware_verified_idx
  ON public.dispatch_arrival_evidence (dispatch_id, last_captured_at DESC)
  WHERE source = 'hardware_tracker' AND verification_status = 'GPS Verified';

COMMIT;
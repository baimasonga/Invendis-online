-- Execute real ingestion/arrival/PoD triggers after the full ordered chain.
\set ON_ERROR_STOP on
CREATE OR REPLACE FUNCTION pg_temp.expect(p_ok boolean, p_what text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAILED: %', p_what; END IF;
  RAISE NOTICE '  ok  %', p_what;
END $$;

BEGIN;
\i supabase/tests/10_fixtures.sql
SELECT public.transition_campaign_atomic(901, 'Submitted');
SELECT public.transition_campaign_atomic(901, 'Approved');
UPDATE vehicles SET gps_device_id='test-independent-tracker' WHERE id=901;
INSERT INTO dispatches(id,campaign_id,vehicle_id,driver_id,warehouse_id,field_officer_id,status,departed_at)
VALUES (991,901,901,901,901,903,'In Transit',now()-interval '2 hours');

INSERT INTO gps_track(vehicle_id,dispatch_id,latitude,longitude,source,recorded_at)
VALUES (901,991,8.5,-12.5,'mobile',now());
SELECT pg_temp.expect((SELECT status='In Transit' FROM dispatches WHERE id=991),
  'phone location alone cannot mark arrival');
SELECT pg_temp.expect((SELECT last_ping IS NULL AND last_hardware_ping IS NULL FROM vehicles WHERE id=901),
  'phone location cannot advance the hardware watermark or fleet position');

INSERT INTO gps_track(vehicle_id,latitude,longitude,source,recorded_at)
VALUES (901,8.5,-12.5,'hardware',now()-interval '1 hour');
SELECT pg_temp.expect((SELECT status='In Transit' FROM dispatches WHERE id=991),
  'stale hardware cannot mark arrival');
SELECT pg_temp.expect(EXISTS(SELECT 1 FROM dispatch_arrival_evidence
  WHERE dispatch_id=991 AND source='hardware_tracker' AND verification_status='Needs Review'),
  'stale hardware is retained as review evidence');

-- The old poller fell back to an entire district when the site was imprecise.
UPDATE distribution_sites SET latitude=NULL WHERE id=901;
INSERT INTO gps_track(vehicle_id,latitude,longitude,source,recorded_at)
VALUES (901,8.5,-12.5,'hardware',now()-interval '5 minutes');
SELECT pg_temp.expect((SELECT status='In Transit' FROM dispatches WHERE id=991),
  'missing precise site cannot become district-centroid arrival');
UPDATE distribution_sites SET latitude=8.5,geofence_radius=500 WHERE id=901;
INSERT INTO gps_track(vehicle_id,latitude,longitude,source,recorded_at)
VALUES (901,8.51,-12.5,'hardware',now()-interval '4 minutes');
SELECT pg_temp.expect((SELECT status='In Transit' FROM dispatches WHERE id=991),
  'fresh hardware outside the site geofence cannot mark arrival');

-- The supplied dispatch is ignored; only the server's active assignment wins.
INSERT INTO gps_track(vehicle_id,dispatch_id,latitude,longitude,source,recorded_at)
VALUES (901,NULL,8.5,-12.5,'hardware',now()-interval '3 minutes');
SELECT pg_temp.expect((SELECT status='Arrived' AND arrived_at=now()-interval '3 minutes' FROM dispatches WHERE id=991),
  'fresh in-zone independent hardware marks the assigned dispatch arrived');
SELECT pg_temp.expect(EXISTS(SELECT 1 FROM dispatch_arrival_evidence
  WHERE dispatch_id=991 AND source='hardware_tracker' AND verification_status='GPS Verified'),
  'authoritative arrival stores verified hardware evidence');
INSERT INTO gps_track(vehicle_id,dispatch_id,latitude,longitude,source,recorded_at)
VALUES (901,999999,8.5001,-12.5,'hardware',now()-interval '1 minute');
SELECT pg_temp.expect((SELECT dispatch_id=991 FROM gps_track
  WHERE vehicle_id=901 AND source='hardware' ORDER BY recorded_at DESC LIMIT 1),
  'post-arrival telemetry stays attached and ignores caller dispatch IDs');
SELECT pg_temp.expect((SELECT last_hardware_ping=now()-interval '1 minute'
  AND last_ping=last_hardware_ping FROM vehicles WHERE id=901),
  'delayed hardware is accepted even after a newer phone ping');

INSERT INTO gps_track(vehicle_id,latitude,longitude,source,recorded_at)
VALUES (901,8.5001,-12.5,'hardware',now()-interval '1 minute');
SELECT pg_temp.expect((SELECT count(*)=1 FROM gps_track
  WHERE vehicle_id=901 AND source='hardware' AND recorded_at=now()-interval '1 minute'),
  'poller and webhook retries do not duplicate hardware telemetry');
SELECT pg_temp.expect((SELECT arrived_at=now()-interval '3 minutes' FROM dispatches WHERE id=991),
  'retries and later fixes never rewrite the original arrival');

-- Even an older delayed out-of-zone point must not move the live map backwards.
INSERT INTO gps_track(vehicle_id,latitude,longitude,source,recorded_at)
VALUES (901,9,-12.5,'hardware',now()-interval '2 minutes');
SELECT pg_temp.expect((SELECT last_latitude=8.5001 FROM vehicles WHERE id=901),
  'out-of-order hardware does not regress the latest fleet position');

INSERT INTO pod(farmer_id,campaign_id,dispatch_id,status,farmer_latitude,farmer_longitude,gps_captured_at)
VALUES (901,901,991,'Pending',8.5001,-12.5,now());
SELECT pg_temp.expect((SELECT vehicle_gps_status='Matched' FROM pod WHERE dispatch_id=991 LIMIT 1),
  'a PoD captured after arrival still matches the live hardware tracker');

DO $$ BEGIN
  INSERT INTO gps_track(vehicle_id,latitude,longitude,source,recorded_at)
  VALUES (901,8.5,-12.5,'hardware',now()+interval '1 hour');
  RAISE EXCEPTION 'FAILED: future tracker timestamp was accepted';
EXCEPTION WHEN sqlstate '22023' THEN RAISE NOTICE '  ok  future hardware timestamps are refused'; END $$;

INSERT INTO gps_track(vehicle_id,latitude,longitude,source,recorded_at)
VALUES (901,8.5,-12.5,'hardware',now()-interval '3 hours');
SELECT pg_temp.expect((SELECT dispatch_id IS NULL FROM gps_track WHERE vehicle_id=901
  AND recorded_at=now()-interval '3 hours'),
  'points from before departure cannot be assigned to a later dispatch');
SELECT pg_temp.expect(NOT has_function_privilege('authenticated',
  'public.update_hardware_fleet_position()', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.record_hardware_arrival_evidence()', 'EXECUTE'),
  'hardware ingestion functions cannot be invoked by browser roles');
ROLLBACK;

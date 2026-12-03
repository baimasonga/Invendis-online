/**
 * GPS poller — Partner Console API (api.gps-trace.com, X-AccessToken).
 * Runs on a background interval; writes positions to gps_track + vehicles.
 * Arrival, dispatch linkage, and fleet position updates are owned by the
 * database hardware ingestion triggers, identically to webhook ingestion.
 *
 * Device IDs in the DB:
 *   "<number>"    → primary account  (GPS_TRACE_API_TOKEN)
 *   "t2-<number>" → secondary account (GPS_TRACE_API_TOKEN_2)
 */
import { supa } from "./supabase.js";
import { logger } from "./logger.js";
import { parseHardwareTimestamp } from "./gps-ingestion.js";

const API_BASE = "https://api.gps-trace.com";

const getToken  = () =>
  (process.env["GPS_TRACE_TOKEN"] || process.env["GPS_TRACE_API_TOKEN"] || process.env["GPSTRACE_TOKEN"] || "").trim();

const getToken2 = () =>
  (process.env["GPS_TRACE_API_TOKEN_2"] || "").trim();

/** Pick the right token + numeric unit ID for a stored deviceId. */
function resolveDevice(deviceId: string): { token: string; unitId: string } {
  if (deviceId.startsWith("t2-")) {
    return { token: getToken2(), unitId: deviceId.slice(3) };
  }
  return { token: getToken(), unitId: deviceId };
}

async function apiGet(token: string, path: string): Promise<any> {
  const resp = await fetch(`${API_BASE}${path}`, {
    headers: { "X-AccessToken": token, Accept: "application/json" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(`GPS-Trace API ${resp.status}: ${body.slice(0, 200)}`);
  }
  return resp.json();
}

interface Telemetry {
  "position.latitude"?:  { ts: number; value: number };
  "position.longitude"?: { ts: number; value: number };
  "position.speed"?:     { ts: number; value: number };
  "position.direction"?: { ts: number; value: number };
}

export async function syncAllVehicles(options: { strict?: boolean } = {}): Promise<{ synced: number; skipped: number; source: string }> {
  const t1 = getToken();
  const t2 = getToken2();
  if (!t1 && !t2) return { synced: 0, skipped: 0, source: "no-token" };

  const { data: vehicles, error } = await supa
    .from("vehicles")
    .select("id, gps_device_id")
    .not("gps_device_id", "is", null)
    .neq("gps_device_id", "");

  if (error) {
    if (options.strict) throw new Error(`GPS vehicle lookup failed: ${error.message}`);
    logger.error({ err: error.message }, "GPS sync: failed to fetch vehicles");
    return { synced: 0, skipped: 0, source: "error" };
  }

  const vList = (vehicles ?? []) as { id: number; gps_device_id: string }[];
  if (!vList.length) return { synced: 0, skipped: 0, source: "none" };

  const deviceMap = new Map<string, typeof vList[number]>();
  for (const v of vList) deviceMap.set(v.gps_device_id, v);

  const deviceIds = [...deviceMap.keys()];
  const telemetries = await Promise.allSettled(
    deviceIds.map(deviceId => {
      const { token, unitId } = resolveDevice(deviceId);
      if (!token) return Promise.reject(new Error("no token for device"));
      return apiGet(token, `/provider/units/${unitId}/telemetry`) as Promise<Telemetry>;
    })
  );

  let synced = 0;
  let skipped = 0;

  for (let i = 0; i < deviceIds.length; i++) {
    const vehicle = deviceMap.get(deviceIds[i])!;
    const result = telemetries[i];

    if (result.status === "rejected") {
      if (options.strict) throw new Error("GPS tracker telemetry could not be retrieved");
      skipped++; continue;
    }

    const tel = result.value;
    const lat = tel["position.latitude"]?.value  ?? null;
    const lng = tel["position.longitude"]?.value ?? null;
    const ts  = tel["position.latitude"]?.ts     ?? null;

    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat! < -90 || lat! > 90 || lng! < -180 || lng! > 180) {
      if (options.strict) throw new Error("GPS tracker returned invalid coordinates");
      skipped++; continue;
    }

    const recordedAt = parseHardwareTimestamp(ts);
    if (!recordedAt) {
      if (options.strict) throw new Error("GPS tracker timestamp is missing, invalid, or in the future");
      skipped++; continue;
    }
    // Never use vehicles.last_ping: older app versions wrote phone time there.
    // Query hardware history so rollout cannot inherit a contaminated watermark.
    const { data: previous, error: watermarkError } = await supa.from("gps_track")
      .select("recorded_at").eq("vehicle_id", vehicle.id).eq("source", "hardware")
      .lte("recorded_at", new Date().toISOString())
      .order("recorded_at", { ascending: false }).limit(1).maybeSingle();
    if (watermarkError) {
      if (options.strict) throw new Error(`GPS hardware watermark lookup failed: ${watermarkError.message}`);
      logger.warn({ vehicleId: vehicle.id, err: watermarkError.message }, "GPS poller: hardware watermark lookup failed");
      skipped++; continue;
    }
    if (previous?.recorded_at && Date.parse(recordedAt) <= Date.parse(previous.recorded_at)) { skipped++; continue; }

    const { error: insertErr } = await supa.from("gps_track").insert({
      vehicle_id:  vehicle.id,
      dispatch_id: null,
      latitude:    lat,
      longitude:   lng,
      speed:       tel["position.speed"]?.value     ?? null,
      heading:     tel["position.direction"]?.value ?? null,
      accuracy:    null,
      source:      "hardware",
      recorded_at: recordedAt,
    });

    if (insertErr) {
      if (options.strict) throw new Error(`GPS position could not be saved: ${insertErr.message}`);
      logger.warn({ vehicleId: vehicle.id, err: insertErr.message }, "GPS poller: gps_track insert error");
      skipped++;
      continue;
    }

    synced++;
  }

  logger.info({ synced, skipped, source: "gpstrace-partner" }, "GPS sync complete");
  return { synced, skipped, source: "gpstrace-partner" };
}

let _pollTimer: ReturnType<typeof setInterval> | null = null;

export function startGpsPoller(intervalMs = 30_000): void {
  if (_pollTimer) return;
  logger.info({ intervalMs }, "Starting GPS poller (Partner Console API)");
  _pollTimer = setInterval(async () => {
    try { await syncAllVehicles(); }
    catch (err: any) { logger.warn({ err: err.message }, "GPS poller error"); }
  }, intervalMs);
  // Run immediately on startup
  syncAllVehicles().catch((err: any) =>
    logger.warn({ err: err.message }, "GPS initial sync error")
  );
}

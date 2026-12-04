import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useQuery } from "@tanstack/react-query";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useEffect, useRef } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBadge } from "@/components/StatusBadge";
import { EmptyState } from "@/components/EmptyState";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { getDispatch, getOfflineDispatchPack, listPoDs, pingGps, submitArrivalEvidence, farmerDisplayName } from "@/lib/api";
import { appendArrivalFix, clearArrivalCapture, isLocalArrivalConfirmed, loadArrivalCapture, loadOfflinePack, sha256, summarizeOfflineCredentials, type OfflineDispatchPack } from "@/lib/offline-delivery";

// ── GPS helper ────────────────────────────────────────────────────────────────

async function getCurrentLocation(): Promise<{ latitude: number; longitude: number; accuracy?: number | null; altitude?: number | null; speed?: number | null; heading?: number | null; capturedAt: string } | null> {
  if (Platform.OS === "web") {
    return new Promise((resolve) => {
      if (!navigator.geolocation) { resolve(null); return; }
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy, altitude: p.coords.altitude, speed: p.coords.speed, heading: p.coords.heading, capturedAt: new Date(p.timestamp || Date.now()).toISOString() }),
        () => resolve(null),
        { timeout: 8000 }
      );
    });
  }
  try {
    const Location = require("expo-location");
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== "granted") return null;
    const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    return { latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: pos.coords.accuracy, altitude: pos.coords.altitude, speed: pos.coords.speed, heading: pos.coords.heading, capturedAt: new Date(pos.timestamp || Date.now()).toISOString() };
  } catch {
    return null;
  }
}

// ── GPS status mini-badge ─────────────────────────────────────────────────────

function GpsStatusPill({ status }: { status: string | null | undefined }) {
  const colors = useColors();
  if (!status || status === "Pending") return null;
  const map: Record<string, { color: string; label: string; icon: keyof typeof Feather.glyphMap }> = {
    Verified:   { color: colors.success,         label: "GPS ✓",  icon: "map-pin"       },
    Mismatch:   { color: colors.warning,          label: "GPS ⚠",  icon: "alert-triangle" },
    NoLocation: { color: colors.mutedForeground,  label: "No GPS", icon: "wifi-off"      },
  };
  const cfg = map[status] ?? { color: colors.mutedForeground, label: status, icon: "map-pin" as const };
  return (
    <View style={[pill.wrap, { backgroundColor: cfg.color + "20", borderRadius: 4 }]}>
      <Feather name={cfg.icon} size={9} color={cfg.color} />
      <Text style={[pill.text, { color: cfg.color }]}>{cfg.label}</Text>
    </View>
  );
}

const pill = StyleSheet.create({
  wrap: { flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 6, paddingVertical: 2 },
  text: { fontSize: 9, fontFamily: "Inter_600SemiBold" },
});

// ── Main Screen ───────────────────────────────────────────────────────────────

export default function DistributionDetailScreen() {
  const { id, section } = useLocalSearchParams<{ id: string; section?: string }>();
  const scrollRef = useRef<ScrollView>(null);
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { token } = useAuth();
  const router = useRouter();
  const dispatchId = Number(id);

  const hasArrivedRef = useRef(false);
  const pingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [gpsUnavailable, setGpsUnavailable] = React.useState(false);
  const [localArrivalReady, setLocalArrivalReady] = React.useState(false);
  const [cachedPack, setCachedPack] = React.useState<OfflineDispatchPack | null>(null);
  const [credentialNow, setCredentialNow] = React.useState(Date.now);

  const dispatchQ = useQuery({
    queryKey: ["dispatch", dispatchId],
    queryFn: () => getDispatch(token!, dispatchId),
    networkMode: "always",
    enabled: !!token && !!dispatchId,
  });

  const podsQ = useQuery({
    queryKey: ["pods", dispatchId],
    queryFn: () => listPoDs(token!, { dispatchId: String(dispatchId), limit: "50" }),
    enabled: !!token && !!dispatchId,
  });

  const dispatch = dispatchQ.data;
  const pods = podsQ.data?.data ?? [];
  const bottomPad = Platform.OS === "web" ? 34 : insets.bottom;

  const offlinePackQ = useQuery({
    queryKey: ["offline-pack", dispatchId, token ? sha256(token) : null],
    queryFn: () => getOfflineDispatchPack(token!, dispatchId),
    networkMode: "always",
    enabled: !!token && !!dispatchId,
    retry: false,
  });
  const savedPack = offlinePackQ.data ?? (cachedPack?.dispatchId === dispatchId ? cachedPack : null);
  const credentialStatus = savedPack ? summarizeOfflineCredentials(savedPack, credentialNow) : null;
  const packWarning = !credentialStatus || credentialStatus.assigned === null
    || credentialStatus.covered === 0 || !!credentialStatus.missing || credentialStatus.expiresSoon;
  const packColor = packWarning ? colors.warning : colors.success;

  // Recalculate at the next expiry (including while this screen stays open),
  // and on return from background/navigation. Readiness is never a saved flag.
  useEffect(() => {
    const delay = credentialStatus?.nextExpiry
      ? Math.max(1, Math.min(60_000, credentialStatus.nextExpiry - Date.now()))
      : 60_000;
    const timer = setTimeout(() => setCredentialNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [credentialNow, credentialStatus?.nextExpiry]);
  useFocusEffect(useCallback(() => { setCredentialNow(Date.now()); }, []));
  useEffect(() => {
    const subscription = AppState.addEventListener("change", state => {
      if (state === "active") setCredentialNow(Date.now());
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!token || !dispatchId) return;
    let active = true;
    setCachedPack(null);
    setLocalArrivalReady(false);
    Promise.all([loadOfflinePack(dispatchId), loadArrivalCapture(dispatchId)])
      .then(([pack, capture]) => {
        if (!active) return;
        setCachedPack(pack);
        if (pack && capture) setLocalArrivalReady(isLocalArrivalConfirmed(pack, capture));
      })
      .catch(() => {});
    return () => { active = false; };
  }, [token, dispatchId]);

  // ── GPS ping logic ──────────────────────────────────────────────────────────
  const doPing = useCallback(async () => {
    const statusOk = dispatch?.status === "In Transit" || dispatch?.status === "InTransit";
    if (!token || !dispatch?.vehicleId || !statusOk || hasArrivedRef.current) return;
    const location = await getCurrentLocation();
    if (!location) {
      setGpsUnavailable(true);
      return;
    }
    setGpsUnavailable(false);
    const capture = await appendArrivalFix(dispatch.id, location);
    const offlinePack = await loadOfflinePack(dispatch.id);
    if (offlinePack && isLocalArrivalConfirmed(offlinePack, capture)) setLocalArrivalReady(true);
    try {
      const result = await pingGps(token, dispatch.vehicleId, location.latitude, location.longitude, {
        dispatchId: dispatch.id,
        accuracy: location.accuracy ?? undefined,
      });
      if (capture.fixes.length >= 3) {
        const evidence = await submitArrivalEvidence(token, dispatch.id, capture);
        if (evidence.verificationStatus === "GPS Verified") await clearArrivalCapture(dispatch.id);
      }
      if (result.arrivalStatus === "arrived" && !hasArrivedRef.current) {
        hasArrivedRef.current = true;
        // Stop pinging immediately — no need to keep the interval alive
        if (pingIntervalRef.current) {
          clearInterval(pingIntervalRef.current);
          pingIntervalRef.current = null;
        }
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        Alert.alert(
          "Arrived at Destination! 🎯",
          "The vehicle has entered the delivery zone. This dispatch has been marked as Arrived.",
          [{ text: "OK", onPress: () => dispatchQ.refetch() }]
        );
      }
    } catch {
      // ping is best-effort — silent fail
    }
  }, [token, dispatch]);

  useEffect(() => {
    const inTransit = dispatch?.status === "In Transit" || dispatch?.status === "InTransit";
    if (!inTransit || !dispatch?.vehicleId) return;
    hasArrivedRef.current = false;
    doPing(); // immediate first ping
    pingIntervalRef.current = setInterval(doPing, 120_000); // every 2 min
    return () => {
      if (pingIntervalRef.current) clearInterval(pingIntervalRef.current);
    };
  }, [dispatch?.status, dispatch?.vehicleId, doPing]);

  // ── Loading / error states ──────────────────────────────────────────────────
  if (dispatchQ.isLoading) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  if (!dispatch) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <EmptyState icon="alert-circle" title="Dispatch not found" />
      </View>
    );
  }

  const isInTransit = dispatch.status === "In Transit" || dispatch.status === "InTransit";
  const isArrived   = dispatch.status === "Arrived" || !!dispatch.arrivedAt;
  const canRecordDelivery = isArrived || localArrivalReady;

  return (
    <ScrollView
      ref={scrollRef}
      style={[styles.root, { backgroundColor: colors.background }]}
      contentContainerStyle={[styles.content, { paddingBottom: bottomPad + 120 }]}
      refreshControl={
        <RefreshControl
          refreshing={dispatchQ.isLoading}
          onRefresh={() => { dispatchQ.refetch(); podsQ.refetch(); offlinePackQ.refetch(); }}
          tintColor={colors.primary}
        />
      }
    >
      {/* Dispatch info card */}
      <View style={[styles.infoCard, { backgroundColor: colors.primary }]}>
        <View style={styles.infoRow}>
          <Text style={styles.manifestLabel}>Manifest</Text>
          <StatusBadge status={dispatch.status} />
        </View>
        <Text style={styles.manifestCode}>{dispatch.manifestCode}</Text>
        {dispatch.destinationDistrict ? (
          <View style={styles.districtBadgeRow}>
            <Feather name="map-pin" size={11} color="rgba(255,255,255,0.85)" />
            <View style={styles.districtBadge}>
              <Text style={styles.districtBadgeText} numberOfLines={1}>
                {dispatch.destinationDistrict}
              </Text>
            </View>
          </View>
        ) : null}
        {dispatch.destinationCommunity ? (
          <View style={styles.communityRow}>
            <Feather name="home" size={10} color="rgba(255,255,255,0.6)" />
            <Text style={styles.communityText} numberOfLines={1}>
              {dispatch.destinationCommunity}
            </Text>
          </View>
        ) : null}
        <View style={styles.metaRow}>
          <View style={styles.metaItem}>
            <Feather name="package" size={13} color="rgba(255,255,255,0.7)" />
            <Text style={styles.metaText}>{dispatch.totalPackages ?? 0} packages</Text>
          </View>
          {dispatch.departedAt && (
            <View style={styles.metaItem}>
              <Feather name="clock" size={13} color="rgba(255,255,255,0.7)" />
              <Text style={styles.metaText}>{new Date(dispatch.departedAt).toLocaleDateString()}</Text>
            </View>
          )}
          {dispatch.arrivedAt && (
            <View style={styles.metaItem}>
              <Feather name="check-circle" size={13} color="rgba(255,255,255,0.9)" />
              <Text style={[styles.metaText, { color: "rgba(255,255,255,0.95)", fontFamily: "Inter_600SemiBold" }]}>
                Arrived {new Date(dispatch.arrivedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </Text>
            </View>
          )}
        </View>
      </View>

      <View
        onLayout={event => {
          if (section === "offline") {
            const y = event.nativeEvent.layout.y;
            requestAnimationFrame(() => scrollRef.current?.scrollTo({ y, animated: true }));
          }
        }}
        style={[styles.offlineCard, { borderColor: packColor + "60", backgroundColor: packColor + "10" }]}
      >
        <Text style={[styles.arrivedTitle, { color: packColor }]}>Offline verification before departure</Text>
        {savedPack && credentialStatus ? (
          <>
            <Text style={{ color: colors.foreground }}>
              Manifest and verification pack saved. Downloaded {new Date(savedPack.generatedAt).toLocaleString()}.
            </Text>
            <Text style={{ color: packColor }}>
              {credentialStatus.assigned === null
                ? `${credentialStatus.covered} beneficiaries have usable credentials; assigned coverage is unknown. Download an updated pack.`
                : `${credentialStatus.covered} of ${credentialStatus.assigned} assigned beneficiaries have usable offline credentials.`}
            </Text>
            {credentialStatus.assigned === 0 ? (
              <Text style={{ color: packColor }}>No beneficiaries are currently assigned for delivery.</Text>
            ) : credentialStatus.covered === 0 ? (
              <Text style={{ color: colors.warning }}>Warning: this pack has no usable credentials for assigned beneficiaries. Offline verification is unavailable. Refresh before departure; if still empty, ask a manager to issue new credentials.</Text>
            ) : credentialStatus.missing ? (
              <Text style={{ color: colors.warning }}>{credentialStatus.missing} beneficiaries cannot be verified offline. Refresh before departure or ask a manager to issue credentials.</Text>
            ) : null}
            {credentialStatus.nextExpiry !== null ? (
              <Text style={{ color: packColor }}>
                Next credential expiry: {new Date(credentialStatus.nextExpiry).toLocaleString()}.
                {credentialStatus.expiresSoon ? " Warning: expires within 24 hours. Refresh before departure; a manager must renew expiring credentials." : ""}
              </Text>
            ) : null}
            {credentialStatus.lastExpiredAt !== null ? (
              <Text style={{ color: colors.warning }}>
                {credentialStatus.expiredCredentials} credentials expired. Most recent expiry: {new Date(credentialStatus.lastExpiredAt).toLocaleString()}.
              </Text>
            ) : null}
            <Text style={{ color: colors.mutedForeground }}>Expired credentials cannot be used. Downloading a pack does not extend credential validity.</Text>
          </>
        ) : (
          <Text style={{ color: colors.warning }}>Connect before departure to download the manifest and offline verification credentials.</Text>
        )}
        {offlinePackQ.isError ? (
          <Text accessibilityRole="alert" style={{ color: colors.destructive }}>
            Download failed: {offlinePackQ.error instanceof Error ? offlinePackQ.error.message : "Unable to save the offline pack."}
            {savedPack ? " The previously saved pack is still shown; it was not refreshed." : " No offline pack was saved."}
          </Text>
        ) : null}
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityState={{ disabled: offlinePackQ.isFetching, busy: offlinePackQ.isFetching }}
          disabled={offlinePackQ.isFetching}
          onPress={() => { setCredentialNow(Date.now()); offlinePackQ.refetch(); }}
          style={[styles.offlineButton, { backgroundColor: colors.primary, opacity: offlinePackQ.isFetching ? 0.6 : 1 }]}
        >
          {offlinePackQ.isFetching ? <ActivityIndicator size="small" color="#fff" /> : <Feather name="download-cloud" size={16} color="#fff" />}
          <Text style={styles.recordBtnText}>{offlinePackQ.isFetching ? "Downloading…" : savedPack ? "Refresh offline pack" : "Download offline pack"}</Text>
        </TouchableOpacity>
      </View>
      {/* Arrival banner */}
      {isArrived && (
        <View style={[styles.arrivedBanner, { backgroundColor: colors.success + "18", borderColor: colors.success + "40" }]}>
          <View style={[styles.arrivedIcon, { backgroundColor: colors.success + "25" }]}>
            <Feather name="check-circle" size={20} color={colors.success} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.arrivedTitle, { color: colors.success }]}>Destination Reached</Text>
            <Text style={[styles.arrivedSub, { color: colors.success }]}>
              Vehicle confirmed within the delivery zone.
              {dispatch.arrivedAt ? ` Arrived ${new Date(dispatch.arrivedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.` : ""}
            </Text>
          </View>
        </View>
      )}
      {!isArrived && localArrivalReady && (
        <View style={[styles.arrivedBanner, { backgroundColor: colors.warning + "18", borderColor: colors.warning + "40" }]}>
          <View style={[styles.arrivedIcon, { backgroundColor: colors.warning + "25" }]}>
            <Feather name="download-cloud" size={20} color={colors.warning} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.arrivedTitle, { color: colors.warning }]}>Arrival captured offline</Text>
            <Text style={[styles.arrivedSub, { color: colors.warning }]}>Three accurate GNSS fixes and the required dwell time were recorded. Server verification will occur when coverage returns.</Text>
          </View>
        </View>
      )}

      {/* No vehicle assigned — GPS cannot track. Surface it instead of failing silently:
          Excel-imported manifests can be created without a vehicle. */}
      {isInTransit && !isArrived && !dispatch.vehicleId && (
        <View style={[
          styles.gpsBanner,
          { backgroundColor: colors.warning + "14", borderColor: colors.warning + "30" },
        ]}>
          <View style={[styles.gpsIconWrap, { backgroundColor: colors.warning + "20" }]}>
            <Feather name="truck" size={16} color={colors.warning} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.gpsBannerTitle, { color: colors.warning }]}>No Vehicle Assigned</Text>
            <Text style={[styles.gpsBannerSub, { color: colors.warning }]}>
              GPS tracking and arrival detection are off. Assign a vehicle to this manifest to enable them.
            </Text>
          </View>
          <View style={[styles.gpsDot, { backgroundColor: colors.warning }]} />
        </View>
      )}

      {/* Active GPS tracking banner */}
      {isInTransit && !isArrived && dispatch.vehicleId && (
        <View style={[
          styles.gpsBanner,
          gpsUnavailable
            ? { backgroundColor: colors.warning + "14", borderColor: colors.warning + "30" }
            : { backgroundColor: colors.info + "14", borderColor: colors.info + "30" },
        ]}>
          <View style={[styles.gpsIconWrap, { backgroundColor: (gpsUnavailable ? colors.warning : colors.info) + "20" }]}>
            <Feather name={gpsUnavailable ? "alert-triangle" : "navigation"} size={16} color={gpsUnavailable ? colors.warning : colors.info} />
          </View>
          <View style={{ flex: 1 }}>
            {gpsUnavailable ? (
              <>
                <Text style={[styles.gpsBannerTitle, { color: colors.warning }]}>Location Access Unavailable</Text>
                <Text style={[styles.gpsBannerSub, { color: colors.warning }]}>Enable location permissions for arrival detection</Text>
              </>
            ) : (
              <>
                <Text style={[styles.gpsBannerTitle, { color: colors.info }]}>GPS Tracking Active</Text>
                <Text style={[styles.gpsBannerSub, { color: colors.info }]}>Pinging every 2 min · Arrival auto-detected</Text>
              </>
            )}
          </View>
          <View style={[styles.gpsDot, { backgroundColor: gpsUnavailable ? colors.warning : colors.info }]} />
        </View>
      )}

      {/* Items loaded */}
      {dispatch.items && dispatch.items.length > 0 && (
        <View>
          <Text style={[styles.sectionTitle, { color: colors.foreground }]}>Items on Manifest</Text>
          {dispatch.items.map((item) => (
            <View key={item.id} style={[styles.itemRow, { backgroundColor: colors.card, borderColor: colors.border, borderRadius: colors.radius }]}>
              <View style={[styles.itemIcon, { backgroundColor: colors.muted }]}>
                <Feather name="box" size={16} color={colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.itemName, { color: colors.foreground }]}>{item.inputItemName ?? `Item #${item.inputItemId}`}</Text>
                <Text style={[styles.itemQty, { color: colors.mutedForeground }]}>
                  {item.quantityLoaded ?? 0} {item.unit ?? "units"} loaded
                  {item.quantityDelivered ? ` · ${item.quantityDelivered} delivered` : ""}
                </Text>
              </View>
            </View>
          ))}
        </View>
      )}

      {/* Record Delivery button */}
      {canRecordDelivery ? <TouchableOpacity
        style={[styles.recordBtn, { backgroundColor: colors.primary, borderRadius: colors.radius }]}
        onPress={() => router.push(`/scan-farmer?dispatchId=${dispatchId}`)}
        activeOpacity={0.85}
      >
        <Feather name="camera" size={18} color="#fff" />
        <Text style={styles.recordBtnText}>Record Delivery</Text>
      </TouchableOpacity> : <View style={[styles.recordBtn, { backgroundColor: colors.muted, borderRadius: colors.radius }]}>
        <Feather name="lock" size={18} color={colors.mutedForeground} />
        <Text style={[styles.recordBtnText, { color: colors.mutedForeground }]}>
          {isInTransit ? "Remain in the delivery zone while arrival is verified" : `Delivery unavailable in ${dispatch.status}`}
        </Text>
      </View>}

      {/* PoDs summary */}
      <View>
        <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
          PoD Records ({pods.length})
        </Text>
        {podsQ.isLoading ? (
          <ActivityIndicator color={colors.primary} />
        ) : pods.length === 0 ? (
          <View style={[styles.emptyPods, { backgroundColor: colors.muted, borderRadius: colors.radius }]}>
            <Feather name="clipboard" size={24} color={colors.mutedForeground} style={{ opacity: 0.4 }} />
            <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>No PoDs recorded yet</Text>
          </View>
        ) : (
          pods.slice(0, 20).map((pod) => (
            <View key={pod.id} style={[styles.podRow, { backgroundColor: colors.card, borderColor: colors.border, borderRadius: colors.radius }]}>
              <View style={[styles.podIconWrap, { backgroundColor: colors.primary + "14" }]}>
                <Feather name="check-square" size={14} color={colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.podCode, { color: colors.primary }]}>{pod.podCode}</Text>
                <Text style={[styles.podMeta, { color: colors.mutedForeground }]}>
                  {pod.farmerFirstName != null || pod.farmerBeneficiaryType != null
                    ? farmerDisplayName({
                        firstName: pod.farmerFirstName ?? "",
                        lastName: pod.farmerLastName ?? "",
                        beneficiaryType: pod.farmerBeneficiaryType,
                        farmerGroup: pod.farmerGroup,
                      })
                    : `Farmer #${pod.farmerId}`} · {pod.quantityDelivered ?? "?"} units
                </Text>
              </View>
              <View style={styles.podBadges}>
                <StatusBadge status={pod.status} small />
                <GpsStatusPill status={(pod as any).gpsStatus} />
              </View>
            </View>
          ))
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { gap: 16, padding: 16 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  offlineCard: { padding: 14, borderRadius: 10, borderWidth: 1, gap: 10 },
  offlineButton: { minHeight: 44, padding: 10, borderRadius: 8, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 8 },
  // Info card
  infoCard: { padding: 20, borderRadius: 12, gap: 6 },
  infoRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  manifestLabel: { fontSize: 12, fontFamily: "Inter_400Regular", color: "rgba(255,255,255,0.7)", letterSpacing: 1, textTransform: "uppercase" },
  manifestCode: { fontSize: 22, fontFamily: "Inter_700Bold", color: "#ffffff" },
  districtBadgeRow: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 2 },
  districtBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, backgroundColor: "rgba(255,255,255,0.18)", borderWidth: 1, borderColor: "rgba(255,255,255,0.35)" },
  districtBadgeText: { fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#ffffff" },
  communityRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 3, marginLeft: 16 },
  communityText: { fontSize: 12, fontFamily: "Inter_400Regular", color: "rgba(255,255,255,0.7)" },
  metaRow: { flexDirection: "row", gap: 16, marginTop: 6, flexWrap: "wrap" },
  metaItem: { flexDirection: "row", alignItems: "center", gap: 5 },
  metaText: { fontSize: 12, fontFamily: "Inter_400Regular", color: "rgba(255,255,255,0.7)" },
  // Arrival banner
  arrivedBanner: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 10, borderWidth: 1 },
  arrivedIcon: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  arrivedTitle: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  arrivedSub: { fontSize: 11, fontFamily: "Inter_400Regular", marginTop: 1, opacity: 0.85 },
  // GPS tracking banner
  gpsBanner: { flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: 10, borderWidth: 1 },
  gpsIconWrap: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  gpsBannerTitle: { fontSize: 12, fontFamily: "Inter_600SemiBold" },
  gpsBannerSub: { fontSize: 11, fontFamily: "Inter_400Regular", marginTop: 1, opacity: 0.8 },
  gpsDot: { width: 8, height: 8, borderRadius: 4 },
  // Items
  sectionTitle: { fontSize: 15, fontFamily: "Inter_600SemiBold", marginBottom: 10 },
  itemRow: { flexDirection: "row", alignItems: "center", padding: 12, gap: 10, borderWidth: 1, marginBottom: 8 },
  itemIcon: { width: 36, height: 36, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  itemName: { fontSize: 14, fontFamily: "Inter_500Medium" },
  itemQty: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 2 },
  // Empty
  emptyPods: { padding: 28, alignItems: "center", gap: 8 },
  emptyText: { fontSize: 14, fontFamily: "Inter_400Regular" },
  // PoD rows
  podRow: { flexDirection: "row", alignItems: "center", padding: 12, borderWidth: 1, marginBottom: 8, gap: 10 },
  podIconWrap: { width: 32, height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  podCode: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  podMeta: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 2 },
  podBadges: { flexDirection: "column", alignItems: "flex-end", gap: 4 },
  // Record button
  recordBtn: { height: 52, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  recordBtnText: { fontSize: 15, fontFamily: "Inter_600SemiBold", color: "#fff" },
});

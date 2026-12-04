import { Feather } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Platform,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBadge } from "@/components/StatusBadge";
import { EmptyState } from "@/components/EmptyState";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { listDispatches, type Dispatch } from "@/lib/api";
import { useOfflineReadiness } from "@/hooks/useOfflineReadiness";

function DispatchCard({ item, onPress, readiness, onOfflinePress }: {
  item: Dispatch;
  onPress: () => void;
  readiness: { warning: boolean; label: string };
  onOfflinePress: () => void;
}) {
  const colors = useColors();

  const district = item.destinationDistrict ?? null;
  const community = item.destinationCommunity ?? null;
  const fallbackLabel = !district ? (item.campaignName ?? null) : null;
  const canRecord = item.status === "In Transit" || item.status === "Arrived";
  const accentColor = item.status === "Arrived" ? colors.success : colors.info;

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.card,
          borderRadius: colors.radius,
          borderColor: canRecord ? accentColor + "50" : colors.border,
          borderWidth: canRecord ? 1.5 : 1,
        },
      ]}
    >
      <TouchableOpacity onPress={onPress} activeOpacity={0.8}>
      <View style={styles.cardTop}>
        <View style={{ flex: 1, marginRight: 10 }}>
          <Text style={[styles.manifest, { color: colors.primary }]}>{item.manifestCode}</Text>
          {district ? (
            <View style={styles.districtBadgeRow}>
              <Feather name="map-pin" size={11} color={colors.primary} />
              <View style={[styles.districtBadge, { backgroundColor: colors.primary + "18", borderColor: colors.primary + "40" }]}>
                <Text style={[styles.districtBadgeText, { color: colors.primary }]} numberOfLines={1}>
                  {district}
                </Text>
              </View>
            </View>
          ) : fallbackLabel ? (
            <View style={styles.destRow}>
              <Feather name="map-pin" size={11} color={colors.mutedForeground} />
              <Text style={[styles.district, { color: colors.foreground }]} numberOfLines={1}>
                {fallbackLabel}
              </Text>
            </View>
          ) : null}
          {community ? (
            <View style={styles.communityRow}>
              <Feather name="home" size={10} color={colors.mutedForeground} />
              <Text style={[styles.community, { color: colors.mutedForeground }]} numberOfLines={1}>
                {community}
              </Text>
            </View>
          ) : null}
        </View>
        <View style={{ alignItems: "flex-end", gap: 6 }}>
          <StatusBadge status={item.status} />
          {canRecord && (
            <View style={[styles.recordChip, { backgroundColor: accentColor + "18", borderColor: accentColor + "50" }]}>
              <Feather name="camera" size={10} color={accentColor} />
              <Text style={[styles.recordChipText, { color: accentColor }]}>Record Delivery</Text>
            </View>
          )}
        </View>
      </View>
      <View style={[styles.divider, { backgroundColor: colors.border }]} />
      <View style={styles.cardBottom}>
        <View style={styles.meta}>
          <Feather name="package" size={13} color={colors.mutedForeground} />
          <Text style={[styles.metaText, { color: colors.mutedForeground }]}>
            {item.totalPackages ?? 0} packages
          </Text>
        </View>
        {item.departedAt && (
          <View style={styles.meta}>
            <Feather name="calendar" size={13} color={colors.mutedForeground} />
            <Text style={[styles.metaText, { color: colors.mutedForeground }]}>
              {new Date(item.departedAt).toLocaleDateString()}
            </Text>
          </View>
        )}
        {canRecord ? (
          <View style={[styles.tapHint, { backgroundColor: accentColor + "12" }]}>
            <Feather name="arrow-right" size={13} color={accentColor} />
            <Text style={[styles.tapHintText, { color: accentColor }]}>Tap to record</Text>
          </View>
        ) : (
          <Feather name="chevron-right" size={16} color={colors.mutedForeground} />
        )}
      </View>
      </TouchableOpacity>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={`${readiness.label}. Review or refresh offline pack for ${item.manifestCode}`}
        onPress={onOfflinePress}
        style={[styles.readiness, { borderTopColor: colors.border }]}
      >
        <Feather name={readiness.warning ? "alert-triangle" : "check-circle"} size={14} color={readiness.warning ? colors.warning : colors.success} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={[styles.metaText, { color: readiness.warning ? colors.warning : colors.success }]}>{readiness.label}</Text>
          <Text style={[styles.metaText, { color: colors.primary }]}>Review / refresh offline pack</Text>
        </View>
        <Feather name="chevron-right" size={16} color={colors.primary} />
      </TouchableOpacity>
    </View>
  );
}

export default function DistributionsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { token } = useAuth();
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["dispatches", "all"],
    queryFn: () => listDispatches(token!, { limit: "50" }),
    enabled: !!token,
  });
  const readinessFor = useOfflineReadiness((data?.data ?? []).map(item => item.id), token);

  const topPad = Platform.OS === "web" ? 67 : insets.top;

  const statusOptions = ["all", "Approved", "In Transit", "Arrived", "Delivered"];

  const filtered = (data?.data ?? []).filter((d) => {
    const matchSearch =
      !search ||
      d.manifestCode.toLowerCase().includes(search.toLowerCase()) ||
      (d.destinationDistrict ?? "").toLowerCase().includes(search.toLowerCase()) ||
      (d.destinationCommunity ?? "").toLowerCase().includes(search.toLowerCase());
    const matchStatus = statusFilter === "all" || d.status === statusFilter;
    return matchSearch && matchStatus;
  });

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      {/* Header */}
      <View style={[styles.header, { paddingTop: topPad + 12, backgroundColor: colors.background, borderBottomColor: colors.border }]}>
        <Text style={[styles.title, { color: colors.foreground }]}>Distributions</Text>
        <View style={[styles.searchBar, { backgroundColor: colors.muted, borderRadius: colors.radius, borderColor: colors.border }]}>
          <Feather name="search" size={16} color={colors.mutedForeground} />
          <TextInput
            style={[styles.searchInput, { color: colors.foreground }]}
            placeholder="Search manifests..."
            placeholderTextColor={colors.mutedForeground}
            value={search}
            onChangeText={setSearch}
          />
          {search ? (
            <TouchableOpacity onPress={() => setSearch("")}>
              <Feather name="x" size={16} color={colors.mutedForeground} />
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      {/* Filter pills */}
      <View style={[styles.filters, { borderBottomColor: colors.border }]}>
        {statusOptions.map((s) => (
          <TouchableOpacity
            key={s}
            style={[
              styles.filterPill,
              { borderRadius: 20, backgroundColor: statusFilter === s ? colors.primary : colors.muted },
            ]}
            onPress={() => setStatusFilter(s)}
            activeOpacity={0.8}
          >
            <Text style={[styles.filterText, { color: statusFilter === s ? "#fff" : colors.mutedForeground }]}>
              {s === "all" ? "All" : s}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {isLoading ? (
        <ActivityIndicator color={colors.primary} style={{ marginTop: 48 }} />
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id.toString()}
          renderItem={({ item }) => (
            <DispatchCard
              item={item}
              onPress={() => router.push(`/distribution/${item.id}`)}
              readiness={readinessFor(item.id)}
              onOfflinePress={() => router.push({ pathname: "/distribution/[id]", params: { id: item.id, section: "offline" } })}
            />
          )}
          contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 100 }]}
          refreshControl={<RefreshControl refreshing={isLoading} onRefresh={refetch} tintColor={colors.primary} />}
          ListEmptyComponent={
            <EmptyState
              icon="truck"
              title="No dispatches found"
              subtitle="Dispatches assigned to your district will appear here"
            />
          }
          scrollEnabled={true}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { paddingHorizontal: 20, paddingBottom: 12, gap: 12, borderBottomWidth: 1 },
  title: { fontSize: 24, fontFamily: "Inter_700Bold" },
  searchBar: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, height: 44, borderWidth: 1 },
  searchInput: { flex: 1, fontSize: 14, fontFamily: "Inter_400Regular" },
  filters: { flexDirection: "row", gap: 8, paddingHorizontal: 20, paddingVertical: 12, borderBottomWidth: 1 },
  filterPill: { paddingHorizontal: 14, paddingVertical: 6 },
  filterText: { fontSize: 13, fontFamily: "Inter_500Medium" },
  list: { padding: 16, gap: 10 },
  card: { padding: 14, marginBottom: 8 },
  readiness: { flexDirection: "row", alignItems: "center", gap: 8, borderTopWidth: 1, marginTop: 12, paddingTop: 12, minHeight: 48 },
  cardTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 10 },
  manifest: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  districtBadgeRow: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 5 },
  districtBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, borderWidth: 1 },
  districtBadgeText: { fontSize: 12, fontFamily: "Inter_600SemiBold" },
  destRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 3 },
  district: { fontSize: 13, fontFamily: "Inter_500Medium", flex: 1 },
  communityRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 3 },
  community: { fontSize: 12, fontFamily: "Inter_400Regular" },
  divider: { height: 1, marginBottom: 10 },
  cardBottom: { flexDirection: "row", alignItems: "center", gap: 14 },
  meta: { flexDirection: "row", alignItems: "center", gap: 5, flex: 1 },
  metaText: { fontSize: 12, fontFamily: "Inter_400Regular" },
  recordChip: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, borderWidth: 1 },
  recordChipText: { fontSize: 11, fontFamily: "Inter_600SemiBold" },
  tapHint: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  tapHintText: { fontSize: 12, fontFamily: "Inter_600SemiBold" },
});

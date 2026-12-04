import React, { useEffect, useState } from "react";
import { ActivityIndicator, Modal, ScrollView, Switch, Text, TextInput, TouchableOpacity, View } from "react-native";
import { useAuth } from "@/context/AuthContext";
import { useOfflineQueue } from "@/context/OfflineQueueContext";
import { useColors } from "@/hooks/useColors";
import type { LegacyRecoveryReceipt } from "@/lib/owned-pod-queue";

type Review = {
  officers: Array<{ id: number; fullName: string; isActive?: boolean }>;
  records: Array<{ index: number; recordJson: string; receipt: LegacyRecoveryReceipt | null }>;
};

export function LegacyRecoveryPanel() {
  const colors = useColors();
  const { user, session, getSession } = useAuth();
  const { reviewLegacy, recoverLegacy, reactivateLegacyOwner } = useOfflineQueue();
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [position, setPosition] = useState(0);
  const [ownerId, setOwnerId] = useState<number | null>(null);
  const [evidence, setEvidence] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [reason, setReason] = useState("");
  const [reactivationConfirmed, setReactivationConfirmed] = useState(false);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    setOpen(false); setReview(null); setOwnerId(null); setEvidence(""); setConfirmed(false); setError(""); setBusy(false);
    setReason(""); setReactivationConfirmed(false); setNotice("");
  }, [session]);
  if (!user || !["admin", "projectmanager"].includes(user.role.toLowerCase())) return null;

  const text = { color: colors.foreground, marginBottom: 10 };
  const button = { padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 8, marginBottom: 10 };
  const selected = review?.records[position];
  // A durable import already established ownership. It can never be reassigned
  // just because the original officer was subsequently deactivated.
  const owner = review?.officers.find(officer => officer.id === (selected?.receipt?.ownerUserId ?? ownerId));
  const inactive = owner?.isActive === false;
  const isAdmin = user.role.toLowerCase() === "admin";
  const resetAccess = () => { setReason(""); setReactivationConfirmed(false); setNotice(""); };

  const load = async () => {
    const active = session;
    setOpen(true); setBusy(true); setError(""); setReview(null); setPosition(0);
    setOwnerId(null); setEvidence(""); setConfirmed(false);
    resetAccess();
    try {
      const result = await reviewLegacy();
      if (getSession() === active) setReview(result);
    } catch (failure) {
      if (getSession() === active) setError(failure instanceof Error ? failure.message : "Recovery unavailable.");
    } finally { if (getSession() === active) setBusy(false); }
  };

  const recover = async () => {
    if (!selected || !owner || inactive || busy) return;
    const active = session;
    setBusy(true); setError("");
    try {
      const receipt = await recoverLegacy(selected.index, selected.recordJson, owner.id, evidence, confirmed);
      if (getSession() !== active) return;
      setReview(previous => previous && ({
        ...previous, records: previous.records.map(record => record.index === selected.index ? { ...record, receipt } : record),
      }));
      setOwnerId(null); setEvidence(""); setConfirmed(false);
    } catch (failure) {
      if (getSession() === active) setError(failure instanceof Error ? failure.message : "Import failed. Original preserved.");
    } finally { if (getSession() === active) setBusy(false); }
  };

  const reactivate = async () => {
    if (!selected || !owner || !inactive || !isAdmin || busy) return;
    const active = session;
    setBusy(true); setError(""); setNotice("");
    try {
      const receipt = await reactivateLegacyOwner(selected.index, selected.recordJson, owner.id, evidence,
        confirmed, reason, reactivationConfirmed);
      if (getSession() !== active) return;
      // Refresh authoritative account status; reactivation alone never imports.
      const refreshed = await reviewLegacy();
      if (getSession() !== active) return;
      setReview(refreshed);
      setConfirmed(false); setReactivationConfirmed(false); setReason("");
      setNotice(`Account access restored for officer #${receipt.ownerUserId}. Reactivation audit #${receipt.auditId}. No delivery imported. ${
        selected.receipt ? "The existing import stays with its original owner." : "Confirm ownership again for a separate import approval."
      } The original officer must sign in personally to sync.`);
    } catch (failure) {
      if (getSession() === active) setError(failure instanceof Error ? failure.message : "Reload account status before retrying.");
    } finally { if (getSession() === active) setBusy(false); }
  };

  const move = (delta: number) => {
    setPosition(position + delta); setOwnerId(null); setEvidence(""); setConfirmed(false); setError("");
    resetAccess();
  };

  return (
    <>
      <TouchableOpacity accessibilityRole="button" onPress={() => void load()} style={button}>
        <Text style={{ color: colors.primary }}>Review older deliveries</Text>
      </TouchableOpacity>
      <Modal visible={open} animationType="slide" onRequestClose={() => { if (!busy) setOpen(false); }}>
        <ScrollView contentContainerStyle={{ padding: 24, paddingTop: 60, paddingBottom: 60, backgroundColor: colors.background, flexGrow: 1 }}
          keyboardShouldPersistTaps="handled">
          <Text style={[text, { fontSize: 22, fontWeight: "700" }]}>Verified legacy recovery</Text>
          <Text style={text}>
            Online approval is required. Establish who actually captured this delivery using independent records or direct confirmation.
            The current login and current dispatch assignment are not proof of ownership.
            Original records and media references remain on this device. Do not clear app data.
          </Text>
          {busy && <ActivityIndicator color={colors.primary} />}
          {!!error && <Text accessibilityRole="alert" style={{ color: colors.destructive, marginBottom: 12 }}>{error}</Text>}
          {!!notice && <Text accessibilityRole="alert" selectable style={text}>{notice}</Text>}
          {review && !selected && <Text style={text}>No older records were found on this device.</Text>}
          {selected && (
            <>
              <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 10 }}>
                <TouchableOpacity accessibilityRole="button" style={button} disabled={busy || position === 0} onPress={() => move(-1)}>
                  <Text style={text}>Previous</Text>
                </TouchableOpacity>
                <Text style={text}>{position + 1} / {review!.records.length}</Text>
                <TouchableOpacity accessibilityRole="button" style={button} disabled={busy || position + 1 === review!.records.length} onPress={() => move(1)}>
                  <Text style={text}>Next</Text>
                </TouchableOpacity>
              </View>
              <Text style={[text, { fontWeight: "700" }]}>Original saved record</Text>
              <Text selectable style={[text, { fontSize: 12 }]}>{JSON.stringify(JSON.parse(selected.recordJson), null, 2)}</Text>
              {selected.receipt && (
                <Text selectable style={text}>
                  Durably imported for {selected.receipt.ownerName} (officer #{selected.receipt.ownerUserId}).
                  {"\n"}Audit #{selected.receipt.auditId} · approved by user #{selected.receipt.verifiedByUserId}
                  {"\n"}{new Date(selected.receipt.verifiedAt).toLocaleString()}
                  {"\n"}Evidence: {selected.receipt.evidence}
                  {"\n"}Only the verified owner can see and sync this delivery after signing in.
                </Text>
              )}
              {(!selected.receipt || inactive) && (
                <>
                  <Text style={[text, { fontWeight: "700" }]}>Select the verified capturing officer</Text>
                  {selected.receipt ? (
                    <Text style={text}>Existing verified owner: {selected.receipt.ownerName} · #{selected.receipt.ownerUserId}. Ownership cannot be changed.</Text>
                  ) : review!.officers.map(officer => (
                    <TouchableOpacity key={officer.id} accessibilityRole="radio" accessibilityState={{ checked: ownerId === officer.id }}
                      disabled={busy} onPress={() => { setOwnerId(officer.id); setConfirmed(false); resetAccess(); }}
                      style={[button, { borderColor: ownerId === officer.id ? colors.primary : colors.border }]}>
                      <Text style={text}>{ownerId === officer.id ? "Selected: " : ""}{officer.fullName} · #{officer.id}{officer.isActive === false ? " · Inactive / account review required" : ""}</Text>
                    </TouchableOpacity>
                  ))}
                  <Text style={text}>Verification evidence (at least 20 characters)</Text>
                  <TextInput accessibilityLabel="Ownership verification evidence" value={evidence} editable={!busy} multiline maxLength={2000}
                    onChangeText={value => { setEvidence(value); setConfirmed(false); setReactivationConfirmed(false); }}
                    placeholder="Describe the records checked or the direct confirmation obtained"
                    placeholderTextColor={colors.mutedForeground}
                    style={[button, text, { minHeight: 100, textAlignVertical: "top" }]} />
                  <View style={{ flexDirection: "row", gap: 12, alignItems: "center", marginBottom: 16 }}>
                    <Switch accessibilityLabel="I independently verified the capturing officer" value={confirmed}
                      disabled={busy || !owner} onValueChange={setConfirmed} />
                    <Text style={[text, { flex: 1 }]}>
                      I independently verified that {owner ? `${owner.fullName} (#${owner.id})` : "the selected officer"} captured this delivery and its media.
                    </Text>
                  </View>
                  {inactive && (
                    <>
                      <Text style={text}>
                        This officer cannot currently use normal recovery. Never select another officer as a substitute.
                        Only an Admin may separately approve restoring the original account after checking why it was disabled.
                        If reactivation is not appropriate, or the officer cannot personally sign in, preserve the originals
                        for an approved account review; do not share credentials or sync as the supervisor.
                      </Text>
                      {isAdmin ? (
                        <>
                          <Text style={text}>Reactivation reason and approval reference (at least 20 characters)</Text>
                          <TextInput accessibilityLabel="Account reactivation reason" value={reason} editable={!busy} multiline maxLength={2000}
                            onChangeText={value => { setReason(value); setReactivationConfirmed(false); }}
                            placeholder="Explain why restoring this account is approved"
                            placeholderTextColor={colors.mutedForeground} style={[button, text, { minHeight: 80 }]} />
                          <View style={{ flexDirection: "row", gap: 12, alignItems: "center", marginBottom: 16 }}>
                            <Switch accessibilityLabel="I approve restoring normal account access" value={reactivationConfirmed}
                              disabled={busy || !confirmed} onValueChange={setReactivationConfirmed} />
                            <Text style={[text, { flex: 1 }]}>
                              I approve restoring normal account access, not just this delivery. No token or delivery approval
                              is granted. The original officer must use their own credentials. Deactivate again through User Management when approved work is finished.
                            </Text>
                          </View>
                          <TouchableOpacity accessibilityRole="button" style={button}
                            disabled={busy || !confirmed || !reactivationConfirmed || evidence.trim().length < 20 || reason.trim().length < 20}
                            onPress={() => void reactivate()}>
                            <Text style={{ color: colors.primary }}>Approve audited account reactivation only</Text>
                          </TouchableOpacity>
                        </>
                      ) : <Text style={text}>Ask an Admin to review this inactive account on the original device. Project Managers cannot reactivate accounts.</Text>}
                    </>
                  )}
                  {!selected.receipt && <TouchableOpacity accessibilityRole="button" style={[button, { opacity: busy || !owner || inactive || !confirmed || evidence.trim().length < 20 ? 0.4 : 1 }]}
                    disabled={busy || !owner || inactive || !confirmed || evidence.trim().length < 20} onPress={() => void recover()}>
                    <Text style={{ color: colors.primary }}>Approve and import for verified officer</Text>
                  </TouchableOpacity>}
                </>
              )}
            </>
          )}
          <TouchableOpacity accessibilityRole="button" disabled={busy} style={button} onPress={() => setOpen(false)}>
            <Text style={text}>Close recovery</Text>
          </TouchableOpacity>
        </ScrollView>
      </Modal>
    </>
  );
}

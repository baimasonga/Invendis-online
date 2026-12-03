import AsyncStorage from "@react-native-async-storage/async-storage";
import { createDispatchLoader, NetworkUnavailableError } from "./dispatch-cache";
import { sha256 } from "./offline-delivery";

const getBase = () => {
  const domain = process.env.EXPO_PUBLIC_DOMAIN;
  return `https://${domain}/api`;
};

let _unauthorizedHandler: ((requestToken: string) => void) | null = null;

export function setUnauthorizedHandler(handler: (requestToken: string) => void) {
  _unauthorizedHandler = handler;
}

export async function apiFetch<T>(
  path: string,
  token: string,
  options: RequestInit = {}
): Promise<T> {
  const res = await fetch(`${getBase()}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(options.headers ?? {}),
    },
  }).catch(() => { throw new NetworkUnavailableError("Network unavailable. Connect to download this dispatch before working offline."); });
  if (res.status === 401) {
    _unauthorizedHandler?.(token);
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: "Request failed" }));
    const serverMessage = String((err as { message?: string }).message ?? "");
    if (res.status === 403 && /inactive|not linked to an active operational user/i.test(serverMessage)) _unauthorizedHandler?.(token);
    throw new Error((err as { error?: string; message?: string }).error ?? (err as { message?: string }).message ?? "Request failed");
  }
  return res.json() as Promise<T>;
}

export interface Dispatch {
  id: number;
  manifestCode: string;
  campaignId: number;
  campaignName: string | null;
  vehicleId: number | null;
  driverId: number | null;
  warehouseId: number | null;
  warehouseName: string | null;
  plateNumber: string | null;
  driverName: string | null;
  destinationDistrict: string | null;
  destinationCommunity: string | null;
  fieldOfficerId: number | null;
  fieldOfficerName: string | null;
  status: string;
  totalPackages: number | null;
  deliveredPackages: number | null;
  departedAt: string | null;
  arrivedAt: string | null;
  notes: string | null;
  createdAt: string;
  items?: DispatchItem[];
}

export interface DispatchItem {
  id: number;
  dispatchId: number;
  inputItemId: number;
  inputItemName: string | null;
  unit: string | null;
  quantityLoaded: number | null;
  quantityDelivered: number | null;
  quantityReturned: number | null;
}

export interface Farmer {
  id: number;
  farmerCode: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  gender: string | null;
  districtId: number | null;
  communityId: number | null;
  status: string;
  barcodeToken: string;
  photoUrl: string | null;
  ageGroup: string | null;
  farmSize: number | null;
  valueChainId: number | null;
  createdAt: string;
  beneficiaryType: string | null;
  farmerGroup: string | null;
  groupSize: number | null;
}

export function farmerDisplayName(farmer: Pick<Farmer, "firstName" | "lastName" | "beneficiaryType" | "farmerGroup">): string {
  if (farmer.beneficiaryType === "group" && farmer.farmerGroup) {
    return farmer.farmerGroup;
  }
  return `${farmer.firstName} ${farmer.lastName}`;
}

export interface PodStats {
  total: number;
  verified: number;
  pending: number;
  exceptions: number;
}

export interface InputItem {
  id: number;
  itemCode: string;
  name: string;
  category: string | null;
  unit: string | null;
  barcode: string | null;
}

export interface PodItem {
  id: number;
  inputItemId: number;
  quantityDelivered: number;
  inputItemName: string | null;
  unit: string | null;
  category: string | null;
}

export interface PoD {
  id: number;
  podCode: string;
  farmerId: number | null;
  dispatchId: number | null;
  campaignId: number | null;
  quantityDelivered: number | null;
  status: string;
  otpStatus: string | null;
  faceStatus: string | null;
  gpsStatus: string | null;
  vehicleGpsStatus?: string | null;
  vehicleGpsSnapshot?: {
    lat?: number | null;
    lng?: number | null;
    plateNumber?: string;
    recordedAt?: string | null;
    ageSeconds?: number | null;
    distanceM?: number | null;
    status?: string;
  } | null;
  beneficiaryVerificationMethod?: "online_otp" | "offline_qr" | "offline_pin" | "supervisor_exception";
  syncVerificationStatus?: "Verified Online" | "Pending Verification" | "Verified After Sync" | "Needs Review" | "Rejected";
  farmerLatitude: number | null;
  farmerLongitude: number | null;
  inputItemId: number | null;
  inputBarcode: string | null;
  notes: string | null;
  submittedAt: string | null;
  farmerFirstName: string | null;
  farmerLastName: string | null;
  farmerGroup: string | null;
  farmerBeneficiaryType: string | null;
  communityName: string | null;
  items?: PodItem[];
}

export const listDispatches = (token: string, params?: Record<string, string>) => {
  const qs = params ? "?" + new URLSearchParams(params).toString() : "";
  return apiFetch<{ data: Dispatch[]; total: number }>(`/dispatch${qs}`, token);
};

export const getDispatch = (token: string, id: number) =>
  createDispatchLoader(AsyncStorage, (dispatchId) =>
    apiFetch<Dispatch>(`/dispatch/${dispatchId}`, token))(sha256(token), id);

export const getDispatchByManifestCode = async (
  token: string,
  manifestCode: string
): Promise<Dispatch | null> => {
  const result = await apiFetch<{ data: Dispatch[]; total: number }>(
    `/dispatch?manifestCode=${encodeURIComponent(manifestCode)}&limit=1`,
    token
  );
  return result.data?.[0] ?? null;
};

export const listPoDs = (token: string, params: Record<string, string>) => {
  const qs = "?" + new URLSearchParams(params).toString();
  return apiFetch<{ data: PoD[]; total: number }>(`/pod${qs}`, token);
};

export const getPodStats = (token: string) =>
  apiFetch<PodStats>("/pod/stats", token);

export const farmerByBarcode = (token: string, barcode: string) =>
  apiFetch<Farmer>(`/farmers/barcode/${encodeURIComponent(barcode)}`, token);

export const searchFarmers = (
  token: string,
  search: string,
  filters?: { beneficiaryType?: "individual" | "group" }
) => {
  const params = new URLSearchParams({ limit: "10" });
  if (search) params.set("search", search);
  if (filters?.beneficiaryType) params.set("beneficiaryType", filters.beneficiaryType);
  return apiFetch<{ data: Farmer[] }>(`/farmers?${params.toString()}`, token);
};

export const farmerByBarcodeForDispatch = (token: string, dispatchId: number, barcode: string) =>
  apiFetch<Farmer>(`/dispatch/${dispatchId}/farmers/barcode/${encodeURIComponent(barcode)}`, token);

export const searchFarmersForDispatch = (token: string, dispatchId: number, search: string) => {
  const params = new URLSearchParams({ search, limit: "20" });
  return apiFetch<{ data: Farmer[]; total: number }>(`/dispatch/${dispatchId}/farmers?${params.toString()}`, token);
};

export const submitPoD = (token: string, payload: Record<string, unknown>) =>
  apiFetch<PoD>("/pod/submit", token, { method: "POST", body: JSON.stringify(payload) });

export const inputByBarcode = (token: string, barcode: string) =>
  apiFetch<InputItem>(`/inventory/input-items/by-barcode/${encodeURIComponent(barcode)}`, token);

export const listInputItems = (token: string) =>
  apiFetch<InputItem[]>("/inventory/input-items/mobile", token);

export interface GpsPingResult {
  success: boolean;
  arrivalStatus: "arrived" | null;
}

export interface OfflineDispatchPack {
  version: 1;
  generatedAt: string;
  dispatchId: number;
  vehicleId: number | null;
  destination: { id: number; name: string; latitude: number; longitude: number; geofenceRadiusM: number } | null;
  arrivalPolicy: { minimumFixes: number; minimumDwellSeconds: number; maximumAccuracyM: number };
  credentials: Array<{ farmer_id: number; token_hash: string; method: "offline_qr" | "offline_pin"; expires_at: string }>;
}

export const getOfflineDispatchPack = async (token: string, dispatchId: number) => {
  const [pack] = await Promise.all([
    apiFetch<OfflineDispatchPack>(`/dispatch/${dispatchId}/offline-pack`, token),
    getDispatch(token, dispatchId),
  ]);
  return pack;
};

export const submitArrivalEvidence = (
  token: string,
  dispatchId: number,
  payload: object,
) => apiFetch<{ id: number; evidenceKey: string; verificationStatus: string }>(
  `/dispatch/${dispatchId}/arrival-evidence`,
  token,
  { method: "POST", body: JSON.stringify(payload) },
);

export const pingGps = (
  token: string,
  vehicleId: number,
  latitude: number,
  longitude: number,
  opts?: { dispatchId?: number; speed?: number; heading?: number; accuracy?: number }
) =>
  apiFetch<GpsPingResult>("/gps/ping", token, {
    method: "POST",
    body: JSON.stringify({ vehicleId, latitude, longitude, ...opts }),
  });

export interface OtpSendResult {
  sent: boolean;
  smsSent?: boolean;
  whatsappSent?: boolean;
  deliveryFailed?: boolean;
  channel?: "sms+whatsapp" | "whatsapp" | "sms" | "none";
  maskedPhone: string;
  farmerName: string;
  devCode?: string;
}

export const sendOtp = (
  token: string,
  farmerId: number,
  opts?: { campaignId?: number; dispatchId?: number }
) =>
  apiFetch<OtpSendResult>("/pod/otp/send", token, {
    method: "POST",
    body: JSON.stringify({ farmerId, ...opts }),
  });

export const verifyOtp = (token: string, farmerId: number, code: string, dispatchId: number) =>
  apiFetch<{ verified: boolean; verificationToken?: string; error?: string }>("/pod/otp/verify", token, {
    method: "POST",
    body: JSON.stringify({ farmerId, code, dispatchId }),
  });

export const getOtpStatus = (token: string) =>
  apiFetch<{ otpEnabled: boolean }>("/pod/otp/status", token);

export const bypassOtp = (
  token: string,
  farmerId: number,
  dispatchId?: number,
  reason?: string
) =>
  apiFetch<{ bypassed: boolean; reason: string; farmerId: number; verificationToken?: string }>(
    "/pod/otp/bypass",
    token,
    { method: "POST", body: JSON.stringify({ farmerId, dispatchId, reason }) }
  );

export interface FaceUploadResult {
  uploadUrl: string;
  key: string;
  bucket: string;
}

export interface FaceCompareResult {
  matched: boolean;
  similarity: number | null;
  reason: string;
  faceStatus: "Verified" | "Failed" | "NoFace" | "NoReference" | "Error";
  verificationToken?: string;
  detail?: string;
}

export const getFaceUploadUrl = (token: string, farmerId: number, purpose: "reference" | "delivery") =>
  apiFetch<FaceUploadResult>("/face/upload-url", token, {
    method: "POST",
    body: JSON.stringify({ farmerId, purpose }),
  });

export const compareFace = (token: string, farmerId: number, deliveryKey: string, dispatchId: number) =>
  apiFetch<FaceCompareResult>("/face/compare", token, {
    method: "POST",
    body: JSON.stringify({ farmerId, deliveryKey, dispatchId }),
  });

export const saveFaceReference = (token: string, farmerId: number, key: string, dispatchId: number) =>
  apiFetch<{ success: boolean; photoUrl: string }>("/face/save-reference", token, {
    method: "POST",
    body: JSON.stringify({ farmerId, key, dispatchId }),
  });

export interface PodPhotoUploadResult {
  uploadUrl: string;
  key: string;
  bucket: string;
}

export const getPodPhotoUploadUrl = (token: string, farmerId: number, dispatchId: number, photoIndex: number) =>
  apiFetch<PodPhotoUploadResult>("/pod/photo-upload-url", token, {
    method: "POST",
    body: JSON.stringify({ farmerId, dispatchId, photoIndex }),
  });

export const getIdentifyUploadUrl = (token: string) =>
  apiFetch<FaceUploadResult>("/face/upload-url", token, {
    method: "POST",
    body: JSON.stringify({ purpose: "identify" }),
  });

export interface FaceIdentifyResult {
  matched: boolean;
  similarity: number | null;
  reason?: string;
  farmer: {
    id: number;
    firstName: string;
    lastName: string;
    farmerCode: string;
    gender?: string | null;
    ageGroup?: string | null;
    beneficiaryType?: string | null;
    groupSize?: number | null;
    farmerGroup?: string | null;
  } | null;
}

export const findFarmerByFace = (token: string, photoKey: string) =>
  apiFetch<FaceIdentifyResult>("/face/find-farmer", token, {
    method: "POST",
    body: JSON.stringify({ photoKey }),
  });

export interface IncidentSyncPayload {
  type: string;
  description: string;
  location?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  incidentCode?: string;
  deviceId?: string;
}

export const bulkSyncIncidents = (token: string, incidents: IncidentSyncPayload[]) =>
  apiFetch<{ synced: number }>("/incidents/bulk", token, {
    method: "POST",
    body: JSON.stringify({ incidents }),
  });

export async function uploadPhotoToS3(uploadUrl: string, photoUri: string, assertSession: () => void = () => {}): Promise<void> {
  assertSession();
  const response = await fetch(photoUri);
  const blob = await response.blob();
  assertSession();
  const putRes = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": "image/jpeg" },
    body: blob,
  });
  if (!putRes.ok) {
    let detail = "";
    try { detail = await putRes.text(); } catch { /* ignore */ }
    throw new Error(`S3 upload failed: ${putRes.status}${detail ? " — " + detail.slice(0, 200) : ""}`);
  }
}

export interface PendingPodPhoto {
  uri: string;
  index: number;
  label: string;
  gps?: {
    latitude: number;
    longitude: number;
    accuracy?: number;
    capturedAt: string;
  } | null;
}

/**
 * Upload media retained on the device while offline and return a server-ready
 * PoD payload. Local file URIs are deliberately removed before transmission.
 */
export async function prepareQueuedPodMedia(
  token: string,
  payload: Record<string, unknown>,
  assertSession: () => void = () => {},
): Promise<Record<string, unknown>> {
  assertSession();
  const farmerId = Number(payload.farmerId);
  const dispatchId = Number(payload.dispatchId);
  if (!Number.isInteger(farmerId) || !Number.isInteger(dispatchId)) {
    throw new Error("Queued PoD is missing its farmer or dispatch");
  }

  const photoKeys = Array.isArray(payload.photoKeys) ? [...payload.photoKeys] : [];
  const photoGpsCoords = Array.isArray(payload.photoGpsCoords) ? [...payload.photoGpsCoords] : [];
  const pendingPhotos = Array.isArray(payload.pendingPhotos)
    ? payload.pendingPhotos as PendingPodPhoto[]
    : [];

  for (const photo of pendingPhotos) {
    if (!photo?.uri || !Number.isInteger(photo.index)) continue;
    assertSession();
    const upload = await getPodPhotoUploadUrl(token, farmerId, dispatchId, photo.index);
    assertSession();
    await uploadPhotoToS3(upload.uploadUrl, photo.uri, assertSession);
    assertSession();
    photoKeys.push(upload.key);
    photoGpsCoords.push(photo.gps ? {
      label: photo.label,
      lat: photo.gps.latitude,
      lng: photo.gps.longitude,
      ...(photo.gps.accuracy != null ? { accuracy: photo.gps.accuracy } : {}),
    } : { label: photo.label });
  }

  let facePhotoKey = payload.facePhotoKey;
  let faceVerificationToken = payload.faceVerificationToken;
  if (typeof payload.pendingFacePhotoUri === "string" && payload.pendingFacePhotoUri) {
    assertSession();
    const upload = await getFaceUploadUrl(token, farmerId, "delivery");
    assertSession();
    await uploadPhotoToS3(upload.uploadUrl, payload.pendingFacePhotoUri, assertSession);
    assertSession();
    facePhotoKey = upload.key;
    const comparison = await compareFace(token, farmerId, upload.key, dispatchId);
    assertSession();
    faceVerificationToken = comparison.verificationToken ?? undefined;
  }

  const {
    pendingPhotos: _pendingPhotos,
    pendingFacePhotoUri: _pendingFacePhotoUri,
    ...serverPayload
  } = payload;
  return {
    ...serverPayload,
    photoKeys,
    photoGpsCoords,
    ...(facePhotoKey ? { facePhotoKey } : {}),
    ...(faceVerificationToken ? { faceVerificationToken } : {}),
  };
}

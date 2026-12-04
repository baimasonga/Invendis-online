/** Platform-independent retention logic; the native adapter uses SDK 54's legacy API. */
export interface PodMediaManifest {
  version: 1;
  files: string[];
}

export interface PodMediaFiles {
  documentDirectory: string | null;
  makeDirectoryAsync(uri: string, options: { intermediates: boolean }): Promise<void>;
  copyAsync(options: { from: string; to: string }): Promise<void>;
  getInfoAsync(uri: string): Promise<{ exists: boolean; isDirectory?: boolean; size?: number }>;
  deleteAsync(uri: string, options: { idempotent: boolean }): Promise<void>;
}

export interface PodMediaRetention {
  retain(owner: number, id: string, payload: Record<string, unknown>): Promise<{
    payload: Record<string, unknown>; manifest: PodMediaManifest;
  }>;
  validate(owner: number, id: string, payload: Record<string, unknown>, manifest: PodMediaManifest): Promise<void>;
  remove(owner: number, id: string, manifest: PodMediaManifest): Promise<void>;
}

function photosIn(payload: Record<string, unknown>) {
  if (payload.pendingPhotos !== undefined && !Array.isArray(payload.pendingPhotos)) {
    throw new Error("Delivery photos are invalid. Nothing was saved offline.");
  }
  return (payload.pendingPhotos ?? []) as Array<Record<string, unknown>>;
}

export function hasPendingPodMedia(payload: Record<string, unknown>) {
  return payload.pendingPhotos !== undefined && (!Array.isArray(payload.pendingPhotos) || payload.pendingPhotos.length > 0)
    || payload.pendingFacePhotoUri !== undefined;
}

export function createPodMediaRetention(fs: PodMediaFiles): PodMediaRetention {
  function directory(owner: number, id: string) {
    if (!Number.isSafeInteger(owner) || owner <= 0 || !/^[a-zA-Z0-9:-]+$/.test(id)) {
      throw new Error("Invalid saved photo ownership.");
    }
    if (!fs.documentDirectory) throw new Error("Durable photo storage is unavailable on this device.");
    return `${fs.documentDirectory}pod-media/v1/${owner}/${encodeURIComponent(id)}/`;
  }

  function validateManifest(manifest: PodMediaManifest) {
    if (manifest.version !== 1 || !Array.isArray(manifest.files)
      || new Set(manifest.files).size !== manifest.files.length
      || manifest.files.some(name => !/^(delivery-\d+|face)\.jpg$/.test(name))) {
      throw new Error("Saved photo manifest is invalid. Photos were preserved.");
    }
  }

  async function requireFile(uri: string) {
    const info = await fs.getInfoAsync(uri);
    if (!info.exists || info.isDirectory || !info.size) {
      throw new Error("A delivery photo is missing or empty. Retake it before saving or submitting.");
    }
    return info.size;
  }

  return {
    async retain(owner, id, payload) {
      const copy = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
      const photos = photosIn(copy);
      const manifest: PodMediaManifest = { version: 1, files: [] };
      if (!hasPendingPodMedia(copy)) return { payload: copy, manifest };
      const dir = directory(owner, id);
      await fs.makeDirectoryAsync(dir, { intermediates: true });
      async function retainPhoto(source: unknown, name: string) {
        if (typeof source !== "string" || !/^(file|content):\/\//.test(source)) {
          throw new Error("A delivery photo is invalid. Retake it before saving offline.");
        }
        const size = await requireFile(source);
        const to = dir + name;
        // Never move or delete camera sources: a failed/ambiguous commit must be retryable.
        await fs.copyAsync({ from: source, to });
        if (await requireFile(to) !== size) throw new Error("Photo copy was incomplete. Delivery was not saved offline.");
        manifest.files.push(name);
        return to;
      }
      for (let i = 0; i < photos.length; i++) {
        const photo = photos[i];
        if (!photo || !Number.isInteger(photo.index) || Number(photo.index) < 0) {
          throw new Error("A delivery photo is invalid. Nothing was saved offline.");
        }
        photo.uri = await retainPhoto(photo.uri, `delivery-${i}.jpg`);
      }
      if (copy.pendingFacePhotoUri !== undefined) {
        copy.pendingFacePhotoUri = await retainPhoto(copy.pendingFacePhotoUri, "face.jpg");
      }
      return { payload: copy, manifest };
    },
    async validate(owner, id, payload, manifest) {
      validateManifest(manifest);
      const photos = photosIn(payload);
      const expected = photos.map((_, i) => `delivery-${i}.jpg`);
      if (payload.pendingFacePhotoUri !== undefined) expected.push("face.jpg");
      if (JSON.stringify(expected) !== JSON.stringify(manifest.files)) {
        throw new Error("Saved photos do not match their manifest. Delivery was preserved.");
      }
      if (!expected.length) return;
      const dir = directory(owner, id);
      for (let i = 0; i < photos.length; i++) {
        if (!photos[i] || photos[i].uri !== dir + expected[i]) {
          throw new Error("Saved photo ownership does not match this delivery.");
        }
        await requireFile(dir + expected[i]);
      }
      if (payload.pendingFacePhotoUri !== undefined) {
        if (payload.pendingFacePhotoUri !== dir + "face.jpg") throw new Error("Saved face photo ownership is invalid.");
        await requireFile(dir + "face.jpg");
      }
    },
    async remove(owner, id, manifest) {
      validateManifest(manifest);
      if (!manifest.files.length) return;
      const dir = directory(owner, id);
      // Exact allowlisted paths only; never sweep a directory or follow a payload URI.
      for (const name of manifest.files) await fs.deleteAsync(dir + name, { idempotent: true });
    },
  };
}

// SDK 54: the top-level legacy functions throw; use the explicit /legacy entry.
import * as FileSystem from "expo-file-system/legacy";
import { createPodMediaRetention } from "./owned-pod-media";

export const nativePodMedia = createPodMediaRetention(FileSystem);

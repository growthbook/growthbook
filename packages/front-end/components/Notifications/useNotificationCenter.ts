import type { GrowthBook } from "@growthbook/growthbook-react";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import type { AppFeatures } from "shared/types/app-features";
import { isDevEnvironment } from "@/services/env";

const DEV_OVERRIDE_KEY = "gb-dev-notification-center";

// Local testing only: localStorage.setItem("gb-dev-notification-center", "true")
function devOverride(): boolean {
  if (!isDevEnvironment()) return false;
  try {
    return window.localStorage.getItem(DEV_OVERRIDE_KEY) === "true";
  } catch {
    return false;
  }
}

export function notificationCenterOn(gb?: GrowthBook<AppFeatures>): boolean {
  return !!gb?.isOn("notification-center") || devOverride();
}

export function useNotificationCenter(): boolean {
  return useFeatureIsOn("notification-center") || devOverride();
}

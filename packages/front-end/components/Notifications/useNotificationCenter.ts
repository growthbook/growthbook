import { useFeatureIsOn } from "@growthbook/growthbook-react";
import { isDevEnvironment } from "@/services/env";

export const NOTIFICATIONS_PATH = "/account/notifications";
export const NOTIFICATION_SETTINGS_PATH = `${NOTIFICATIONS_PATH}/settings`;

const DEV_OVERRIDE_KEY = "gb-dev-approvals-and-notifications-v3";

// Local testing only: localStorage.setItem("gb-dev-approvals-and-notifications-v3", "true")
function devOverride(): boolean {
  if (!isDevEnvironment()) return false;
  try {
    return window.localStorage.getItem(DEV_OVERRIDE_KEY) === "true";
  } catch {
    return false;
  }
}

export function useNotificationCenter(): boolean {
  return useFeatureIsOn("approvals-and-notifications-v3") || devOverride();
}

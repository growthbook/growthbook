import { useEffect } from "react";
import { type NotificationEntity, toEntity } from "shared/validators";
import { useAuth } from "@/services/auth";
import { useNotificationCenter } from "./useNotificationCenter";
import { useRefreshNotifications } from "./useRefreshNotifications";

// Viewing what notifications are about resolves the news about it; asks stay
// until answered. Once per subject shown.
export function useResolveNotificationsAbout(
  entity: NotificationEntity | null,
) {
  const enabled = useNotificationCenter();
  const { apiCall } = useAuth();
  const refresh = useRefreshNotifications();
  const key = entity ? JSON.stringify(toEntity(entity)) : null;
  useEffect(() => {
    if (!enabled || !key) return;
    apiCall<{ resolved: boolean }>("/notifications/resolve", {
      method: "POST",
      body: JSON.stringify({ entity: JSON.parse(key) }),
    })
      .then((res) => (res.resolved ? refresh() : undefined))
      .catch(() => undefined);
    // Keyed on the subject: a new apiCall or refresh isn't a new view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key]);
}

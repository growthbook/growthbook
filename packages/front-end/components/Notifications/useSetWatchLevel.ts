import type {
  PutWatchLevelBody,
  WatchedEntityType,
  WatchLevel,
} from "shared/validators";
import { useAuth } from "@/services/auth";

export function useSetWatchLevel(type: WatchedEntityType, id: string) {
  const { apiCall } = useAuth();
  return (level: WatchLevel) => {
    const body: PutWatchLevelBody = { type, id, level };
    return apiCall("/notifications/watching", {
      method: "PUT",
      body: JSON.stringify(body),
    });
  };
}

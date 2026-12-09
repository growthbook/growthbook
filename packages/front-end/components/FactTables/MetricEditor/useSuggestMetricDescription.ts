import { formatAIRateLimitRetryMessage } from "shared/ai";
import { useAuth } from "@/services/auth";

// Asks AI for a saved metric's description. Throws on failure: the field
// shows the error, and owns the opt-in and premium gates.
export function useSuggestMetricDescription(metricId: string | null) {
  const { apiCall } = useAuth();
  return async () => {
    if (!metricId) return "";
    let failure: string | null = null;
    const res = await apiCall<{
      status: number;
      data?: { description: string };
    }>(
      `/metrics/${metricId}/gen-description`,
      { method: "GET" },
      (response) => {
        failure =
          response.status === 429
            ? formatAIRateLimitRetryMessage(response.retryAfter)
            : response.message || "Error getting AI suggestion";
      },
    );
    if (failure) throw new Error(failure);
    if (res.status !== 200 || !res.data) {
      throw new Error("Could not load AI suggestions");
    }
    return res.data.description;
  };
}

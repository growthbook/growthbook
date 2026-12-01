import { useCallback } from "react";
import {
  CreatePowerCalculationBody,
  PowerCalculationInterface,
  PowerCalculationResponse,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";

// An experiment that has no calculation yet gets nulls back.
type Response =
  | PowerCalculationResponse
  | { powerCalculation: null; results: null; syncStatus: null };

const POLL_INTERVAL_MS = 2000;

/**
 * The Power Calculation that belongs to an experiment, and the calls that
 * change it. Polls while the population queries are running.
 */
export default function usePowerCalculation(
  experimentId: string,
  { enabled = true }: { enabled?: boolean } = {},
) {
  const { apiCall } = useAuth();
  const { data, error, mutate } = useApi<Response>(
    `/power-calculation?experimentId=${encodeURIComponent(experimentId)}`,
    {
      shouldRun: () => enabled && !!experimentId,
      refreshInterval: (latest) =>
        latest?.powerCalculation?.status === "running" ? POLL_INTERVAL_MS : 0,
    },
  );

  const powerCalculation: PowerCalculationInterface | null =
    data?.powerCalculation ?? null;
  const id = powerCalculation?.id;

  // Every write returns the calculation in its new state.
  const send = useCallback(
    async (path: string, method: "POST" | "PUT", body?: unknown) => {
      const res = await apiCall<PowerCalculationResponse>(path, {
        method,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      await mutate(res, { revalidate: false });
      return res;
    },
    [apiCall, mutate],
  );

  // Creates the experiment's calculation, or replaces the one it has.
  const create = useCallback(
    (body: Omit<CreatePowerCalculationBody, "experimentId">) =>
      send("/power-calculation", "POST", { ...body, experimentId }),
    [send, experimentId],
  );

  const update = useCallback(
    async (body: UpdatePowerCalculationBody) => {
      if (!id) return;
      return send(`/power-calculation/${id}`, "PUT", body);
    },
    [send, id],
  );

  const refresh = useCallback(async () => {
    if (!id) return;
    return send(`/power-calculation/${id}/refresh`, "POST");
  }, [send, id]);

  const cancel = useCallback(async () => {
    if (!id) return;
    return send(`/power-calculation/${id}/cancel`, "POST");
  }, [send, id]);

  return {
    loading: enabled && !data && !error,
    error,
    powerCalculation,
    syncStatus: data?.syncStatus ?? null,
    mutate,
    create,
    update,
    refresh,
    cancel,
  };
}

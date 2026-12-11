import { useCallback, useRef } from "react";
import {
  CreatePowerCalculationBody,
  PowerCalculationInterface,
  PowerCalculationResponse,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";

type Response =
  | PowerCalculationResponse
  | { powerCalculation: null; results: null; syncStatus: null };

const POLL_INTERVAL_MS = 2000;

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

  // Writes go one at a time, in order: the rail saves a field on every blur,
  // and two responses landing out of order would put the older calculation
  // back into the cache.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const send = useCallback(
    (path: string, method: "POST" | "PUT", body?: unknown) => {
      const run = queue.current.then(async () => {
        const res = await apiCall<PowerCalculationResponse>(path, {
          method,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        await mutate(res, { revalidate: false });
        return res;
      });
      // A failed write is the caller's to report; it does not block the next.
      queue.current = run.catch(() => undefined);
      return run;
    },
    [apiCall, mutate],
  );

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

  const attach = useCallback(async () => {
    if (!id) return;
    return send(`/power-calculation/${id}/attach`, "POST");
  }, [send, id]);

  const detach = useCallback(async () => {
    if (!id) return;
    return send(`/power-calculation/${id}/detach`, "POST");
  }, [send, id]);

  const remove = useCallback(async () => {
    if (!id) return;
    await apiCall(`/power-calculation/${id}`, { method: "DELETE" });
    await mutate(
      { powerCalculation: null, results: null, syncStatus: null },
      { revalidate: false },
    );
  }, [apiCall, mutate, id]);

  return {
    loading: enabled && !data && !error,
    error,
    powerCalculation,
    results: data?.results ?? null,
    syncStatus: data?.syncStatus ?? null,
    mutate,
    create,
    update,
    refresh,
    cancel,
    attach,
    detach,
    remove,
  };
}

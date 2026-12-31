import { useCallback } from "react";
import {
  CreatePowerCalculationBody,
  ExperimentPowerCalculationResponse,
  PowerCalculationResponse,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";

const POLL_INTERVAL_MS = 2000;

// Shared by every hook instance for an experiment, so an older response never replaces a newer one.
const latestWrite = new Map<string, number>();
function claimWrite(experimentId: string): () => boolean {
  const sequence = (latestWrite.get(experimentId) ?? 0) + 1;
  latestWrite.set(experimentId, sequence);
  return () => latestWrite.get(experimentId) === sequence;
}

// One write at a time per experiment, so the server applies them in the order they were made.
const lastWrite = new Map<string, Promise<unknown>>();
function inWriteOrder<T>(
  experimentId: string,
  write: () => Promise<T>,
): Promise<T> {
  const result = (lastWrite.get(experimentId) ?? Promise.resolve())
    .catch(() => undefined)
    .then(write);
  lastWrite.set(experimentId, result);
  return result;
}

export default function usePowerCalculation(
  experimentId: string,
  { enabled = true }: { enabled?: boolean } = {},
) {
  const { apiCall } = useAuth();
  const { data, error, mutate } = useApi<ExperimentPowerCalculationResponse>(
    `/power-calculation?experimentId=${encodeURIComponent(experimentId)}`,
    {
      shouldRun: () => enabled && !!experimentId,
      refreshInterval: (latest) =>
        latest?.powerCalculation?.status === "running" ? POLL_INTERVAL_MS : 0,
    },
  );

  const powerCalculation = data?.powerCalculation ?? null;
  const id = powerCalculation?.id;

  const send = useCallback(
    async (path: string, method: "POST" | "PUT", body?: unknown) => {
      const isLatest = claimWrite(experimentId);
      try {
        const res = await inWriteOrder(experimentId, () =>
          apiCall<PowerCalculationResponse>(path, {
            method,
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          }),
        );
        if (isLatest()) await mutate(res, { revalidate: false });
        return res;
      } catch (e) {
        // An earlier write's response may have been skipped, so the cache can be behind the server.
        if (isLatest()) await mutate();
        throw e;
      }
    },
    [apiCall, mutate, experimentId],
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

  const post = useCallback(
    async (action: "refresh" | "cancel" | "attach" | "detach") => {
      if (!id) return;
      return send(`/power-calculation/${id}/${action}`, "POST");
    },
    [send, id],
  );
  const refresh = useCallback(() => post("refresh"), [post]);
  const cancel = useCallback(() => post("cancel"), [post]);
  const attach = useCallback(() => post("attach"), [post]);
  const detach = useCallback(() => post("detach"), [post]);

  const remove = useCallback(
    async ({ clearTargetMDEs }: { clearTargetMDEs: boolean }) => {
      if (!id) return;
      const isLatest = claimWrite(experimentId);
      await inWriteOrder(experimentId, () =>
        apiCall(
          `/power-calculation/${id}${clearTargetMDEs ? "?clearTargetMDEs=true" : ""}`,
          { method: "DELETE" },
        ),
      );
      if (isLatest()) await mutate();
    },
    [apiCall, mutate, id, experimentId],
  );

  return {
    loading: enabled && !data && !error,
    // A failed refetch keeps showing what was loaded; the error only matters when there is nothing to show.
    error: data ? undefined : error,
    powerCalculation,
    results: data?.results ?? null,
    syncStatus: data?.syncStatus ?? null,
    access: data?.access ?? null,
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

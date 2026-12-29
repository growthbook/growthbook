import { useCallback, useRef, useState } from "react";
import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import { useAuth } from "@/services/auth";

type State = {
  snapshots: Record<string, ExperimentSnapshotInterface>;
  loading: Record<string, boolean>;
  errors: Record<string, string>;
};

const EMPTY: State = { snapshots: {}, loading: {}, errors: {} };

const cacheKey = (dimensionId: string, snapshotId: string) =>
  `${dimensionId}:${snapshotId}`;

export default function useDimensionBreakdownSnapshot() {
  const { apiCall } = useAuth();
  const [state, setState] = useState<State>(EMPTY);
  const inFlight = useRef<Set<string>>(new Set());

  const load = useCallback(
    async (dimensionId: string, snapshotId: string) => {
      const key = cacheKey(dimensionId, snapshotId);
      if (inFlight.current.has(key)) return;
      inFlight.current.add(key);
      setState((prev) => ({
        ...prev,
        loading: { ...prev.loading, [key]: true },
        errors: { ...prev.errors, [key]: "" },
      }));
      try {
        const res = await apiCall<{ snapshot: ExperimentSnapshotInterface }>(
          `/snapshot/${snapshotId}`,
        );
        setState((prev) => ({
          snapshots: res.snapshot
            ? { ...prev.snapshots, [key]: res.snapshot }
            : prev.snapshots,
          loading: { ...prev.loading, [key]: false },
          errors: { ...prev.errors, [key]: "" },
        }));
      } catch (e) {
        setState((prev) => ({
          ...prev,
          loading: { ...prev.loading, [key]: false },
          errors: {
            ...prev.errors,
            [key]: e.message || "Could not load dimension values",
          },
        }));
      } finally {
        inFlight.current.delete(key);
      }
    },
    [apiCall],
  );

  const getSnapshot = useCallback(
    (dimensionId: string, snapshotId: string | null | undefined) =>
      snapshotId
        ? state.snapshots[cacheKey(dimensionId, snapshotId)]
        : undefined,
    [state.snapshots],
  );
  const isLoading = useCallback(
    (dimensionId: string, snapshotId: string | null | undefined) =>
      !!snapshotId && !!state.loading[cacheKey(dimensionId, snapshotId)],
    [state.loading],
  );
  const getError = useCallback(
    (dimensionId: string, snapshotId: string | null | undefined) =>
      (snapshotId && state.errors[cacheKey(dimensionId, snapshotId)]) || "",
    [state.errors],
  );

  return { load, getSnapshot, isLoading, getError };
}

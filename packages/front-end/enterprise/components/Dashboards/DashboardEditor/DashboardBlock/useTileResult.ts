import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { buildComparisonExplorationConfig } from "shared/enterprise";
import {
  ComparisonMode,
  ExplorationConfig,
  ExplorationDateRange,
  ProductAnalyticsExploration,
} from "shared/validators";
import { QueryInterface } from "shared/types/query";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { useExploreData } from "@/enterprise/components/ProductAnalytics/useExploreData";
import useExplorationRunner, {
  ExplorationPoll,
  isRunning,
} from "@/enterprise/components/ProductAnalytics/useExplorationRunner";

const QUERY_FAILED =
  "This block's query failed. Ask someone who can edit this dashboard to check the block's settings.";

type ComparisonOutcome =
  | null
  | { status: "ready"; exploration: ProductAnalyticsExploration }
  // The comparison failed but the primary result came back
  | { status: "failed"; error: string }
  // Polling stopped before the comparison finished; the server keeps running it
  | { status: "stillRunning" };

// Set when an Update didn't land, and the result is the earlier one it kept
type UpdateOutcome =
  | null
  // Failed by request or in the query
  | { status: "failed"; error: string }
  // Polling stopped before it finished
  | { status: "stillRunning" };

export type TileResult = {
  exploration: ProductAnalyticsExploration;
  query: QueryInterface | null;
  comparison: ComparisonOutcome;
  update: UpdateOutcome;
};

type TileState =
  | { status: "loading" }
  // Polling stopped before the first load finished; the server keeps running it
  | { status: "stillRunning" }
  // expired: the block's stored result was removed for being past retention
  | { status: "miss"; expired: boolean }
  | { status: "error"; error: string }
  | { status: "ready"; result: TileResult };

export type TileRequest = {
  config: ExplorationConfig | null;
  previousTimeFrame: ExplorationDateRange | null;
  comparisonMode: ComparisonMode;
  // The block's stored result ids, when it was saved with one
  stored: string | null;
  storedComparison: string | null;
  // Whether a block with no stored result starts from a cached one
  readCache: boolean;
};

export type Loaded = {
  primary: ExplorationPoll;
  comparison: ExplorationPoll | null;
  // The stored result was removed for being past retention
  expired: boolean;
};

const noResult: ExplorationPoll = { data: null, query: null, error: null };

// A comparison that fails leaves the primary up
const toComparison = (poll: ExplorationPoll | null): ComparisonOutcome =>
  poll?.error
    ? { status: "failed", error: poll.error }
    : poll?.data
      ? { status: "ready", exploration: poll.data }
      : null;

// A successful result created after the shown one, or any success when none
// is shown
const isNewer = (
  next: ProductAnalyticsExploration | null,
  shown: ProductAnalyticsExploration | null,
) =>
  next?.status === "success" &&
  (!shown ||
    (next.id !== shown.id &&
      new Date(next.dateCreated).getTime() >
        new Date(shown.dateCreated).getTime()));

// Whether a background read should replace the kept result
export const shouldSwap = (kept: TileResult, loaded: Loaded): boolean => {
  const next = loaded.primary.data;
  if (!next) return false;
  const shownComparison =
    kept.comparison?.status === "ready" &&
    kept.comparison.exploration.status === "success"
      ? kept.comparison.exploration
      : null;
  // Nothing polls here, so a running comparison waits for the next read; a
  // ready one is never replaced by a failed or missing one
  if (
    isRunning(loaded.comparison) ||
    (shownComparison && loaded.comparison?.data?.status !== "success")
  )
    return false;
  return (
    isNewer(next, kept.exploration) ||
    (next.id === kept.exploration.id &&
      isNewer(loaded.comparison?.data ?? null, shownComparison))
  );
};

// Each tile's last finished result by request key, so a remounted tile (the
// dashboard page swaps its whole tree when editing starts or ends) paints it
// at once instead of reloading.
// shortcut: never evicted, so it grows with the tiles viewed until a page load.
const finishedResults = new Map<string, TileResult>();

export function useTileResult(request: TileRequest) {
  const { apiCall } = useAuth();
  const { settings } = useUser();
  const retentionOn = !!settings?.productAnalyticsResultRetentionEnabled;
  const { fetchData, fetchExplorationById } = useExploreData();
  const { begin } = useExplorationRunner();

  // Callers rebuild an equal request every render, so the load keys on its
  // JSON. A stored result doesn't depend on the config, so editing it doesn't
  // reload one.
  const key = JSON.stringify(
    request.readCache ? request : [request.stored, request.storedComparison],
  );
  // The functions change whenever the sign-in token refreshes, and that
  // shouldn't reload the tile, so loads read everything through a ref.
  const latest = useRef({
    request,
    key,
    apiCall,
    fetchData,
    fetchExplorationById,
    begin,
    retentionOn,
  });
  // A layout effect runs before the load effect below and any click
  useLayoutEffect(() => {
    latest.current = {
      request,
      key,
      apiCall,
      fetchData,
      fetchExplorationById,
      begin,
      retentionOn,
    };
  });

  const [state, setState] = useState<TileState>(() => {
    const finished = finishedResults.get(key);
    return finished
      ? { status: "ready", result: finished }
      : { status: "loading" };
  });

  const settle = useCallback(
    async (load: () => Promise<Loaded>, isUpdate: boolean) => {
      // Only the newest load or Update may commit, so a slower, older
      // response can't overwrite a newer one.
      const run = latest.current.begin();
      // The key this load is for, so a late response can't be kept under a
      // newer request's key
      const key = latest.current.key;
      // An Update keeps the current chart up while it runs; the button shows
      // it's busy. It clears an earlier failure, so a retry doesn't read as
      // failed. A new config clears the chart, since it no longer matches.
      const keepOrSet = (update: UpdateOutcome, otherwise: TileState) =>
        setState((current) =>
          isUpdate && current.status === "ready"
            ? { ...current, result: { ...current.result, update } }
            : otherwise,
        );
      const fail = (error: string) =>
        keepOrSet({ status: "failed", error }, { status: "error", error });
      const commit = (
        primary: ExplorationPoll,
        comparison: ComparisonOutcome,
        expired: boolean,
      ) => {
        if (!primary.data) {
          if (primary.error) fail(primary.error);
          else setState({ status: "miss", expired });
          return;
        }
        const queryFailed = primary.data.status === "error";
        // A query that ran and failed, right away or after polling, counts as
        // a failed Update, so the earlier chart stays up
        if (isUpdate && queryFailed) {
          fail(primary.data.error || primary.error || QUERY_FAILED);
          return;
        }
        const result: TileResult = {
          exploration: primary.data,
          query: primary.query,
          comparison,
          update: null,
        };
        // A failed or unfinished result isn't kept, so a remount reads again
        const finished =
          !queryFailed &&
          !isRunning(primary) &&
          comparison?.status !== "stillRunning" &&
          !(
            comparison?.status === "ready" &&
            comparison.exploration.status === "running"
          );
        if (finished) {
          finishedResults.set(key, result);
        }
        setState({ status: "ready", result });
      };

      const finished = isUpdate ? undefined : finishedResults.get(key);
      if (finished) {
        // A no-op on mount; repaints when the key changes on a mounted tile
        setState({ status: "ready", result: finished });
        const { readCache, config } = latest.current.request;
        if (!readCache || !config) return;
        // Someone else's Update may have cached a newer result since this one
        // was kept. Swap it in quietly; on any failure keep what's shown.
        const loaded = await load().catch(() => null);
        if (!loaded) return;
        if (run.isCurrent() && shouldSwap(finished, loaded)) {
          commit(loaded.primary, toComparison(loaded.comparison), false);
        }
        return;
      }
      keepOrSet(null, { status: "loading" });

      let loaded: Loaded;
      try {
        loaded = await load();
      } catch (e) {
        if (run.isCurrent()) fail(e instanceof Error ? e.message : String(e));
        return;
      }
      if (!run.isCurrent()) return;
      if (isRunning(loaded.primary) || isRunning(loaded.comparison)) {
        // A run that outlasts the server's wait comes back "running". An
        // Update leaves the current chart up until it finishes.
        if (!isUpdate) {
          commit(loaded.primary, toComparison(loaded.comparison), false);
        }
        const runStarted = loaded.primary.data?.runStarted;
        const outcome = await run.pollUntilDone(
          [loaded.primary, loaded.comparison],
          runStarted ? new Date(runStarted).getTime() : Date.now(),
        );
        if (!outcome) return;
        const [primary, comparison] = outcome.results;
        loaded = {
          primary: primary ?? loaded.primary,
          comparison,
          expired: false,
        };
        // Polling stopped, not the query: it isn't a failure
        if (outcome.timedOut) {
          if (isRunning(loaded.primary)) {
            return keepOrSet(
              { status: "stillRunning" },
              { status: "stillRunning" },
            );
          }
          if (isRunning(loaded.comparison)) {
            return commit(loaded.primary, { status: "stillRunning" }, false);
          }
        }
      }
      commit(loaded.primary, toComparison(loaded.comparison), loaded.expired);
    },
    [],
  );

  useEffect(() => {
    const { request, apiCall, fetchExplorationById, retentionOn } =
      latest.current;
    const readCached = (config: ExplorationConfig) =>
      apiCall<{
        exploration: ProductAnalyticsExploration | null;
        query: QueryInterface | null;
      }>("/product-analytics/cached", {
        method: "POST",
        body: JSON.stringify({ config }),
      }).then(({ exploration, query }) => ({
        data: exploration,
        query,
        error: null,
      }));
    settle(async () => {
      const { stored, storedComparison, config, previousTimeFrame } = request;
      const loadStored = async (): Promise<Loaded> => {
        if (!stored) {
          return { primary: noResult, comparison: null, expired: false };
        }
        const [primary, comparison] = await Promise.all([
          fetchExplorationById(stored),
          storedComparison ? fetchExplorationById(storedComparison) : null,
        ]);
        // A missing stored result shows the miss, so the block can be updated.
        // It stays missing after an org turns retention off, but only an org
        // with retention on is told that's why.
        return {
          primary: primary.notFound ? noResult : primary,
          comparison: comparison?.notFound ? null : comparison,
          expired: primary.notFound && retentionOn,
        };
      };
      if (!request.readCache || !config) return loadStored();
      // A self-updating tile starts from the newest cached result, which only
      // needs read access. Its Update never writes an id back to the block,
      // so this is how that result outlives a reload. The stored results are
      // the fallback, and the pair falls back together so the primary and
      // comparison never come from different runs.
      const [primary, comparison] = await Promise.all([
        readCached(config),
        previousTimeFrame
          ? readCached(
              buildComparisonExplorationConfig(config, previousTimeFrame),
            ).catch((e: Error) => ({ ...noResult, error: e.message }))
          : null,
      ]);
      return primary.data || !stored
        ? { primary, comparison, expired: false }
        : loadStored();
    }, false);
  }, [key, settle]);

  const run = useCallback(() => {
    const { request, fetchData } = latest.current;
    const { config, previousTimeFrame, comparisonMode } = request;
    if (!config) return;
    return settle(async () => {
      // Never the cache: Update is how a viewer gets newer data
      const result = await fetchData(config, {
        cache: "never",
        previousTimeFrame,
        comparisonMode: previousTimeFrame ? comparisonMode : null,
      });
      return {
        primary: {
          data: result.data,
          query: result.query,
          error: result.data ? null : (result.error ?? QUERY_FAILED),
        },
        comparison: result.comparison && {
          data: result.comparison.exploration,
          query: null,
          error: result.comparison.error ?? null,
        },
        expired: false,
      };
    }, true);
  }, [settle]);

  return { state, run };
}

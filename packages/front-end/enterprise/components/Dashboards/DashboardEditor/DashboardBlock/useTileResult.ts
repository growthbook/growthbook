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
import { useExploreData } from "@/enterprise/components/ProductAnalytics/useExploreData";
import useExplorationRunner, {
  ExplorationPoll,
  isRunning,
} from "@/enterprise/components/ProductAnalytics/useExplorationRunner";

const QUERY_FAILED =
  "This block's query failed. Ask someone who can edit this dashboard to check the block's settings.";

export type TileResult = {
  exploration: ProductAnalyticsExploration;
  query: QueryInterface | null;
  comparison: ProductAnalyticsExploration | null;
  // Set when the comparison failed but the primary result came back
  comparisonError: string | null;
  // Set when polling stopped before the comparison finished; the server
  // keeps running it
  comparisonStillRunning: boolean;
  // Set when an Update failed, by request or in the query, and this is the
  // earlier result it kept
  updateError: string | null;
  // Set when polling stopped before an Update finished, and this is the
  // earlier result it kept
  updateStillRunning: boolean;
};

type TileState =
  | { status: "loading" }
  // Polling stopped before the first load finished; the server keeps running it
  | { status: "stillRunning" }
  | { status: "miss" }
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

type Loaded = { primary: ExplorationPoll; comparison: ExplorationPoll | null };

const noResult: ExplorationPoll = { data: null, query: null, error: null };

// Each tile's last finished result by request key, so a remounted tile (the
// dashboard page swaps its whole tree when editing starts or ends) paints it
// at once instead of reloading.
// shortcut: never evicted, so it grows with the tiles viewed until a page load.
const finishedResults = new Map<string, TileResult>();

export function useTileResult(request: TileRequest) {
  const { apiCall } = useAuth();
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
      const finished = isUpdate ? undefined : finishedResults.get(key);
      if (finished) {
        setState({ status: "ready", result: finished });
        return;
      }
      // An Update keeps the current chart up while it runs; the button shows
      // it's busy. It clears an earlier failure, so a retry doesn't read as
      // failed. A new config clears the chart, since it no longer matches.
      const keepOrSet = (
        update: Pick<TileResult, "updateError" | "updateStillRunning">,
        otherwise: TileState,
      ) =>
        setState((current) =>
          isUpdate && current.status === "ready"
            ? { ...current, result: { ...current.result, ...update } }
            : otherwise,
        );
      keepOrSet(
        { updateError: null, updateStillRunning: false },
        { status: "loading" },
      );
      const fail = (error: string) =>
        keepOrSet(
          { updateError: error, updateStillRunning: false },
          { status: "error", error },
        );
      let comparisonStillRunning = false;
      const commit = ({ primary, comparison }: Loaded) => {
        if (!primary.data) {
          if (primary.error) fail(primary.error);
          else setState({ status: "miss" });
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
          // A comparison that fails or times out leaves the primary up
          comparison: comparison?.error ? null : (comparison?.data ?? null),
          comparisonError: comparison?.error ?? null,
          comparisonStillRunning,
          updateError: null,
          updateStillRunning: false,
        };
        // A failed or unfinished result isn't kept, so a remount reads again
        const finished =
          !queryFailed &&
          !comparisonStillRunning &&
          !isRunning(primary) &&
          !isRunning(comparison);
        if (finished) {
          finishedResults.set(key, result);
        }
        setState({ status: "ready", result });
      };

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
        if (!isUpdate) commit(loaded);
        const runStarted = loaded.primary.data?.runStarted;
        const outcome = await run.pollUntilDone(
          [loaded.primary, loaded.comparison],
          runStarted ? new Date(runStarted).getTime() : Date.now(),
        );
        if (!outcome) return;
        const [primary, comparison] = outcome.results;
        loaded = { primary: primary ?? loaded.primary, comparison };
        // Polling stopped, not the query: it isn't a failure
        if (outcome.timedOut) {
          if (isRunning(loaded.primary)) {
            return keepOrSet(
              { updateError: null, updateStillRunning: true },
              { status: "stillRunning" },
            );
          }
          if (isRunning(loaded.comparison)) {
            comparisonStillRunning = true;
            loaded.comparison = null;
          }
        }
      }
      commit(loaded);
    },
    [],
  );

  useEffect(() => {
    const { request, apiCall, fetchExplorationById } = latest.current;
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
        if (!stored) return { primary: noResult, comparison: null };
        const [primary, comparison] = await Promise.all([
          fetchExplorationById(stored),
          storedComparison ? fetchExplorationById(storedComparison) : null,
        ]);
        return { primary, comparison };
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
      return primary.data || !stored ? { primary, comparison } : loadStored();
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
      };
    }, true);
  }, [settle]);

  return { state, run };
}

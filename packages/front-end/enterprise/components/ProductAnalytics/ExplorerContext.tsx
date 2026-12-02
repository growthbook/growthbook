import React, {
  createContext,
  useContext,
  useState,
  useMemo,
  useCallback,
  useEffect,
  useRef,
  ReactNode,
} from "react";
import { ColumnInterface, FullFactTableColumns } from "shared/types/fact-table";
import {
  ExplorationConfig,
  ProductAnalyticsValue,
  DatasetType,
  datasetHasValues,
  datasetTypeHasValues,
  ProductAnalyticsExploration,
  ExplorationDateRange,
  MAX_JOURNEY_PATH_LENGTH,
  SqlValue,
  type ComparisonMode,
  type ProductAnalyticsRunComparisonPayload,
} from "shared/validators";
import { QueryInterface } from "shared/types/query";
import {
  buildComparisonDateRangeForMode,
  computeExplorationComparisonPayload,
  getComparisonAlignmentStrategy,
  resolveLegacyExplorerComparisonMode,
  hasTimestampColumn,
} from "shared/enterprise";
import { isEqual } from "lodash";
import { isFactFunnelMetric } from "shared/experiments";
import { isManagedWarehouseUnavailable } from "shared/util";
import {
  cleanConfigForSubmission,
  compareConfig,
  createEmptyDataset,
  createEmptyValue,
  ExplorerDraftConfig,
  generateUniqueValueName,
  getAvailableDimensionColumns,
  getInitialInlineFilters,
  getRelevantFactTableIds,
  hasUnsatisfiedInlineFilters,
  isTimelessSqlExploration,
  isTimeSeriesChart,
  isSubmittableConfig,
  journeyDiffersOnlyByPath,
  canInteractWithJourney,
  resetValueAxisLabelOnDatasetChange,
  applyTimestampColumn,
  stripExplorerDraftFields,
  toFetchKey,
  normalizeExplorerDraft,
  withDefaultSqlRawTable,
} from "@/enterprise/components/ProductAnalytics/util";
import {
  getExplorerQueryPhase,
  getQueryTimeoutErrorMessage,
  resolveExplorerQueryErrorKind,
  type ExplorerQueryErrorKind,
  type ExplorerQueryPhase,
} from "@/enterprise/components/ProductAnalytics/explorerQueryPhase";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import useFullFactTables from "@/hooks/useFullFactTables";
import track from "@/services/track";
import { useDefinitions } from "@/services/DefinitionsContext";
import { SqlEditorProvider } from "@/enterprise/components/ProductAnalytics/SqlEditorContext";
import { useExploreData, CacheOption } from "./useExploreData";
import useExplorationRunner from "./useExplorationRunner";

const MAX_TRACKED_ERROR_LENGTH = 500;

type SetDraftStateAction =
  | ExplorerDraftConfig
  | ((prevState: ExplorerDraftConfig) => ExplorerDraftConfig);

/** How a tested SQL dataset is presented when Explore Dataset opens. */
export type SqlExploreMode = "rawTable" | "visualization";

export interface ExplorerContextValue {
  // ─── State ─────────────────────────────────────────────────────────────
  draftExploreState: ExplorerDraftConfig;
  submittedExploreState: ExplorerDraftConfig | null;
  exploration: ProductAnalyticsExploration | null;
  query: QueryInterface | null;
  loading: boolean;
  error: string | null;
  queryPhase: ExplorerQueryPhase;
  commonColumns: Pick<ColumnInterface, "column" | "name">[];
  /** Full (jsonFields-complete) fact table lookup for the columns/values pickers. */
  getFullFactTableById: (id: string) => FullFactTableColumns | null;
  isStale: boolean;
  needsFetch: boolean;
  needsUpdate: boolean;
  isSubmittable: boolean;
  /** An always-filter column (e.g. event_name) is still waiting for a value. */
  missingInlineFilterValue: boolean;
  managedWarehouseUnavailable: boolean;
  trackingSource: string | undefined;

  compareEnabled: boolean;
  comparisonMode: ComparisonMode;
  submittedComparisonMode: ComparisonMode | null;
  submittedPreviousTimeFrame: ExplorationDateRange | null;
  comparisonExploration: ProductAnalyticsExploration | null;
  comparisonQuery: QueryInterface | null;
  comparisonComputed: Pick<
    ProductAnalyticsRunComparisonPayload,
    "bigNumberTrends" | "tableTrendsByRow" | "previousPeriod"
  > | null;
  /** Comparison leg failed but the primary succeeded. Kept off `error`, which
   * would hide the results the user did get. */
  comparisonError: string | null;

  // ─── Modifiers ─────────────────────────────────────────────────────────
  setDraftExploreState: (action: SetDraftStateAction) => void;
  handleSubmit: (options?: {
    force?: boolean;
    config?: ExplorerDraftConfig;
    setDraft?: boolean;
  }) => Promise<void>;
  addValueToDataset: (datasetType: DatasetType) => void;
  /** Seeds the raw table on first Explore entry; leaves a configured draft alone. */
  ensureDefaultSqlExploreConfig: () => void;
  /** Switches an already-configured SQL draft between the two Explore modes. */
  setSqlExploreMode: (mode: SqlExploreMode) => void;
  updateValueInDataset: (index: number, value: ProductAnalyticsValue) => void;
  deleteValueFromDataset: (index: number) => void;
  updateTimestampColumn: (column: string | null) => void;
  changeChartType: (chartType: ExplorationConfig["chartType"]) => void;
  clearAllDatasets: (newDatasourceId?: string) => void;
  /** Funnel sidebar registers a handler; main empty-state CTA invokes before analyze. */
  registerFunnelAnalyzeCollapseHandler: (fn: (() => void) | null) => void;
  collapseFunnelStepsForAnalyze: () => void;
  commitJourneyStep: (value: string) => void;
  popJourneyPath: (index: number) => void;
  clearJourneyAnchor: () => void;

  // ─── Funnel metric link ────────────────────────────────────────────────
  /** Funnel fact metric this funnel was loaded from, if any. Cleared when the
   *  datasource changes. Persisted in the URL as `?funnelMetricId=` (not inside
   *  `?config=`, which would mean changing the strict funnel dataset schema),
   *  so it survives a refresh and travels with a shared link. */
  linkedFunnelMetricId: string | null;
  setLinkedFunnelMetricId: (metricId: string | null) => void;
  /** True when a metric is linked and its steps have since been edited,
   *  false when nothing is linked. */
  funnelLinkIsDirty: boolean;
}
const ExplorerContext = createContext<ExplorerContextValue | null>(null);

const LOCALSTORAGE_EXPLORER_DATASOURCE_KEY =
  "product-analytics:explorer:datasource" as const;

/** The stored Data Source choice, checked against the ones that still exist, and its setter. */
export function useDefaultDataSource(): [
  string | undefined,
  (id: string) => void,
] {
  const { datasources } = useDefinitions();

  const [defaultDataSourceId, setDefaultDataSourceId] = useLocalStorage<
    string | undefined
  >(LOCALSTORAGE_EXPLORER_DATASOURCE_KEY, datasources[0]?.id ?? "");

  const id = useMemo(() => {
    return datasources.some((d) => d.id === defaultDataSourceId)
      ? defaultDataSourceId
      : (datasources[0]?.id ?? "");
  }, [datasources, defaultDataSourceId]);
  return [id, setDefaultDataSourceId];
}

export function useDefaultDataSourceId(): string | undefined {
  return useDefaultDataSource()[0];
}

interface ExplorerProviderProps {
  /** Passive previews only auto-read cache and retain results on failed cache reads. */
  mode?: "explorer" | "passive-preview";
  queryEnabled?: boolean;
  children: ReactNode;
  initialConfig: ExplorerDraftConfig;
  initialSubmittedConfig?: ExplorerDraftConfig;
  initialExploration?: ProductAnalyticsExploration | null;
  initialComparisonExploration?: ProductAnalyticsExploration | null;
  initialLinkedFunnelMetricId?: string | null;
  /** When true, skip the funnel "wait for Analyze Funnel" deferral once. */
  autoSubmitOnLoad?: boolean;
  hasExistingResults?: boolean;
  onRunComplete?: (
    exploration: ProductAnalyticsExploration,
    comparisonExploration: ProductAnalyticsExploration | null,
    previousTimeFrame: ExplorationDateRange | null,
    comparisonMode: ComparisonMode | null,
  ) => void;
  trackingSource?: string;
}

export function ExplorerProvider({
  mode = "explorer",
  queryEnabled = true,
  children,
  initialConfig,
  initialSubmittedConfig,
  initialExploration = null,
  initialComparisonExploration = null,
  initialLinkedFunnelMetricId = null,
  autoSubmitOnLoad = false,
  hasExistingResults = false,
  onRunComplete,
  trackingSource,
}: ExplorerProviderProps) {
  const { loading, fetchData } = useExploreData();
  const { begin: beginRun, cancel: cancelRun } = useExplorationRunner();
  const {
    getFactTableById,
    getFactMetricById,
    datasources,
    getDatasourceById,
  } = useDefinitions();
  const isPassivePreview = mode === "passive-preview";

  const [, setDefaultDataSourceId] = useLocalStorage<string>(
    LOCALSTORAGE_EXPLORER_DATASOURCE_KEY,
    datasources[0]?.id ?? "",
  );

  const [explorerState, setExplorerState] = useState<{
    draftState: ExplorerDraftConfig;
    submittedState: ExplorerDraftConfig | null;
    exploration: ProductAnalyticsExploration | null;
    error: string | null;
    errorKind: ExplorerQueryErrorKind | null;
    /** Config the error belongs to, when it differs from submittedState. */
    failedState: ExplorerDraftConfig | null;
    query: QueryInterface | null;
  }>(() => {
    // The full-fact-table resolver doesn't exist yet at mount (it's derived
    // from this very state, below) — treat every dataset as "not ready" so
    // dimensions are left untouched rather than dropped before the data that
    // would validate them has loaded. The follow-on effect re-runs this once
    // the resolver is available.
    const initHelpers = {
      getFactTableById,
      getFactMetricById,
      getFullFactTableById: () => null,
      fullFactTablesLoadedFor: () => false,
    };
    const normalizedInitial = withDefaultSqlRawTable(
      normalizeExplorerDraft(initialConfig, initHelpers),
    );
    const normalizedSubmitted = initialSubmittedConfig
      ? normalizeExplorerDraft(initialSubmittedConfig, initHelpers)
      : normalizedInitial;
    return {
      draftState: normalizedInitial,
      submittedState: hasExistingResults ? normalizedSubmitted : null,
      exploration: initialExploration,
      error: null,
      errorKind: null,
      failedState: null,
      query: null,
    };
  });
  const [isStale, setIsStale] = useState(false);
  const [linkedFunnelMetricId, setLinkedFunnelMetricId] = useState<
    string | null
  >(initialLinkedFunnelMetricId);
  // True while polling a still-running exploration for completion (B4). Folded
  // into the exposed `loading` so the UI keeps showing a loading state.
  const [polling, setPolling] = useState(false);
  const [comparisonExploration, setComparisonExploration] =
    useState<ProductAnalyticsExploration | null>(initialComparisonExploration);
  const [comparisonQuery, setComparisonQuery] = useState<QueryInterface | null>(
    null,
  );
  const [comparisonComputed, setComparisonComputed] =
    useState<ExplorerContextValue["comparisonComputed"]>(null);
  const [comparisonError, setComparisonError] = useState<string | null>(null);
  const hasEverFetchedRef = useRef(hasExistingResults);
  const skipNextAutoSubmitRef = useRef(false);
  const consumeFunnelAutoSubmitRef = useRef(autoSubmitOnLoad);
  const funnelAnalyzeCollapseRef = useRef<(() => void) | null>(null);

  const draftExploreState: ExplorerDraftConfig = explorerState.draftState;

  // Compare against the metric's own steps rather than tracking edits, so the
  // flag self-corrects if the user undoes a change back to the original.
  // Deliberately ignores `unit` and `yAxisScale`: neither exists on a funnel
  // fact metric, so changing them can't make the metric out of date.
  const funnelLinkIsDirty = useMemo(() => {
    if (!linkedFunnelMetricId) return false;
    if (draftExploreState.dataset?.type !== "funnel") return false;
    const metric = getFactMetricById(linkedFunnelMetricId);
    if (!metric || !isFactFunnelMetric(metric)) return false;
    const dataset = draftExploreState.dataset;
    return (
      !isEqual(dataset.steps, metric.funnelSettings.steps) ||
      (dataset.concurrencyWindowSeconds ?? 0) !==
        (metric.funnelSettings.concurrencyWindowSeconds ?? 0)
    );
  }, [linkedFunnelMetricId, draftExploreState.dataset, getFactMetricById]);

  const compareEnabled = draftExploreState.previousTimeFrame != null;

  const comparisonMode: ComparisonMode =
    draftExploreState.comparisonMode ??
    resolveLegacyExplorerComparisonMode(draftExploreState.dateRange);

  const relevantFactTableIds = useMemo(
    () => getRelevantFactTableIds(draftExploreState.dataset, getFactMetricById),
    [draftExploreState.dataset, getFactMetricById],
  );
  const {
    getById: getFullFactTableById,
    isLoadedFor: fullFactTablesLoadedFor,
  } = useFullFactTables(relevantFactTableIds);

  const setDraftExploreState = useCallback(
    (newStateOrUpdater: SetDraftStateAction) => {
      setExplorerState((prev) => {
        const currentDraft = prev.draftState;
        const newState =
          typeof newStateOrUpdater === "function"
            ? newStateOrUpdater(currentDraft)
            : newStateOrUpdater;

        const validatedState = normalizeExplorerDraft(newState, {
          getFactTableById,
          getFactMetricById,
          getFullFactTableById,
          fullFactTablesLoadedFor,
        });

        return {
          ...prev,
          draftState: resetValueAxisLabelOnDatasetChange(
            currentDraft,
            validatedState,
          ),
        };
      });
    },
    [
      getFactTableById,
      getFactMetricById,
      getFullFactTableById,
      fullFactTablesLoadedFor,
    ],
  );

  // Re-normalize the draft state whenever the definitions resolver functions
  // change identity — this handles the case where an initialConfig loaded from
  // a URL, saved exploration, or dashboard block needed metric/fact-table
  // lookups that weren't resolved yet at first render. normalizeExplorerDraft
  // returns the same reference when nothing changes, so the setExplorerState
  // is a no-op in the steady state.
  useEffect(() => {
    setExplorerState((prev) => {
      const validated = normalizeExplorerDraft(prev.draftState, {
        getFactTableById,
        getFactMetricById,
        getFullFactTableById,
        fullFactTablesLoadedFor,
      });
      if (validated === prev.draftState) return prev;
      return { ...prev, draftState: validated };
    });
  }, [
    getFactTableById,
    getFactMetricById,
    getFullFactTableById,
    fullFactTablesLoadedFor,
  ]);

  const isManagedWarehouse = useMemo(() => {
    if (!draftExploreState.datasource) return false;
    const datasource = getDatasourceById(draftExploreState.datasource);
    return datasource?.type === "growthbook_clickhouse";
  }, [getDatasourceById, draftExploreState.datasource]);

  const managedWarehouseUnavailable = useMemo(() => {
    if (!draftExploreState.datasource) return false;
    const datasource = datasources.find(
      (d) => d.id === draftExploreState.datasource,
    );
    return datasource ? isManagedWarehouseUnavailable(datasource) : false;
  }, [datasources, draftExploreState.datasource]);

  const setSubmittedExploreState = useCallback((state: ExplorerDraftConfig) => {
    setExplorerState((prev) => ({
      ...prev,
      submittedState: state,
    }));
  }, []);

  const data = explorerState.exploration;
  const error = explorerState.error;
  const errorKind = explorerState.errorKind;
  const failedState = explorerState.failedState;
  const submittedExploreState = explorerState.submittedState;
  const query = explorerState.query;

  const submittedPreviousTimeFrame =
    submittedExploreState?.previousTimeFrame ?? null;
  const submittedComparisonMode = submittedExploreState?.previousTimeFrame
    ? (submittedExploreState.comparisonMode ??
      resolveLegacyExplorerComparisonMode(submittedExploreState.dateRange))
    : null;

  // Keep the derived window in step with the primary range. `custom` is the one
  // mode the user owns outright, so it is never overwritten here.
  useEffect(() => {
    if (draftExploreState.previousTimeFrame == null) return;
    if (comparisonMode === "custom") return;

    const aligned = buildComparisonDateRangeForMode(
      draftExploreState.dateRange,
      comparisonMode,
    );
    if (!isEqual(draftExploreState.previousTimeFrame, aligned)) {
      setDraftExploreState((prev) => ({
        ...prev,
        previousTimeFrame: aligned,
      }));
    }
  }, [
    draftExploreState.dateRange,
    draftExploreState.previousTimeFrame,
    comparisonMode,
    setDraftExploreState,
  ]);

  const commonColumns = useMemo(() => {
    return getAvailableDimensionColumns(
      draftExploreState.dataset,
      getFullFactTableById,
      getFactMetricById,
    );
  }, [draftExploreState.dataset, getFullFactTableById, getFactMetricById]);

  const cleanedDraftExploreState = useMemo(() => {
    return cleanConfigForSubmission(draftExploreState);
  }, [draftExploreState]);

  const baselineConfig = submittedExploreState ?? null;
  const { needsFetch, needsUpdate } = useMemo(() => {
    return compareConfig(baselineConfig, cleanedDraftExploreState, {
      lastPreviousTimeFrame: submittedPreviousTimeFrame,
      newPreviousTimeFrame: draftExploreState.previousTimeFrame ?? null,
      lastComparisonMode: submittedComparisonMode,
      newComparisonMode: compareEnabled ? comparisonMode : null,
    });
  }, [
    baselineConfig,
    cleanedDraftExploreState,
    submittedPreviousTimeFrame,
    draftExploreState.previousTimeFrame,
    submittedComparisonMode,
    compareEnabled,
    comparisonMode,
  ]);

  // Block submission while alwaysInlineFilter columns are seeded but empty.
  // cleanConfigForSubmission would otherwise strip the placeholder filter
  // and let the query run unfiltered, contradicting the "always filter" intent.
  const missingInlineFilterValue = useMemo(
    () => hasUnsatisfiedInlineFilters(draftExploreState, getFactTableById),
    [draftExploreState, getFactTableById],
  );

  const isSubmittable = useMemo(() => {
    return (
      queryEnabled &&
      isSubmittableConfig(cleanedDraftExploreState, getFactTableById) &&
      !missingInlineFilterValue
    );
  }, [
    cleanedDraftExploreState,
    getFactTableById,
    missingInlineFilterValue,
    queryEnabled,
  ]);

  // Journeys keep the previous rows on failure, so submittedState is not the
  // failed config; compare the draft against the failed config instead.
  const failedConfigMatchesDraft = useMemo(() => {
    if (!failedState) return null;
    const failedPrevious = failedState.previousTimeFrame ?? null;
    const diff = compareConfig(failedState, cleanedDraftExploreState, {
      lastPreviousTimeFrame: failedPrevious,
      newPreviousTimeFrame: draftExploreState.previousTimeFrame ?? null,
      lastComparisonMode: failedPrevious
        ? (failedState.comparisonMode ??
          resolveLegacyExplorerComparisonMode(failedState.dateRange))
        : null,
      newComparisonMode: compareEnabled ? comparisonMode : null,
    });
    return !diff.needsFetch && !diff.needsUpdate;
  }, [
    failedState,
    cleanedDraftExploreState,
    draftExploreState.previousTimeFrame,
    compareEnabled,
    comparisonMode,
  ]);

  const queryPhase = useMemo(
    () =>
      getExplorerQueryPhase({
        loading: loading || polling,
        isStale,
        needsFetch,
        needsUpdate,
        errorKind,
        error,
        submittedExploreState,
        failedConfigMatchesDraft,
      }),
    [
      loading,
      polling,
      isStale,
      needsFetch,
      needsUpdate,
      errorKind,
      error,
      submittedExploreState,
      failedConfigMatchesDraft,
    ],
  );

  const doSubmit = useCallback(
    async (options?: { cache?: CacheOption; config?: ExplorerDraftConfig }) => {
      const sourceConfig = options?.config ?? draftExploreState;
      const configToSubmit = cleanConfigForSubmission(sourceConfig);
      const previousForRequest = isTimelessSqlExploration(sourceConfig)
        ? null
        : (sourceConfig.previousTimeFrame ?? null);
      const modeForRequest = previousForRequest
        ? (sourceConfig.comparisonMode ??
          resolveLegacyExplorerComparisonMode(sourceConfig.dateRange))
        : null;
      if (!queryEnabled || !isSubmittableConfig(configToSubmit)) return;

      if (managedWarehouseUnavailable) {
        return;
      }

      // When comparison is first enabled — or switched to a mode whose window
      // has never been computed — the prior-period query doesn't exist yet. A
      // "required" fetch would return null for it (cache-only) and the
      // comparison would silently stay empty until a page refresh, so run it
      // like a first load instead.
      const enablingComparison =
        previousForRequest != null &&
        (submittedPreviousTimeFrame == null ||
          modeForRequest !== submittedComparisonMode);

      let cache: CacheOption;
      if (options?.cache) {
        cache = options.cache;
      } else if (
        !hasEverFetchedRef.current ||
        isManagedWarehouse ||
        enablingComparison
      ) {
        // first load, managed warehouse, or newly-enabled comparison: run if missing
        cache = "preferred";
      } else {
        cache = "required";
      }
      hasEverFetchedRef.current = true;
      // Supersedes any in-flight run and its poll. Reset polling here rather
      // than only on paths that reach finalize(), or a superseded poll would
      // strand `polling` at true.
      const run = beginRun();
      setPolling(false);

      // A required-cache miss keeps the last error (see below); every other
      // submit runs a new query, so the old error must not show while loading.
      if (cache !== "required") {
        setExplorerState((prev) => ({
          ...prev,
          error: null,
          errorKind: null,
          failedState: null,
        }));
      }

      const startTime = Date.now();
      const {
        data: fetchResult,
        query,
        comparison,
        error: fetchError,
      } = await fetchData(configToSubmit, {
        cache,
        ...(previousForRequest
          ? {
              previousTimeFrame: previousForRequest,
              comparisonMode: modeForRequest,
            }
          : {}),
      });

      // Ignore out-of-order responses from older in-flight requests.
      if (!run.isCurrent()) return;

      // A failed automatic preview refresh must keep the last successful graph.
      if (
        isPassivePreview &&
        cache === "required" &&
        (fetchError || fetchResult?.status === "error")
      ) {
        setIsStale(true);
        return;
      }

      // Required-cache miss is not a completed attempt: keep the last
      // exploration/error and mark the draft stale so reverting the draft
      // restores the previous outcome instead of a blank banner. A cached
      // current period whose previous period was never run for this config
      // (e.g. after a chart type change) is a miss too, so the chart isn't
      // drawn without its comparison.
      const comparisonMissing =
        previousForRequest !== null &&
        !comparison?.exploration &&
        !comparison?.error;
      if (
        cache === "required" &&
        !fetchError &&
        (fetchResult === null || comparisonMissing)
      ) {
        setIsStale(true);
        return;
      }

      const submittedConfig: ExplorerDraftConfig =
        previousForRequest && modeForRequest
          ? {
              ...configToSubmit,
              previousTimeFrame: previousForRequest,
              comparisonMode: modeForRequest,
            }
          : configToSubmit;

      // Apply a terminal (success or error) result: update state, fire the
      // completion callback, and emit analytics. Shared by the synchronous
      // response and the async poll below so both behave identically.
      const finalize = (
        result: ProductAnalyticsExploration | null,
        resultQuery: QueryInterface | null,
        resultError: string | null,
        resultComparison: ProductAnalyticsExploration | null = comparison?.exploration ??
          null,
        resultComparisonQuery: QueryInterface | null = comparison?.query ??
          null,
        resultComparisonComputed: ExplorerContextValue["comparisonComputed"] = comparison
          ? {
              bigNumberTrends: comparison.bigNumberTrends,
              tableTrendsByRow: comparison.tableTrendsByRow,
              previousPeriod: comparison.previousPeriod,
            }
          : null,
        timeout: boolean = false,
      ) => {
        if (!run.isCurrent()) return;
        setPolling(false);
        const nextError = resultError || result?.error || null;
        const failedWithoutRows =
          !!nextError && (result?.result?.rows?.length ?? 0) === 0;
        const hasTerminalResult = !!result || !!resultError;
        if (hasTerminalResult) {
          setIsStale(false);
        }
        setExplorerState((prev) => {
          const keepPrevious =
            submittedConfig.dataset.type === "journey" &&
            failedWithoutRows &&
            (prev.exploration?.result?.rows?.length ?? 0) > 0;
          return {
            ...prev,
            submittedState:
              hasTerminalResult && !keepPrevious
                ? submittedConfig
                : prev.submittedState,
            exploration: keepPrevious ? prev.exploration : result,
            query: keepPrevious ? prev.query : resultQuery,
            error: nextError,
            errorKind: resolveExplorerQueryErrorKind({
              result,
              resultError: nextError,
              timeout,
            }),
            failedState: keepPrevious ? submittedConfig : null,
          };
        });
        setComparisonExploration(resultComparison);
        setComparisonQuery(resultComparisonQuery);
        setComparisonComputed(resultComparisonComputed);
        setComparisonError(comparison?.error ?? null);
        if (result && !resultError) {
          onRunComplete?.(
            result,
            resultComparison,
            previousForRequest,
            modeForRequest,
          );
        }
        if (trackingSource) {
          const datasourceType =
            getDatasourceById(configToSubmit.datasource)?.type ?? null;
          const errorMessage = resultError || result?.error || null;
          const baseProps = {
            source: trackingSource,
            type: configToSubmit.type,
            chart_type: configToSubmit.chartType,
            datasource_type: datasourceType,
            duration_ms: Date.now() - startTime,
            cache,
            num_values:
              configToSubmit.dataset?.type === "funnel"
                ? (configToSubmit.dataset.steps?.length ?? 0)
                : configToSubmit.dataset?.type === "journey"
                  ? configToSubmit.dataset.path.length
                  : (configToSubmit.dataset?.values?.length ?? 0),
            num_dimensions: configToSubmit.dimensions?.length ?? 0,
          };
          if (errorMessage) {
            track("Product Analytics Explorer: Refresh Failure", {
              ...baseProps,
              error_message: errorMessage.slice(0, MAX_TRACKED_ERROR_LENGTH),
            });
          } else if (result) {
            track("Product Analytics Explorer: Refresh Success", {
              ...baseProps,
              row_count: result.result?.rows?.length ?? 0,
            });
          }
        }
      };

      const comparisonResult = comparison?.exploration ?? null;
      const primaryIsRunning =
        !fetchError && fetchResult?.status === "running" && !!fetchResult.id;
      const comparisonIsRunning =
        comparisonResult?.status === "running" && !!comparisonResult.id;

      // Primary and comparison explorations run independently. If either
      // exceeds the backend's sync budget, poll both running ids until each is
      // terminal, then rebuild the shared comparison payload from final rows.
      if (primaryIsRunning || comparisonIsRunning) {
        const preserveVisibleResultWhileRunning =
          configToSubmit.dataset.type === "journey";
        if (!preserveVisibleResultWhileRunning) {
          setSubmittedExploreState(submittedConfig);
          setIsStale(false);
        }
        setExplorerState((prev) => ({
          ...prev,
          exploration: primaryIsRunning
            ? preserveVisibleResultWhileRunning
              ? prev.exploration
              : null
            : fetchResult,
          query: primaryIsRunning ? null : query,
          error: null,
          errorKind: null,
          failedState: null,
        }));
        setComparisonExploration(comparisonIsRunning ? null : comparisonResult);
        setComparisonQuery(
          comparisonIsRunning ? null : (comparison?.query ?? null),
        );
        setComparisonComputed(null);
        setComparisonError(comparison?.error ?? null);
        setPolling(true);

        void run
          .pollUntilDone(
            [
              { data: fetchResult, query, error: fetchError },
              comparisonResult
                ? {
                    data: comparisonResult,
                    query: comparison?.query ?? null,
                    error: null,
                  }
                : null,
            ],
            startTime,
          )
          .then((outcome) => {
            if (!outcome) return;
            const [primary, comparisonPoll] = outcome.results;
            const latestPrimary = primary?.data ?? null;
            const latestPrimaryQuery = primary?.query ?? null;
            const latestPrimaryError = primary?.error ?? null;
            const latestComparison = comparisonPoll?.data ?? null;
            const latestComparisonQuery = comparisonPoll?.query ?? null;

            if (outcome.timedOut) {
              const primaryStillRunning =
                !latestPrimaryError && latestPrimary?.status === "running";
              if (primaryStillRunning) {
                finalize(
                  null,
                  latestPrimaryQuery,
                  getQueryTimeoutErrorMessage(
                    configToSubmit.dataset.type === "funnel",
                  ),
                  null,
                  latestComparisonQuery,
                  null,
                  true,
                );
              } else {
                finalize(
                  latestPrimary,
                  latestPrimaryQuery,
                  latestPrimaryError,
                  null,
                  latestComparisonQuery,
                  null,
                );
              }
              return;
            }

            const finalComparisonPayload =
              latestPrimary && previousForRequest
                ? computeExplorationComparisonPayload(
                    latestPrimary,
                    latestComparison,
                    configToSubmit,
                    previousForRequest,
                    (id) => getFactMetricById(id) ?? null,
                    // Same strategy as the sync path; the default
                    // calendar-year probe pairs weekday-shifted modes one
                    // bucket off.
                    getComparisonAlignmentStrategy(
                      modeForRequest ?? "previousPeriod",
                    ),
                  )
                : null;
            finalize(
              latestPrimary,
              latestPrimaryQuery,
              latestPrimaryError,
              finalComparisonPayload?.exploration ?? latestComparison,
              latestComparisonQuery,
              finalComparisonPayload
                ? {
                    bigNumberTrends: finalComparisonPayload.bigNumberTrends,
                    tableTrendsByRow: finalComparisonPayload.tableTrendsByRow,
                    previousPeriod: finalComparisonPayload.previousPeriod,
                  }
                : null,
            );
          });
        return;
      }

      finalize(fetchResult, query, fetchError);
    },
    [
      queryEnabled,
      draftExploreState,
      submittedPreviousTimeFrame,
      submittedComparisonMode,
      setSubmittedExploreState,
      fetchData,
      beginRun,
      onRunComplete,
      isManagedWarehouse,
      managedWarehouseUnavailable,
      trackingSource,
      isPassivePreview,
      getDatasourceById,
      getFactMetricById,
    ],
  );

  const registerFunnelAnalyzeCollapseHandler = useCallback(
    (fn: (() => void) | null) => {
      funnelAnalyzeCollapseRef.current = fn;
    },
    [],
  );

  const collapseFunnelStepsForAnalyze = useCallback(() => {
    funnelAnalyzeCollapseRef.current?.();
  }, []);

  const handleSubmit = useCallback(
    async (submitOptions?: {
      force?: boolean;
      config?: ExplorerDraftConfig;
      setDraft?: boolean;
    }) => {
      if (submitOptions?.setDraft && submitOptions.config) {
        skipNextAutoSubmitRef.current = true;
        setDraftExploreState(submitOptions.config);
      }

      if (submitOptions?.force) {
        await doSubmit({ cache: "never", config: submitOptions?.config });
      } else {
        await doSubmit({ cache: "preferred", config: submitOptions?.config });
      }
    },
    [doSubmit, setDraftExploreState],
  );

  /** Handle auto-submit based on needsFetch and needsUpdate */
  useEffect(() => {
    if (managedWarehouseUnavailable) return;
    if (!isSubmittable) return;
    if (skipNextAutoSubmitRef.current) {
      skipNextAutoSubmitRef.current = false;
      return;
    }
    const draftIsFunnel = cleanedDraftExploreState.dataset.type === "funnel";
    // Funnels on customer warehouses wait for a manual refresh instead of
    // auto-running an expensive query. Managed Warehouse stays auto-run.
    // `?run=1` opts that first load in (ready-made funnels from a journey).
    const forceFunnelAutoSubmit = consumeFunnelAutoSubmitRef.current;
    if (forceFunnelAutoSubmit && needsFetch && draftIsFunnel) {
      consumeFunnelAutoSubmitRef.current = false;
      collapseFunnelStepsForAnalyze();
    }
    const onlyComparisonChanged =
      baselineConfig !== null &&
      isEqual(
        toFetchKey(stripExplorerDraftFields(baselineConfig)),
        toFetchKey(cleanedDraftExploreState),
      );
    const deferUntilManualRefresh =
      draftIsFunnel &&
      !isManagedWarehouse &&
      needsFetch &&
      !onlyComparisonChanged &&
      !forceFunnelAutoSubmit;

    if (needsFetch) {
      if (isPassivePreview) {
        // Each submit cancels the in-flight poll, so a draft edit would drop
        // a running "Run query" result. Wait for it; this effect reruns when
        // polling ends and checks the cache for the latest draft.
        if (!polling) doSubmit({ cache: "required" });
      } else if (deferUntilManualRefresh) {
        setIsStale(true);
      } else if (
        baselineConfig &&
        journeyDiffersOnlyByPath(baselineConfig, cleanedDraftExploreState)
      ) {
        doSubmit({ cache: "preferred" });
      } else if (
        cleanedDraftExploreState.type === "sql" &&
        !isManagedWarehouse
      ) {
        // SQL on customer warehouses: apply cached viz results if present,
        // but don't kick off a new warehouse query on first Explore visit or
        // after SQL edits.
        doSubmit({ cache: "required" });
      } else {
        doSubmit();
      }
    } else if (needsUpdate && !needsFetch) {
      const submittedConfig: ExplorerDraftConfig =
        draftExploreState.previousTimeFrame
          ? {
              ...cleanedDraftExploreState,
              previousTimeFrame: draftExploreState.previousTimeFrame,
              comparisonMode,
            }
          : cleanedDraftExploreState;
      setSubmittedExploreState(submittedConfig);
    }
  }, [
    needsFetch,
    isPassivePreview,
    polling,
    needsUpdate,
    doSubmit,
    baselineConfig,
    cleanedDraftExploreState,
    draftExploreState.previousTimeFrame,
    comparisonMode,
    setSubmittedExploreState,
    isSubmittable,
    managedWarehouseUnavailable,
    isManagedWarehouse,
    collapseFunnelStepsForAnalyze,
  ]);

  /** Clear staleness when draft matches submitted (known state) */
  useEffect(() => {
    if (isStale && !needsFetch && !needsUpdate) {
      setIsStale(false);
    }
  }, [isStale, needsFetch, needsUpdate]);

  const createDefaultValue = useCallback(
    (datasetType: DatasetType): ProductAnalyticsValue => {
      return createEmptyValue(datasetType);
    },
    [],
  );

  const addValueToDataset = useCallback(
    (datasetType: DatasetType) => {
      if (!datasetTypeHasValues(datasetType)) return;
      setDraftExploreState((prev) => {
        if (
          !datasetHasValues(prev.dataset) ||
          prev.dataset.type !== datasetType
        ) {
          return prev;
        }
        const value = createDefaultValue(datasetType);

        // Generate unique name
        if (value.name) {
          value.name = generateUniqueValueName(value.name, prev.dataset.values);
        }

        // Pre-seed alwaysInlineFilter columns for fact_table values so the
        // user is prompted to fill them in (matches fact-metric authoring UX).
        if (prev.dataset.type === "fact_table" && prev.dataset.factTableId) {
          const ft = getFactTableById(prev.dataset.factTableId);
          if (ft) {
            value.rowFilters = getInitialInlineFilters(ft, value.rowFilters);
          }
        }

        // A second metric usually sits on another scale, so start it on its own chart
        const separateOnSecondMetric =
          prev.dataset.type === "metric" && prev.dataset.values.length === 1;

        return {
          ...prev,
          ...(separateOnSecondMetric && {
            chartSettings: { ...prev.chartSettings, separateValueCharts: true },
          }),
          dataset: {
            ...prev.dataset,
            values: [...prev.dataset.values, value],
          },
        } as ExplorationConfig;
      });
    },
    [createDefaultValue, setDraftExploreState, getFactTableById],
  );

  const ensureDefaultSqlExploreConfig = useCallback(() => {
    setDraftExploreState((prev) => withDefaultSqlRawTable(prev));
  }, [setDraftExploreState]);

  const updateValueInDataset = useCallback(
    (index: number, value: ProductAnalyticsValue) => {
      setDraftExploreState((prev) => {
        if (
          !datasetHasValues(prev.dataset) ||
          prev.dataset.type !== value.type
        ) {
          return prev;
        }
        return {
          ...prev,
          dataset: {
            ...prev.dataset,
            values: [
              ...prev.dataset.values.slice(0, index),
              value,
              ...prev.dataset.values.slice(index + 1),
            ],
          },
        } as ExplorationConfig;
      });
    },
    [setDraftExploreState],
  );

  const deleteValueFromDataset = useCallback(
    (index: number) => {
      setDraftExploreState((prev) => {
        if (!datasetHasValues(prev.dataset)) {
          return prev;
        }
        const newValues = [
          ...prev.dataset.values.slice(0, index),
          ...prev.dataset.values.slice(index + 1),
        ];
        return {
          ...prev,
          dataset: { ...prev.dataset, values: newValues },
        } as ExplorationConfig;
      });
    },
    [setDraftExploreState],
  );

  const updateTimestampColumn = useCallback(
    (column: string | null) => {
      setDraftExploreState((prev) => applyTimestampColumn(prev, column));
      if (!hasTimestampColumn(column)) {
        setComparisonExploration(null);
        setComparisonQuery(null);
        setComparisonComputed(null);
        setComparisonError(null);
      }
    },
    [setDraftExploreState],
  );

  const changeChartType = useCallback(
    (chartType: ExplorationConfig["chartType"]) => {
      if (
        isTimelessSqlExploration(draftExploreState) &&
        isTimeSeriesChart(chartType)
      ) {
        return;
      }
      if (trackingSource && draftExploreState.chartType !== chartType) {
        track("Product Analytics Explorer: Chart Type Changed", {
          source: trackingSource,
          type: draftExploreState.type,
          from_chart_type: draftExploreState.chartType,
          to_chart_type: chartType,
        });
      }
      setDraftExploreState((prev) => {
        let dimensions = prev.dimensions;
        let dataset = prev.dataset;

        if (chartType === "rawTable") {
          if (prev.type !== "sql" || prev.dataset.type !== "sql") return prev;
          // Dimensions and values stay on the draft so switching back to a
          // visualization restores them; `stripExplorerDraftFields` drops
          // them from every config sent to or persisted by the server.
          const { previousTimeFrame: _, comparisonMode: __, ...rest } = prev;
          return { ...rest, chartType };
        }

        if (
          prev.dataset.type === "sql" &&
          prev.chartType === "rawTable" &&
          prev.dataset.values.length === 0
        ) {
          dataset = {
            ...prev.dataset,
            values: [createEmptyValue("sql") as SqlValue],
          };
        }

        // Big Number: no dimensions; keep full dataset values unchanged
        if (chartType === "bigNumber") {
          dimensions = [];
          // Funnels don't carry `values` and the bigNumber chart doesn't
          // apply to them anyway; the FunnelGraphTypeSelector doesn't
          // expose bigNumber, but guard defensively in case it slips in.
          if (datasetHasValues(prev.dataset)) {
            const values = prev.dataset.values;
            if (values.length > 1) {
              dataset = {
                ...prev.dataset,
                values: values.slice(0, 1),
              } as ExplorationConfig["dataset"];
            }
          }
        } else {
          // Time-series charts (line, area) need date dimensions
          const timeSeriesChart =
            chartType === "line" ||
            chartType === "area" ||
            chartType === "timeseries-table";

          if (!timeSeriesChart) {
            dimensions = dimensions.filter((d) => d.dimensionType !== "date");
          } else if (!dimensions.some((d) => d.dimensionType === "date")) {
            dimensions = [
              {
                dimensionType: "date",
                column: "date",
                dateGranularity: "auto",
              },
              ...dimensions,
            ];
          }
        }
        return { ...prev, chartType, dimensions, dataset } as ExplorationConfig;
      });
    },
    [setDraftExploreState, trackingSource, draftExploreState],
  );

  const commitJourneyStep = useCallback(
    (value: string) => {
      setDraftExploreState((prev) => {
        if (prev.dataset.type !== "journey") return prev;
        if (
          !canInteractWithJourney(
            prev,
            submittedExploreState,
            loading || polling,
          )
        ) {
          return prev;
        }
        if (prev.dataset.path.length >= MAX_JOURNEY_PATH_LENGTH) return prev;
        return {
          ...prev,
          dataset: {
            ...prev.dataset,
            path: [...prev.dataset.path, { value }],
          },
        } as ExplorationConfig;
      });
    },
    [setDraftExploreState, submittedExploreState, loading, polling],
  );

  const clearJourneyAnchor = useCallback(() => {
    // Ignore pending results from the path that is being cleared.
    cancelRun();
    setPolling(false);
    setIsStale(false);
    hasEverFetchedRef.current = false;
    skipNextAutoSubmitRef.current = false;
    setExplorerState((prev) => {
      if (prev.draftState.type !== "journey") return prev;
      return {
        draftState: {
          ...prev.draftState,
          dataset: {
            ...prev.draftState.dataset,
            anchorStepValues: null,
            path: [],
          },
        },
        submittedState: null,
        exploration: null,
        error: null,
        errorKind: null,
        failedState: null,
        query: null,
      };
    });
  }, [cancelRun]);

  const popJourneyPath = useCallback(
    (index: number) => {
      setDraftExploreState((prev) => {
        if (prev.dataset.type !== "journey") return prev;
        return {
          ...prev,
          dataset: {
            ...prev.dataset,
            path: prev.dataset.path.slice(0, index),
          },
        } as ExplorationConfig;
      });
    },
    [setDraftExploreState],
  );

  const setSqlExploreMode = useCallback(
    (mode: SqlExploreMode) => {
      const { chartType, dataset } = draftExploreState;
      if (dataset.type !== "sql") return;
      if (mode === "rawTable") {
        if (chartType !== "rawTable") changeChartType("rawTable");
        return;
      }
      // Only the raw table needs a default chart; any other type is a chart
      // the user already picked, so leave it as-is.
      if (chartType !== "rawTable") return;
      changeChartType(
        hasTimestampColumn(dataset.timestampColumn) ? "line" : "table",
      );
    },
    [changeChartType, draftExploreState],
  );

  const clearAllDatasets = useCallback(
    (newDatasourceId?: string) => {
      setComparisonExploration(null);
      setComparisonQuery(null);
      setComparisonComputed(null);
      setComparisonError(null);
      // The exploration is being wiped, so any metric it was loaded from no
      // longer describes it. Leaving the link would offer to update a metric
      // on another datasource with an unrelated funnel.
      setLinkedFunnelMetricId(null);
      const datasourceId: string = newDatasourceId ?? datasources[0]?.id ?? "";
      setIsStale(false);
      if (datasourceId) {
        setDefaultDataSourceId(datasourceId);
      }

      if (
        trackingSource &&
        newDatasourceId &&
        newDatasourceId !== draftExploreState.datasource
      ) {
        const fromDs = getDatasourceById(draftExploreState.datasource);
        const toDs = getDatasourceById(newDatasourceId);
        track("Product Analytics Explorer: Datasource Changed", {
          source: trackingSource,
          type: draftExploreState.type,
          from_datasource_type: fromDs?.type ?? null,
          to_datasource_type: toDs?.type ?? null,
        });
      }

      setExplorerState((prev) => {
        const type = prev.draftState.dataset.type;
        const emptyDataset = createEmptyDataset(type);
        // Funnel/journey datasets seed their own shape in createEmptyDataset.
        // SQL starts without a value so raw query previews do not also run an
        // exploration query.
        const dataset =
          !datasetTypeHasValues(type) || type === "sql"
            ? emptyDataset
            : ({
                ...emptyDataset,
                values: [createDefaultValue(type)],
              } as ExplorationConfig["dataset"]);
        return {
          draftState: resetValueAxisLabelOnDatasetChange(prev.draftState, {
            ...stripExplorerDraftFields(initialConfig),
            datasource: datasourceId,
            dataset,
          } as ExplorerDraftConfig),
          submittedState: null,
          exploration: null,
          error: null,
          errorKind: null,
          failedState: null,
          query: null,
        };
      });
    },
    [
      createDefaultValue,
      datasources,
      getDatasourceById,
      initialConfig,
      setDefaultDataSourceId,
      trackingSource,
      draftExploreState.datasource,
      draftExploreState.type,
    ],
  );

  const value = useMemo<ExplorerContextValue>(
    () => ({
      draftExploreState,
      submittedExploreState,
      exploration: data,
      loading: loading || polling,
      error,
      queryPhase,
      commonColumns,
      getFullFactTableById,
      setDraftExploreState,
      handleSubmit,
      addValueToDataset,
      ensureDefaultSqlExploreConfig,
      setSqlExploreMode,
      updateValueInDataset,
      deleteValueFromDataset,
      updateTimestampColumn,
      changeChartType,
      isStale,
      needsFetch,
      needsUpdate,
      isSubmittable,
      missingInlineFilterValue,
      managedWarehouseUnavailable,
      clearAllDatasets,
      query,
      trackingSource,
      registerFunnelAnalyzeCollapseHandler,
      collapseFunnelStepsForAnalyze,
      commitJourneyStep,
      popJourneyPath,
      clearJourneyAnchor,
      linkedFunnelMetricId,
      setLinkedFunnelMetricId,
      funnelLinkIsDirty,
      compareEnabled,
      comparisonMode,
      submittedComparisonMode,
      submittedPreviousTimeFrame,
      comparisonExploration,
      comparisonQuery,
      comparisonComputed,
      comparisonError,
    }),
    [
      addValueToDataset,
      ensureDefaultSqlExploreConfig,
      setSqlExploreMode,
      changeChartType,
      clearAllDatasets,
      commonColumns,
      compareEnabled,
      comparisonMode,
      submittedComparisonMode,
      comparisonComputed,
      comparisonError,
      comparisonExploration,
      comparisonQuery,
      data,
      deleteValueFromDataset,
      draftExploreState,
      error,
      getFullFactTableById,
      queryPhase,
      handleSubmit,
      isStale,
      isSubmittable,
      missingInlineFilterValue,
      loading,
      polling,
      managedWarehouseUnavailable,
      needsFetch,
      needsUpdate,
      query,
      setDraftExploreState,
      submittedExploreState,
      submittedPreviousTimeFrame,
      trackingSource,
      registerFunnelAnalyzeCollapseHandler,
      collapseFunnelStepsForAnalyze,
      commitJourneyStep,
      popJourneyPath,
      clearJourneyAnchor,
      linkedFunnelMetricId,
      funnelLinkIsDirty,
      updateTimestampColumn,
      updateValueInDataset,
    ],
  );

  return (
    <ExplorerContext.Provider value={value}>
      {draftExploreState.dataset.type === "sql" ? (
        <SqlEditorProvider
          datasourceId={draftExploreState.datasource}
          sql={draftExploreState.dataset.sql}
          initialViewMode={
            hasExistingResults &&
            draftExploreState.dataset.sql.trim().length > 0 &&
            Object.keys(draftExploreState.dataset.columnTypes).length > 0
              ? "explore"
              : "dataset"
          }
        >
          {children}
        </SqlEditorProvider>
      ) : (
        children
      )}
    </ExplorerContext.Provider>
  );
}

export function useExplorerContext(): ExplorerContextValue {
  const ctx = useContext(ExplorerContext);
  if (!ctx) {
    throw new Error(
      "useExplorerContext must be used within an ExplorerProvider",
    );
  }
  return ctx;
}

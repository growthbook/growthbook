import { Flex } from "@radix-ui/themes";
import { ReactNode, useMemo } from "react";
import { createPortal } from "react-dom";
import {
  DashboardBlockInterface,
  ProductAnalyticsExplorationBlockType,
  blockUsesDashboardDateControl,
  getEffectiveExplorationConfig,
  getExplorationDateControlFingerprint,
  resolveBlockComparison,
  resolveComparisonMode,
  getComparisonAlignmentStrategy,
  computeExplorationComparisonPayload,
  DashboardBlockInterfaceOrData,
  resolveComparisonPreviousTimeFrame,
} from "shared/enterprise";
import { isEqual } from "lodash";
import { ComparisonMode, ExplorationConfig } from "shared/validators";
import { PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS } from "shared/constants";
import { isManagedWarehousePendingQueryError } from "shared/util";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { isTableChartType } from "@/enterprise/components/ProductAnalytics/util";
import { useDefinitions } from "@/services/DefinitionsContext";
import ExplorerChart from "@/enterprise/components/ProductAnalytics/MainSection/ExplorerChart";
import ExplorerDataTable from "@/enterprise/components/ProductAnalytics/MainSection/ExplorerDataTable";
import ComparisonErrorCallout from "@/enterprise/components/ProductAnalytics/MainSection/ComparisonErrorCallout";
import ManagedWarehouseNoEventsCallout from "@/components/ManagedWarehouse/ManagedWarehouseNoEventsCallout";
import LoadingSpinner from "@/components/LoadingSpinner";
import Callout from "@/ui/Callout";
import Tooltip from "@/ui/Tooltip";
import Button from "@/ui/Button";
import { BLOCK_TYPE_INFO } from "@/enterprise/components/Dashboards/DashboardEditor/dashboardBlockTypes";
import { useBlockAnnotations } from "@/enterprise/components/Dashboards/DashboardComments";
import { TileResult, useTileResult } from "./useTileResult";
import { BlockProps } from ".";

const RESULTS_REMOVED_MESSAGE = `Results are removed after ${PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS} days.`;

type ExplorationBlockInterface = Extract<
  DashboardBlockInterface,
  { type: ProductAnalyticsExplorationBlockType }
>;

type TileSettings = {
  block: DashboardBlockInterfaceOrData<ExplorationBlockInterface>;
  // The block's config, with the dashboard's dates when it follows them
  config: ExplorationConfig | null;
  compareEnabled: boolean;
  comparisonMode: ComparisonMode;
  usesDashboardDateRange: boolean;
};

export default function ProductAnalyticsExplorerBlock({
  block,
  dashboardGlobalControls,
  dashboardComparison,
  selfUpdate = false,
  headerActionSlot = null,
}: BlockProps<ExplorationBlockInterface>) {
  const dateControlledBlock = blockUsesDashboardDateControl(block)
    ? block
    : null;
  const config = useMemo(
    () =>
      block.config && dashboardGlobalControls && dateControlledBlock
        ? getEffectiveExplorationConfig(dateControlledBlock, {
            globalControls: dashboardGlobalControls,
          })
        : (block.config ?? null),
    [block.config, dashboardGlobalControls, dateControlledBlock],
  );
  // Pass the dashboard, or a dashboard-wide comparison renders as primary-only.
  // The previous-period exploration is a separate entity produced on refresh.
  const comparison = resolveBlockComparison(block, {
    comparison: dashboardComparison,
  });
  const settings: TileSettings = {
    block,
    config,
    compareEnabled: !!comparison?.enabled,
    comparisonMode: comparison
      ? resolveComparisonMode(comparison)
      : "previousPeriod",
    // A block only tracks the dashboard date control when it hasn't opted out.
    usesDashboardDateRange:
      !!dateControlledBlock && Boolean(dashboardGlobalControls?.dateRange),
  };

  const { getDatasourceById } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const datasource = config ? getDatasourceById(config.datasource) : null;
  const canRun =
    selfUpdate &&
    !!config &&
    !!datasource &&
    permissionsUtil.canRunProductAnalyticsExplorationQueries(
      datasource,
      config.type,
    );
  // Why this viewer can't run the block, shown in the empty state and on the
  // disabled Update
  const blockedReason = canRun
    ? null
    : !config
      ? "This block has no settings yet. Ask someone who can edit this dashboard to set it up."
      : !datasource
        ? "The Data Source for this block can't be found."
        : "Ask someone who can run queries on this Data Source to update this block.";
  const { state, run } = useTileResult({
    config,
    previousTimeFrame:
      config && comparison?.enabled
        ? resolveComparisonPreviousTimeFrame(config.dateRange, comparison)
        : null,
    comparisonMode: settings.comparisonMode,
    stored: block.explorerAnalysisId || null,
    storedComparison:
      (settings.compareEnabled && block.comparisonExplorerAnalysisId) || null,
    // Only a self-updating tile starts a never-saved block from the cache
    readCache: selfUpdate,
  });

  const expired = state.status === "miss" && state.expired;
  const emptyMessage = expired ? RESULTS_REMOVED_MESSAGE : "No results yet.";

  const needsRun = (message: string) => (
    <TilePrompt status={datasource ? "info" : "warning"}>
      {message}{" "}
      {blockedReason ?? (
        <>
          Click <strong>Update</strong> to run this block.
        </>
      )}
    </TilePrompt>
  );

  return (
    <>
      {headerActionSlot &&
        createPortal(
          // On a wrapper, since a disabled button takes no hover or focus;
          // the wrapper takes focus instead, named with the reason so screen
          // readers announce it
          <Tooltip content={blockedReason} enabled={!!blockedReason}>
            <Flex
              mr="2"
              tabIndex={blockedReason ? 0 : undefined}
              role={blockedReason ? "group" : undefined}
              aria-label={
                blockedReason
                  ? `Update unavailable: ${blockedReason}`
                  : undefined
              }
            >
              <Button
                variant="outline"
                size="sm"
                onClick={run}
                disabled={!canRun}
                // Each tile has its own Update; name the block for screen
                // readers, with the visible label first so voice control matches
                aria-label={`Update: ${block.title || BLOCK_TYPE_INFO[block.type].name}`}
              >
                Update
              </Button>
            </Flex>
          </Tooltip>,
          headerActionSlot,
        )}
      {state.status === "loading" ? (
        <LoadingSpinner />
      ) : state.status === "stillRunning" ? (
        <TilePrompt>
          This block&apos;s query is still running. Check back in a few minutes.
        </TilePrompt>
      ) : state.status === "error" ? (
        isManagedWarehousePendingQueryError(state.error) ? (
          <Flex justify="center" p="4">
            <ManagedWarehouseNoEventsCallout size="sm" />
          </Flex>
        ) : (
          <TilePrompt status="error">{state.error}</TilePrompt>
        )
      ) : (
        <TileBody
          settings={settings}
          result={state.status === "ready" ? state.result : null}
          emptyState={
            selfUpdate ? (
              needsRun(emptyMessage)
            ) : expired ? (
              <TilePrompt>
                {RESULTS_REMOVED_MESSAGE} Click <strong>Update</strong> to run
                this block again.
              </TilePrompt>
            ) : (
              <TilePrompt>
                Click <strong>Update</strong> to generate the necessary data.
              </TilePrompt>
            )
          }
          staleState={
            selfUpdate ? (
              needsRun("The dashboard dates changed since this block last ran.")
            ) : (
              <TilePrompt>
                Global controls changed. Click <strong>Update</strong> to
                refresh this block.
              </TilePrompt>
            )
          }
        />
      )}
    </>
  );
}

function TilePrompt({
  status = "info",
  children,
}: {
  status?: "info" | "warning" | "error";
  children: ReactNode;
}) {
  return (
    <Flex direction="column" align="center" p="4">
      <Callout status={status} contentAlign="center">
        {children}
      </Callout>
    </Flex>
  );
}

function TileBody({
  settings,
  result,
  emptyState,
  staleState,
}: {
  settings: TileSettings;
  result: TileResult | null;
  emptyState: ReactNode;
  staleState: ReactNode;
}) {
  const { block, config, compareEnabled, comparisonMode } = settings;
  const { getFactMetricById } = useDefinitions();
  const annotations = useBlockAnnotations("id" in block ? block.id : undefined);
  const exploration = result?.exploration ?? null;
  // A comparison still running has no rows yet, and the payload would fill
  // them with zeros, so it waits until it finishes.
  const rawComparison =
    result?.comparison?.status === "ready" &&
    result.comparison.exploration.status !== "running"
      ? result.comparison.exploration
      : null;
  const submittedConfig = config ?? exploration?.config ?? null;
  // The resolved previous window lives on the comparison exploration's config.
  const submittedPreviousTimeFrame = rawComparison?.config?.dateRange ?? null;
  const submittedExplorationConfig = exploration?.config;
  const hasStaleDashboardDateResults = useMemo(
    () =>
      settings.usesDashboardDateRange &&
      submittedConfig !== null &&
      submittedExplorationConfig !== undefined &&
      !isEqual(
        getExplorationDateControlFingerprint(submittedConfig),
        getExplorationDateControlFingerprint(submittedExplorationConfig),
      ),
    [
      settings.usesDashboardDateRange,
      submittedConfig,
      submittedExplorationConfig,
    ],
  );
  // Dashboard blocks fetch the primary + previous explorations directly,
  // bypassing the Explorer, which builds its comparison payload via
  // computeExplorationComparisonPayload (densified rows + trends). Recreate
  // that payload here with the same shared helper so the dashboard matches the
  // Explorer: empty previous periods get a row per bucket instead of
  // triggering the "no data, nothing to compare" message, and big-number /
  // table trends are computed identically.
  const comparisonPayload = useMemo(() => {
    if (
      !compareEnabled ||
      !exploration ||
      !submittedConfig ||
      !submittedPreviousTimeFrame
    ) {
      return null;
    }
    return computeExplorationComparisonPayload(
      exploration,
      rawComparison,
      submittedConfig,
      submittedPreviousTimeFrame,
      (id) => getFactMetricById(id) ?? null,
      getComparisonAlignmentStrategy(comparisonMode),
    );
  }, [
    compareEnabled,
    exploration,
    rawComparison,
    submittedConfig,
    submittedPreviousTimeFrame,
    comparisonMode,
    getFactMetricById,
  ]);
  // Use the densified comparison exploration from the payload (matching the
  // Explorer) rather than the raw fetched one.
  const comparisonExploration = comparisonPayload?.exploration ?? null;

  if (!exploration) return <>{emptyState}</>;
  if (exploration.status === "running") return <LoadingSpinner />;
  if (hasStaleDashboardDateResults) return <>{staleState}</>;

  const error = exploration.error || null;
  return (
    <Flex direction="column" gap="2" style={{ height: "100%", minHeight: 0 }}>
      {result?.update?.status === "failed" ? (
        <Callout status="error" size="sm">
          Update failed, so this shows the earlier result: {result.update.error}
        </Callout>
      ) : result?.update?.status === "stillRunning" ? (
        <Callout status="info" size="sm">
          This Update is still running, so this shows the earlier result. Check
          back in a few minutes.
        </Callout>
      ) : null}
      {!compareEnabled ? null : result?.comparison?.status === "failed" ? (
        <ComparisonErrorCallout error={result.comparison.error} />
      ) : result?.comparison?.status === "stillRunning" ? (
        <Callout status="info" size="sm">
          The comparison period is still running, so only the current period is
          shown. Check back in a few minutes.
        </Callout>
      ) : null}
      {isTableChartType(block.config?.chartType) ? (
        <ExplorerDataTable
          exploration={exploration}
          comparisonExploration={comparisonExploration}
          compareEnabled={compareEnabled}
          comparisonMode={compareEnabled ? comparisonMode : null}
          serverTableTrendsByRow={comparisonPayload?.tableTrendsByRow ?? null}
          error={error}
          submittedExploreState={submittedConfig ?? exploration.config}
          hasChart={false}
          query={result?.query ?? null}
        />
      ) : (
        <ExplorerChart
          exploration={exploration}
          comparisonExploration={comparisonExploration}
          compareEnabled={compareEnabled}
          submittedPreviousTimeFrame={submittedPreviousTimeFrame}
          submittedComparisonMode={compareEnabled ? comparisonMode : null}
          serverBigNumberTrends={comparisonPayload?.bigNumberTrends ?? null}
          error={error}
          loading={false}
          submittedExploreState={submittedConfig ?? exploration.config}
          annotations={annotations}
        />
      )}
    </Flex>
  );
}

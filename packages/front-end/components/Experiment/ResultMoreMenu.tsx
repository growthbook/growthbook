import { Fragment, ReactElement, useState, useCallback, useMemo } from "react";
import { BsThreeDotsVertical } from "react-icons/bs";
import { Queries } from "shared/types/query";
import {
  ExperimentReportResultDimension,
  ExperimentReportVariation,
} from "shared/types/report";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import { restoreOpenAdjustedCI } from "shared/experiments";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { IconButton } from "@radix-ui/themes";
import { Parser } from "json2csv";
import { useAuth } from "@/services/auth";
import {
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/ui/DropdownMenu";
import AsyncQueriesModal from "@/components/Queries/AsyncQueriesModal";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import {
  getIsExperimentIncludedInIncrementalRefresh,
  getPipelineSettingsAfterReenablingExperiment,
  getResultMetricDisplayName,
} from "@/services/experiments";
import { useDefinitions } from "@/services/DefinitionsContext";
import Badge from "@/ui/Badge";
import { useUser } from "@/services/UserContext";
import { useIncrementalPipelineUnsupportedReason } from "@/hooks/useIncrementalPipelineUnsupportedReason";
import { useSnapshot } from "./SnapshotProvider";

export function canShowRefreshMenuItem({
  forceRefresh,
  datasource,
  canRunExperimentQueries,
}: {
  forceRefresh?: () => Promise<void>;
  datasource?: DataSourceInterfaceWithParams | null;
  canRunExperimentQueries: boolean;
}): boolean {
  if (!forceRefresh) return false;
  if (!datasource) return false;
  if (!canRunExperimentQueries) return false;
  return true;
}

export function shouldOfferMenuRefresh({
  isIncremental,
  dimension,
  overallNeedsFullRefresh,
}: {
  isIncremental: boolean;
  dimension?: string;
  overallNeedsFullRefresh: boolean;
}): boolean {
  if (isIncremental && dimension) return false;
  if (overallNeedsFullRefresh) return false;
  return true;
}

export function isExperimentExcludedFromIncrementalRefresh({
  datasource,
  experimentId,
}: {
  datasource?: DataSourceInterfaceWithParams | null;
  experimentId?: string;
}): boolean {
  if (!datasource || !experimentId) return false;
  return (
    datasource.settings?.pipelineSettings?.mode === "incremental" &&
    datasource.settings?.pipelineSettings?.excludedExperimentIds?.includes(
      experimentId,
    ) === true
  );
}

export function canShowReenableIncrementalRefresh({
  datasource,
  experimentId,
  canUpdateDataSourceSettings,
}: {
  datasource?: DataSourceInterfaceWithParams | null;
  experimentId?: string;
  canUpdateDataSourceSettings: boolean;
}): boolean {
  if (!datasource || !experimentId) return false;
  if (!canUpdateDataSourceSettings) return false;
  return isExperimentExcludedFromIncrementalRefresh({
    datasource,
    experimentId,
  });
}

export default function ResultMoreMenu({
  experiment,
  editMetrics,
  hasData,
  supportsNotebooks,
  notebookUrl,
  notebookFilename,
  forceRefresh,
  forceRefreshDisabledReason,
  actionsDisabledReason,
  results,
  metrics,
  variations,
  trackingKey,
  dimension,
  datasource,
  project,
  legacyQueries,
  legacyQueryError,
  onAddToDashboard,
  canEditMetrics,
  editMetricsLabel = "Add / remove metrics",
}: {
  experiment?: ExperimentInterfaceStringDates;
  editMetrics?: () => void;
  hasData?: boolean;
  supportsNotebooks?: boolean;
  notebookUrl: string;
  notebookFilename: string;
  forceRefresh?: () => Promise<void>;
  // When set, the "Re-run all queries" item is shown but disabled with this tooltip
  forceRefreshDisabledReason?: string;
  // When set, every item except "View queries" is disabled with this reason —
  // the Findings view acts on the All Results snapshot, not its own.
  actionsDisabledReason?: string;
  results?: ExperimentReportResultDimension[];
  metrics?: string[];
  variations?: ExperimentReportVariation[];
  trackingKey?: string;
  dimension?: string;
  datasource?: DataSourceInterfaceWithParams | null;
  project?: string;
  legacyQueries?: Queries;
  legacyQueryError?: string;
  onAddToDashboard?: () => void;
  canEditMetrics?: boolean;
  editMetricsLabel?: string;
}) {
  const { apiCall } = useAuth();
  const permissionsUtil = usePermissionsUtil();
  const { mutateDefinitions } = useDefinitions();
  const { hasCommercialFeature } = useUser();
  const canEdit =
    canEditMetrics ?? permissionsUtil.canViewExperimentModal(project);

  const { latestSummary: latest, snapshot } = useSnapshot();

  const canDownloadJupyterNotebook =
    hasData && supportsNotebooks && notebookUrl && notebookFilename;

  const isBandit = experiment?.type === "multi-armed-bandit";
  const isHoldout = experiment?.type === "holdout";

  const isExperimentIncludedInIncrementalRefresh = experiment
    ? getIsExperimentIncludedInIncrementalRefresh(
        datasource ?? undefined,
        experiment.id,
        experiment.type,
      )
    : false;

  // An experiment that is unsupported by Incremental Pipeline mode
  // will always do a full rescan.
  // So Full Refresh does not apply.
  const incrementalPipelineUnsupportedReason =
    useIncrementalPipelineUnsupportedReason(experiment);
  const runsIncrementalRefresh =
    isExperimentIncludedInIncrementalRefresh &&
    !incrementalPipelineUnsupportedReason;

  const experimentExcludedFromIncrementalRefresh =
    isExperimentExcludedFromIncrementalRefresh({
      datasource,
      experimentId: experiment?.id,
    });

  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [queriesModalOpen, setQueriesModalOpen] = useState(false);

  const { getExperimentMetricById, getDimensionById, ready } = useDefinitions();

  const rerunAllQueriesText = runsIncrementalRefresh
    ? "Full refresh"
    : !hasData
      ? "Force update"
      : "Re-run all queries";

  const dimensionName = dimension
    ? getDimensionById(dimension)?.name ||
      dimension?.split(":")?.[1] ||
      dimension
    : null;

  // Export CSV: Downloads experiment results as CSV with all metric stats
  const handleDownloadCSV = useCallback(() => {
    if (!results || !variations || !metrics || !ready) return;

    type CsvRow = {
      date?: string;
      dimension?: string;
      metric?: string;
      variation?: string;
      riskOfChoosing?: number;
      users?: number;
      totalValue?: number;
      perUserValue?: number;
      perUserValueStdDev?: number | null;
      chanceToBeatControl?: number | null;
      percentChange?: number | null;
      percentChangePValue?: number | null;
      percentChangePValueAdjusted?: number | null;
      percentChangeCILower?: number | null;
      percentChangeCIUpper?: number | null;
      percentChangeCILowerAdjusted?: number | null;
      percentChangeCIUpperAdjusted?: number | null;
    };

    const csvRows: CsvRow[] = [];
    const resultsCopy = [...results];

    if (dimension?.substring(0, 8) === "pre:date") {
      resultsCopy.sort((a, b) => a.name.localeCompare(b.name));
    }

    resultsCopy.forEach((result) => {
      metrics.forEach((metricId) => {
        result.variations.forEach((variation, index) => {
          const storedStats = variation.metrics[metricId];
          if (!storedStats) return;
          const stats = restoreOpenAdjustedCI(storedStats);

          const metricName = getResultMetricDisplayName(
            metricId,
            getExperimentMetricById,
          );

          csvRows.push({
            ...(dimensionName && { [dimensionName]: result.name }),
            metric: metricName,
            variation: variations[index].name,
            riskOfChoosing: 0,
            users: stats.users,
            totalValue: stats.value,
            perUserValue: stats.cr,
            perUserValueStdDev: stats.stats?.stddev || null,
            chanceToBeatControl: stats.chanceToWin ?? null,
            percentChange: stats.expected || null,
            percentChangePValue: stats.pValue ?? null,
            percentChangePValueAdjusted: stats.pValueAdjusted ?? null,
            percentChangeCILower: stats.ci?.[0] || null,
            percentChangeCIUpper: stats.ci?.[1] || null,
            percentChangeCILowerAdjusted: stats.ciAdjusted?.[0] ?? null,
            percentChangeCIUpperAdjusted: stats.ciAdjusted?.[1] ?? null,
          });
        });
      });
    });

    if (csvRows.length === 0) return;

    try {
      const json2csvParser = new Parser();
      const csv = json2csvParser.parse(csvRows);
      const blob = new Blob([csv], { type: "text/csv" });
      const url = window.URL.createObjectURL(blob);
      const el = document.createElement("a");
      el.href = url;
      el.download = trackingKey
        ? `${trackingKey}${dimensionName ? `-${dimensionName}` : ""}.csv`
        : "results.csv";
      el.click();
      window.URL.revokeObjectURL(url);
    } catch (e) {
      console.error(e);
    }
  }, [
    results,
    variations,
    metrics,
    ready,
    dimension,
    dimensionName,
    getExperimentMetricById,
    trackingKey,
  ]);

  // Download Notebook: Generates and downloads a Jupyter notebook with experiment results
  const handleDownloadNotebook = useCallback(async () => {
    if (!canDownloadJupyterNotebook) return;

    const res = await apiCall<{ notebook: string }>(notebookUrl, {
      method: "POST",
    });

    const url = URL.createObjectURL(
      new Blob([res.notebook], {
        type: "application/json",
      }),
    );

    const name = notebookFilename
      .replace(/[^a-zA-Z0-9_-]+/g, "")
      .replace(/[-]+/g, "_")
      .replace(/[_]{2,}/g, "_");

    const d = new Date().toISOString().slice(0, 10).replace(/-/g, "_");

    const el = document.createElement("a");
    el.href = url;
    el.download = `${name}_${d}.ipynb`;
    el.click();
    URL.revokeObjectURL(url);
  }, [canDownloadJupyterNotebook, notebookUrl, notebookFilename, apiCall]);

  // View Queries: Opens modal showing all async queries for this experiment
  const handleViewQueries = useCallback(() => {
    setQueriesModalOpen(true);
    setDropdownOpen(false);
  }, []);

  // Re-enable Incremental Refresh: drops the experiment from the exclusion
  // list and (if the datasource defaults to ephemeral) adds it to the
  // opt-in list.
  const handleReenableIncrementalRefresh = useCallback(async () => {
    if (!datasource || !experiment) return;

    const pipelineSettings = getPipelineSettingsAfterReenablingExperiment(
      datasource.settings.pipelineSettings,
      experiment.id,
    );

    await apiCall(`/datasource/${datasource.id}`, {
      method: "PUT",
      body: JSON.stringify({
        settings: {
          ...datasource.settings,
          pipelineSettings,
        },
      }),
    });
    mutateDefinitions();
    setDropdownOpen(false);
  }, [datasource, experiment, apiCall, mutateDefinitions]);

  // Re-run All Queries / Full Refresh: Re-runs all queries or performs full refresh (with confirmation for incremental refresh)
  const handleForceRefresh = useCallback(async () => {
    if (!forceRefresh) return;
    await forceRefresh();
    setDropdownOpen(false);
  }, [forceRefresh]);

  const { queryStrings, error } = useMemo(() => {
    // Use props if provided (for reports), otherwise use snapshot context (for experiments)
    if (legacyQueries !== undefined || legacyQueryError !== undefined) {
      return {
        queryStrings: legacyQueries?.map((q) => q.query) || [],
        error: legacyQueryError,
      };
    }
    const usingSnapshot = latest?.status === "error" && !!snapshot;
    const error = usingSnapshot ? snapshot?.error : latest?.error;
    const queryStrings = usingSnapshot
      ? (snapshot?.queries || []).map((q) => q.query)
      : (latest?.queries || []).map((q) => q.query);
    return { queryStrings, error };
  }, [snapshot, latest, legacyQueries, legacyQueryError]);

  const menuItemGroups = [
    {
      key: "queries",
      items: [
        queryStrings.length > 0 ? (
          <DropdownMenuItem key="view-queries" onClick={handleViewQueries}>
            View queries
            <Badge
              variant="soft"
              radius="full"
              label={String(queryStrings.length)}
              ml="2"
              color={error ? "red" : undefined}
            />
          </DropdownMenuItem>
        ) : null,
        canShowRefreshMenuItem({
          forceRefresh,
          datasource,
          canRunExperimentQueries:
            (datasource &&
              permissionsUtil.canRunExperimentQueries(datasource)) ??
            false,
        }) ? (
          <DropdownMenuItem
            key="refresh"
            onClick={handleForceRefresh}
            disabled={!!forceRefreshDisabledReason || !!actionsDisabledReason}
            tooltip={forceRefreshDisabledReason ?? actionsDisabledReason}
            confirmation={
              runsIncrementalRefresh
                ? {
                    confirmationTitle: "Full Refresh",
                    cta: "I understand",
                    submit: async () => {
                      if (forceRefresh) {
                        await forceRefresh();
                        setDropdownOpen(false);
                      }
                    },
                    getConfirmationContent: async () => (
                      <>
                        This experiment has Pipeline Mode enabled.
                        <br />
                        <br />
                        Fully refreshing the experiment will re-scan the data
                        source from the beginning of the experiment, instead of
                        scanning only new data.
                      </>
                    ),
                  }
                : undefined
            }
          >
            {rerunAllQueriesText}
          </DropdownMenuItem>
        ) : null,
        canShowReenableIncrementalRefresh({
          datasource,
          experimentId: experiment?.id,
          canUpdateDataSourceSettings:
            (datasource &&
              permissionsUtil.canUpdateDataSourceSettings(datasource)) ??
            false,
        }) && experimentExcludedFromIncrementalRefresh ? (
          <DropdownMenuItem
            key="reenable-incremental-refresh"
            onClick={handleReenableIncrementalRefresh}
            disabled={!!actionsDisabledReason}
            tooltip={actionsDisabledReason}
          >
            Re-enable incremental refresh
          </DropdownMenuItem>
        ) : null,
      ],
    },
    {
      key: "metrics",
      items: [
        canEdit && editMetrics && !isBandit ? (
          <DropdownMenuItem
            key="edit-metrics"
            disabled={!!actionsDisabledReason}
            tooltip={actionsDisabledReason}
            onClick={() => {
              editMetrics();
              setDropdownOpen(false);
            }}
          >
            {editMetricsLabel}
          </DropdownMenuItem>
        ) : null,
      ],
    },
    {
      key: "exports",
      items: [
        results &&
        onAddToDashboard &&
        hasCommercialFeature("dashboards") &&
        !isHoldout ? (
          <DropdownMenuItem
            key="add-to-dashboard"
            disabled={!!actionsDisabledReason}
            tooltip={actionsDisabledReason}
            onClick={() => {
              onAddToDashboard();
              setDropdownOpen(false);
            }}
          >
            Add to Dashboard...
          </DropdownMenuItem>
        ) : null,
        canDownloadJupyterNotebook ? (
          <DropdownMenuItem
            key="download-notebook"
            onClick={handleDownloadNotebook}
            disabled={!!actionsDisabledReason}
            tooltip={actionsDisabledReason}
          >
            Download notebook
          </DropdownMenuItem>
        ) : null,
        results ? (
          <DropdownMenuItem
            key="export-csv"
            onClick={handleDownloadCSV}
            disabled={!!actionsDisabledReason}
            tooltip={actionsDisabledReason}
          >
            Export CSV
          </DropdownMenuItem>
        ) : null,
      ],
    },
  ]
    .map((group) => ({
      ...group,
      items: group.items.filter((item): item is ReactElement => item !== null),
    }))
    .filter((group) => group.items.length > 0);

  if (menuItemGroups.length === 0) return null;

  return (
    <>
      <DropdownMenu
        trigger={
          <IconButton
            variant="ghost"
            color="gray"
            radius="full"
            size="3"
            highContrast
            aria-label="More results actions"
          >
            <BsThreeDotsVertical size={18} />
          </IconButton>
        }
        open={dropdownOpen}
        onOpenChange={(o) => {
          setDropdownOpen(!!o);
        }}
        menuPlacement="end"
        variant="soft"
      >
        <DropdownMenuGroup>
          {menuItemGroups.map((group, index) => (
            <Fragment key={group.key}>
              {group.items}
              {index < menuItemGroups.length - 1 ? (
                <DropdownMenuSeparator />
              ) : null}
            </Fragment>
          ))}
        </DropdownMenuGroup>
      </DropdownMenu>
      {queriesModalOpen && queryStrings.length > 0 && (
        <AsyncQueriesModal
          close={() => setQueriesModalOpen(false)}
          queries={queryStrings}
          savedQueries={[]}
          error={error}
        />
      )}
    </>
  );
}

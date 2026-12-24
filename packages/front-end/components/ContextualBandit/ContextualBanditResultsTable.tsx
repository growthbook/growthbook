// TODO(holdout-v1.5): attach holdout-vs-bandit comparison view and EDF recommendations here.
import { Fragment, ReactNode, useEffect, useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { getValidDate } from "shared/dates";
import { ApiContextualBanditInterface } from "shared/validators";
import {
  expandMetricGroups,
  conditionFromLeafClauses,
  classifyUnknownVariations,
  getMetricLink,
  isActiveVariation,
  isDeactivatedVariation,
} from "shared/experiments";
import type {
  ContextualBanditResultsLeaf,
  ContextualLeafClause,
  UnknownVariationCause,
} from "shared/experiments";
import {
  getIdentifierDisplayName,
  getUnitDisplayName,
} from "@/services/experiments";
import Text from "@/ui/Text";
import Callout from "@/ui/Callout";
import { DocLink } from "@/components/DocLink";
import HelperText from "@/ui/HelperText";
import Metadata from "@/ui/Metadata";
import Heading from "@/ui/Heading";
import Heatmap, { HeatmapColumn, HeatmapRow } from "@/ui/Heatmap";
import VariationNumber from "@/ui/VariationNumber";
import OutdatedBadge from "@/components/OutdatedBadge";
import Tooltip from "@/ui/Tooltip";
import SegmentedControl from "@/ui/SegmentedControl";
import { useDefinitions } from "@/services/DefinitionsContext";
import { getExperimentMetricFormatter } from "@/services/metrics";
import { useCurrency } from "@/hooks/useCurrency";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useContextualBanditSnapshot } from "@/components/ContextualBandit/ContextualBanditSnapshotProvider";
import StatusErrorCallout from "@/components/ContextualBandit/StatusErrorCallout";
import { useContextualBanditQueries } from "@/hooks/useContextualBanditQueries";
import ConditionDisplay from "@/components/Features/ConditionDisplay";
import ContextualBanditAttributeTable from "@/components/ContextualBandit/ContextualBanditAttributeTable";
import ContextualBanditOverviewTable from "@/components/ContextualBandit/ContextualBanditOverviewTable";
import QueriesLastRun from "@/components/Queries/QueriesLastRun";
import AsyncQueriesModal from "@/components/Queries/AsyncQueriesModal";
import RunQueriesButton, {
  getQueryStatus,
} from "@/components/Queries/RunQueriesButton";
import ResultMoreMenu from "@/components/Experiment/ResultMoreMenu";

const numberFormatter = Intl.NumberFormat();

type ComparisonMode = "weights" | "means" | "units";

const EMPTY_SNAPSHOT_NOTICE =
  "Contextual bandit results are not available for this snapshot yet. Run or refresh results to compute weights per context.";
const EXPLORING_NOTICE =
  "This Contextual Bandit is in its exploratory stage. Updating results recomputes stats but does not change variation weights — weights stay evenly split until the exploratory stage ends.";
const EMPTY_SNAPSHOT_EXPLORING_NOTICE =
  "This Contextual Bandit is in its exploratory stage, so weights stay evenly split until the exploratory stage ends. Run or refresh results to compute stats.";

function getResultsNotice(
  hasTableData: boolean,
  isExploring: boolean,
): string | null {
  if (!hasTableData) {
    return isExploring
      ? EMPTY_SNAPSHOT_EXPLORING_NOTICE
      : EMPTY_SNAPSHOT_NOTICE;
  }
  return isExploring ? EXPLORING_NOTICE : null;
}

function shouldShowUpdateMessage(message: string | null | undefined): boolean {
  if (!message?.trim()) return false;
  return message.trim().toLowerCase() !== "successfully updated";
}

function LeafContextsLabel({ clauses }: { clauses: ContextualLeafClause[] }) {
  const condition = useMemo(
    () => JSON.stringify(conditionFromLeafClauses(clauses)),
    [clauses],
  );

  if (!clauses.length || condition === "{}") {
    return (
      <Text size="md" color="text-low">
        All contexts
      </Text>
    );
  }

  return <ConditionDisplay condition={condition} />;
}

function leafCellValues(
  leaf: ContextualBanditResultsLeaf,
  mode: ComparisonMode,
  numVariations: number,
): (number | null)[] {
  return Array.from({ length: numVariations }, (_, i) => {
    const v = leaf.variations[i];
    if (!v) return null;
    const value =
      mode === "means"
        ? v.mean
        : mode === "units"
          ? v.users
          : (v.weight ?? v.bestArmProbability);
    return value !== undefined && value !== null ? Number(value) : null;
  });
}

function leafTotalSampleSize(leaf: ContextualBanditResultsLeaf): number {
  return leaf.variations.reduce((sum, v) => sum + (v.users ?? 0), 0);
}

function formatWeight(value: number): string {
  if (value > 0 && value < 0.01) return "< 1%";
  const rounded = Math.round(value * 100) / 100;
  return new Intl.NumberFormat(undefined, {
    style: "percent",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(rounded);
}

function formatModeValue(value: number, mode: ComparisonMode): string {
  if (Number.isNaN(value)) return "—";
  if (mode === "weights") return formatWeight(value);
  if (mode === "units") return numberFormatter.format(Math.round(value));
  return new Intl.NumberFormat(undefined, {
    maximumSignificantDigits: 3,
  }).format(value);
}

function CommaCodeList({ vals }: { vals: string[] }) {
  return (
    <>
      {vals.map((v, i) => (
        <Fragment key={v}>
          {i > 0 && ", "}
          <code>{v}</code>
        </Fragment>
      ))}
    </>
  );
}

function unknownVariationHint(cause: UnknownVariationCause): ReactNode {
  switch (cause.kind) {
    case "empty":
      return (
        <>
          is <code>NULL</code> or blank; return a configured variation key
          instead.
        </>
      );
    case "caseOrWhitespace":
      return (
        <>
          differs only in case or whitespace from the key{" "}
          <code>{cause.expectedKey}</code> — the match is exact and
          case-sensitive.
        </>
      );
    case "growthbookId":
      return cause.expectedKey ? (
        <>
          is a GrowthBook variation id; return the key{" "}
          <code>{cause.expectedKey}</code> instead.
        </>
      ) : (
        <>
          is a GrowthBook variation id (<code>var_…</code>); return the
          variation key instead.
        </>
      );
    case "index":
      return cause.expectedKey !== undefined ? (
        <>
          looks like a 0-based index; return the key{" "}
          <code>{cause.expectedKey}</code> instead.
        </>
      ) : (
        <>looks like a 0-based index; return the variation key instead.</>
      );
    case "unrecognized":
      return (
        <>
          isn&apos;t one of the keys listed above; check for a typo or a removed
          variation.
        </>
      );
  }
}

function SectionHeading({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <Box mb="3">
      <Heading as="h3" size="sm" mb="1">
        {title}
      </Heading>
      <Text size="sm" color="text-low" as="div">
        {description}
      </Text>
    </Box>
  );
}

export default function ContextualBanditResultsTable({
  cb,
  mutate,
}: {
  cb: ApiContextualBanditInterface;
  mutate: () => void;
}) {
  const [mode, setMode] = useState<ComparisonMode>("weights");
  const [queriesModalOpen, setQueriesModalOpen] = useState(false);
  const {
    getDatasourceById,
    getExperimentMetricById,
    getFactTableById,
    metricGroups,
  } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const displayCurrency = useCurrency();

  const {
    loading,
    isValidating,
    contextualBanditSnapshot,
    results,
    latest,
    refresh,
    cancel,
    refreshError,
    statusError,
    mutate: refetchSnapshot,
    refreshStatus,
  } = useContextualBanditSnapshot();

  // Radix unmounts inactive tabs, so this runs each time the Results tab opens.
  // Refresh the cheap status to catch a run that completed while idle (the
  // provider only polls while a run is in progress); a newer success then
  // triggers the heavy results fetch automatically.
  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const datasource = cb.datasource ? getDatasourceById(cb.datasource) : null;
  const { contextualBanditQueriesMap } = useContextualBanditQueries(
    cb.datasource,
  );
  const userIdType = contextualBanditQueriesMap.get(
    cb.contextualBanditQueryId,
  )?.userIdType;
  const userUnitDisplayName = getUnitDisplayName(userIdType);
  // The run's own setting decides the label. A change to the bandit's setting
  // only reaches the counts at the next refresh.
  const perExposure = results?.analysisUnit?.type === "exposure";
  const unitDisplayName = perExposure ? "Exposures" : userUnitDisplayName;

  const goalMetric = cb.decisionMetric
    ? getExperimentMetricById(cb.decisionMetric)
    : null;
  const goalMetricName = goalMetric?.name ?? "outcome";
  const goalMetricLink = goalMetric ? getMetricLink(goalMetric.id) : null;
  const formatGoalMetricMean = (value: number): string => {
    if (Number.isNaN(value)) return "—";
    if (!goalMetric) return formatModeValue(value, "means");
    return getExperimentMetricFormatter(goalMetric, getFactTableById)(value, {
      currency: displayCurrency,
    });
  };

  const queryLatest = latest;
  const { status } = getQueryStatus(
    queryLatest?.queries || [],
    queryLatest?.error,
  );

  const allExpandedMetrics = useMemo(() => {
    const ids = cb.decisionMetric ? [cb.decisionMetric] : [];
    return Array.from(new Set(expandMetricGroups(ids, metricGroups)));
  }, [cb.decisionMetric, metricGroups]);

  const canRunQueries =
    !!datasource &&
    permissionsUtil.canRunExperimentQueries(datasource) &&
    allExpandedMetrics.length > 0;

  const leaves = useMemo(() => results?.leaves ?? [], [results?.leaves]);
  const hasTableData = leaves.length > 0;

  const sseTrajectory = useMemo(
    () => results?.sseTrajectory ?? [],
    [results?.sseTrajectory],
  );
  const hasSplitMetadata = useMemo(
    () => sseTrajectory.some((step) => step.split),
    [sseTrajectory],
  );

  const leavesBySampleSize = useMemo(
    () =>
      [...leaves].sort(
        (a, b) => leafTotalSampleSize(b) - leafTotalSampleSize(a),
      ),
    [leaves],
  );

  const overallVariations = useMemo(
    () => results?.overall.variations ?? [],
    [results?.overall.variations],
  );
  const snapshotIds = useMemo(
    () => new Set(overallVariations.map((v) => v.variationId)),
    [overallVariations],
  );
  const pendingActiveVariations = useMemo(
    () =>
      cb.variations.filter(
        (v) => isActiveVariation(v) && !snapshotIds.has(v.id),
      ),
    [cb.variations, snapshotIds],
  );
  const variations = useMemo(
    () => [
      ...overallVariations.map((v, i) => {
        const canonical = cb.variations.findIndex(
          (c) => c.id === v.variationId,
        );
        const current = canonical >= 0 ? cb.variations[canonical] : undefined;
        return {
          id: v.variationId,
          name: current?.name ?? v.variationName ?? "Removed variation",
          index: canonical >= 0 ? canonical : i,
        };
      }),
      ...pendingActiveVariations.map((v) => ({
        id: v.id,
        name: v.name,
        index: cb.variations.findIndex((c) => c.id === v.id),
      })),
    ],
    [overallVariations, cb.variations, pendingActiveVariations],
  );
  const isOutdated = useMemo(
    () =>
      pendingActiveVariations.length > 0 ||
      overallVariations.some((v) => {
        const current = cb.variations.find((c) => c.id === v.variationId);
        return !current || isDeactivatedVariation(current);
      }),
    [overallVariations, cb.variations, pendingActiveVariations],
  );
  const numVariations = variations.length;
  const overallVariationWeights = useMemo(
    () => [
      ...overallVariations.map((v) => v.weight ?? null),
      ...pendingActiveVariations.map(() => null),
    ],
    [overallVariations, pendingActiveVariations],
  );
  const overallVariationMeans = useMemo(
    () => [
      ...overallVariations.map((v) => v.mean ?? null),
      ...pendingActiveVariations.map(() => null),
    ],
    [overallVariations, pendingActiveVariations],
  );
  const overallVariationUnits = useMemo(
    () => [
      ...overallVariations.map((v) => v.users ?? 0),
      ...pendingActiveVariations.map(() => 0),
    ],
    [overallVariations, pendingActiveVariations],
  );

  const totalUnits = useMemo(
    () => leaves.reduce((sum, leaf) => sum + leafTotalSampleSize(leaf), 0),
    [leaves],
  );

  // The health traffic query counts one unit per user under either setting.
  const traffic = results?.health?.traffic;
  const distinctUsers =
    traffic && !traffic.error
      ? traffic.overall.variationUnits.reduce((sum, n) => sum + n, 0)
      : null;
  const showDistinctUsersTooltip = perExposure && distinctUsers !== null;
  const distinctUsersNoun = (
    distinctUsers === 1
      ? userIdType
        ? getIdentifierDisplayName(userIdType)
        : "unit"
      : userUnitDisplayName
  ).toLowerCase();

  const showQueries =
    !!queryLatest && (status === "failed" || status === "partially-succeeded");

  const isExploring = cb.stage === "explore";
  const isSnapshotRunning = latest?.status === "running";
  const resultsNotice =
    !hasTableData && (loading || isValidating || isSnapshotRunning)
      ? null
      : getResultsNotice(hasTableData, isExploring);

  const unknownVariations = results?.unknownVariations ?? [];
  const configuredKeys = cb.variations.map((v) => v.key);
  const unknownVariationCauses = classifyUnknownVariations(
    unknownVariations,
    cb.variations,
  );

  const comparisonColumns: HeatmapColumn[] = useMemo(
    () =>
      variations.map((v) => ({
        key: v.id,
        header: (
          <Tooltip content={v.name} side="top">
            <VariationNumber number={v.index} />
          </Tooltip>
        ),
        align: "center",
        cellAlign: "center",
      })),
    [variations],
  );

  const comparisonRows: HeatmapRow[] = useMemo(
    () =>
      leavesBySampleSize.map((leaf) => {
        const messageNode: ReactNode =
          shouldShowUpdateMessage(leaf.updateMessage) || leaf.error ? (
            <>
              {shouldShowUpdateMessage(leaf.updateMessage) ? (
                <Text size="sm" color="text-low" as="div" mt="1">
                  {leaf.updateMessage}
                </Text>
              ) : null}
              {leaf.error ? (
                <HelperText status="error" size="sm" mt="1">
                  {leaf.error}
                </HelperText>
              ) : null}
            </>
          ) : null;

        return {
          key: `leaf-${leaf.leafId}`,
          label: (
            <Box>
              <LeafContextsLabel clauses={leaf.clauses} />
              {messageNode}
            </Box>
          ),
          leading: [
            <Text key="units" size="md" color="text-mid">
              {numberFormatter.format(leafTotalSampleSize(leaf))}
            </Text>,
          ],
          cells: leafCellValues(leaf, mode, numVariations).map((value) => ({
            value,
          })),
        };
      }),
    [leavesBySampleSize, mode, numVariations],
  );

  const headerActions = (
    <Flex align="center" gap="4" wrap="wrap">
      {contextualBanditSnapshot ? (
        <Tooltip
          enabled={showDistinctUsersTooltip}
          content={`${numberFormatter.format(totalUnits)} ${totalUnits === 1 ? "exposure" : "exposures"} from ${numberFormatter.format(distinctUsers ?? 0)} distinct ${distinctUsersNoun}`}
        >
          <Box tabIndex={showDistinctUsersTooltip ? 0 : undefined}>
            <Metadata
              label={unitDisplayName}
              value={numberFormatter.format(totalUnits)}
              style={{ whiteSpace: "nowrap" }}
            />
          </Box>
        </Tooltip>
      ) : null}
      <QueriesLastRun
        status={status}
        dateCreated={
          queryLatest ? getValidDate(queryLatest.dateCreated) : undefined
        }
        latestQueryDate={
          queryLatest ? getValidDate(queryLatest.dateCreated) : undefined
        }
        nextUpdate={
          cb.nextSnapshotAttempt
            ? getValidDate(cb.nextSnapshotAttempt)
            : undefined
        }
        autoUpdateEnabled={cb.status === "running" && !!cb.autoSnapshots}
        showAutoUpdateWidget={true}
        failedString={
          queryLatest && !queryLatest.queries.length && queryLatest.error
            ? `Snapshot update failed: ${queryLatest.error}`
            : undefined
        }
        queries={
          showQueries ? queryLatest.queries.map((q) => q.query) : undefined
        }
        onViewQueries={
          showQueries ? () => setQueriesModalOpen(true) : undefined
        }
      />
      {isOutdated && hasTableData ? (
        <OutdatedBadge
          reasons={[
            "The Contextual Bandit's variations have changed since the last results were computed. Update results to reflect the current variation set.",
          ]}
        />
      ) : null}
      {canRunQueries ? (
        <RunQueriesButton
          cta="Update results"
          icon="refresh"
          model={{
            queries: queryLatest?.queries ?? [],
            runStarted: queryLatest?.runStarted ?? null,
          }}
          onCancel={cancel}
          mutate={mutate}
          onSubmit={async () => {
            await refresh();
            mutate();
          }}
        />
      ) : null}
      <ResultMoreMenu
        datasource={datasource}
        project={cb.project}
        hasData={hasTableData}
        legacyQueries={queryLatest?.queries ?? []}
        legacyQueryError={queryLatest?.error}
        forceRefresh={
          canRunQueries
            ? async () => {
                await refresh();
                mutate();
              }
            : undefined
        }
        notebookUrl=""
        notebookFilename={cb.trackingKey}
        supportsNotebooks={false}
      />
    </Flex>
  );

  return (
    <Box>
      <Flex justify="end" align="center" mb="4" gap="4" wrap="wrap">
        {headerActions}
      </Flex>

      {resultsNotice ? (
        <Callout status="info" mb="3">
          {resultsNotice}
        </Callout>
      ) : null}

      {unknownVariationCauses.length > 0 ? (
        <Callout status="warning" mb="3">
          The assignment query returned {unknownVariationCauses.length}{" "}
          <code>variation_id</code>{" "}
          {unknownVariationCauses.length === 1
            ? "value that matches"
            : "values that match"}{" "}
          no configured variation key (<CommaCodeList vals={configuredKeys} />
          ). Rows with an unrecognized <code>variation_id</code> are dropped, so
          affected variations show 0 {unitDisplayName.toLowerCase()}.
          <Box asChild mt="2" mb="0">
            <ul>
              {unknownVariationCauses.map((cause) => (
                <li key={cause.value}>
                  {cause.kind === "empty" ? (
                    <Text fontStyle="italic">(empty value)</Text>
                  ) : (
                    <code>{cause.value}</code>
                  )}{" "}
                  {unknownVariationHint(cause)}
                </li>
              ))}
            </ul>
          </Box>
          <Text as="div" mt="2">
            Map <code>variation_id</code> to your variation keys in the query.{" "}
            <DocLink docSection="contextualBanditsAssignmentQuery">
              Learn more
            </DocLink>
            .
          </Text>
        </Callout>
      ) : null}

      {refreshError ? (
        <Callout status="error" mb="3">
          {refreshError}
        </Callout>
      ) : null}

      {statusError ? (
        <StatusErrorCallout
          error={statusError}
          onRetry={() => refetchSnapshot()}
        />
      ) : null}

      {hasTableData ? (
        <>
          <SectionHeading
            title="Variation Performance"
            description="Breakdown by variation."
          />
          <Box mb="5">
            <ContextualBanditOverviewTable
              variations={variations}
              means={overallVariationMeans}
              weights={overallVariationWeights}
              units={overallVariationUnits}
              unitDisplayName={unitDisplayName}
              goalMetricName={goalMetricName}
              goalMetricLink={goalMetricLink}
              formatMean={formatGoalMetricMean}
              formatWeight={formatWeight}
            />
          </Box>

          <SectionHeading
            title="Attribute Importance"
            description="Attributes ranked by proportion of error removed."
          />
          {hasSplitMetadata ? (
            <Box mb="5">
              <ContextualBanditAttributeTable steps={sseTrajectory} />
            </Box>
          ) : (
            <Text size="sm" color="text-low" as="div" mb="5">
              Split details aren&apos;t available yet. Refresh results to
              compute them.
            </Text>
          )}

          <Flex
            justify="between"
            align="start"
            mt="5"
            mb="3"
            gap="3"
            wrap="wrap"
          >
            <Box>
              <Heading as="h3" size="sm" mb="1">
                Bandit Breakdown
              </Heading>
              <Text size="sm" color="text-low" as="div">
                Variation weights, sample {goalMetricName} means, and sample
                sizes by bandit group.
              </Text>
            </Box>
            <SegmentedControl
              size="normal"
              aria-label="Comparison value type"
              value={mode}
              setValue={setMode}
              options={[
                { value: "weights", label: "Weights" },
                { value: "means", label: "Means" },
                { value: "units", label: unitDisplayName },
              ]}
            />
          </Flex>

          <Heatmap
            labelHeader="Context"
            leadingColumns={[
              {
                key: "units",
                header: unitDisplayName,
                align: "end",
                width: "14%",
              },
            ]}
            columns={comparisonColumns}
            rows={comparisonRows}
            colorScale="indigo"
            stickyHeader
            formatValue={(value) => formatModeValue(value, mode)}
          />
        </>
      ) : null}

      {queriesModalOpen && showQueries && (
        <AsyncQueriesModal
          close={() => setQueriesModalOpen(false)}
          queries={queryLatest.queries.map((q) => q.query)}
          savedQueries={[]}
          error={queryLatest.error}
        />
      )}
    </Box>
  );
}

import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import { ExperimentSnapshotReportInterface } from "shared/types/report";
import {
  getEffectiveLookbackOverride,
  getSnapshotDataAsOfDate,
} from "shared/experiments";
import {
  resolveAnalysisIdentifierType,
  getSnapshotAnalysis,
} from "shared/util";
import { ago, date, datetime } from "shared/dates";
import React, { RefObject, useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";
import {
  getResultsSubUnitTotal,
  getUnitDisplayName,
} from "@/services/experiments";
import { SSRPolyfills } from "@/hooks/useSSRPolyfills";
import RunQueriesButton from "@/components/Queries/RunQueriesButton";
import DimensionChooser from "@/components/Dimensions/DimensionChooser";
import DifferenceTypeChooser from "@/components/Experiment/DifferenceTypeChooser";
import { useAuth } from "@/services/auth";
import Callout from "@/ui/Callout";
import Button from "@/ui/Button";
import Metadata from "@/ui/Metadata";
import Tooltip from "@/ui/Tooltip";
import Link from "@/ui/Link";
import { Popover } from "@/ui/Popover";
import { useDefinitions } from "@/services/DefinitionsContext";

const numberFormatter = Intl.NumberFormat();

export default function ReportAnalysisSettingsBar({
  report,
  snapshot,
  mutateReport,
  mutateSnapshot,
  ssrPolyfills,
  canUpdateReport = false,
  setEditAnalysisOpen,
  runQueriesButtonRef,
}: {
  report: ExperimentSnapshotReportInterface;
  snapshot?: ExperimentSnapshotInterface;
  mutateReport?: () => Promise<unknown> | unknown;
  mutateSnapshot?: () => Promise<unknown> | unknown;
  ssrPolyfills?: SSRPolyfills;
  canUpdateReport?: boolean;
  setEditAnalysisOpen?: (o: boolean) => void;
  runQueriesButtonRef?: RefObject<HTMLButtonElement>;
}) {
  const { apiCall } = useAuth();

  const [refreshError, setRefreshError] = useState("");

  const analysis = snapshot
    ? (getSnapshotAnalysis(snapshot) ?? undefined)
    : undefined;

  const { getDatasourceById } = useDefinitions();

  const datasourceSettings = report.experimentAnalysisSettings.datasource
    ? getDatasourceById(report.experimentAnalysisSettings.datasource)?.settings
    : undefined;

  const lookbackOverride = getEffectiveLookbackOverride(
    report.experimentAnalysisSettings.attributionModel,
    report.experimentAnalysisSettings.lookbackOverride,
  );

  /** The identifier the shown snapshot ran on, not the report's current one. */
  const userIdType =
    snapshot?.settings.exposureQueryIdentifierType ??
    resolveAnalysisIdentifierType(
      datasourceSettings?.queries?.exposure?.find(
        (e) => e.id === report.experimentAnalysisSettings.exposureQueryId,
      ),
      report.experimentAnalysisSettings.exposureQueryIdentifierType,
    );

  const totalUnits = useMemo(() => {
    let totalUsers = 0;
    analysis?.results?.forEach((result) => {
      result?.variations?.forEach((v) => (totalUsers += v?.users || 0));
    });
    return totalUsers;
  }, [analysis?.results]);

  const clusterSubUnitIdentifier = snapshot?.settings.isClusterExperiment
    ? snapshot.settings.clusterSubUnitIdentifier
    : undefined;
  // Each subunit falls in one breakdown slice, so summing slices is exact.
  const totalSubUnits = useMemo(
    () =>
      clusterSubUnitIdentifier
        ? getResultsSubUnitTotal(
            (analysis?.results ?? []).flatMap((r) => r.variations),
          )
        : null,
    [analysis?.results, clusterSubUnitIdentifier],
  );

  const unitDisplayName = getUnitDisplayName(userIdType);

  const hasData = (analysis?.results?.[0]?.variations?.length ?? 0) > 0;
  const hasMetrics =
    report.experimentAnalysisSettings.goalMetrics.length > 0 ||
    report.experimentAnalysisSettings.secondaryMetrics.length > 0 ||
    report.experimentAnalysisSettings.guardrailMetrics.length > 0;

  if (!snapshot) return null;

  const detail = (label: string, value: React.ReactNode) => (
    <Text size="sm" color="text-low" whiteSpace="nowrap">
      {label} <Text color="text-high">{value}</Text>
    </Text>
  );

  const unitCount = (label: string, count: number) => (
    <Text size="sm" color="text-low" whiteSpace="nowrap">
      <Text color="text-high">{numberFormatter.format(count)}</Text> {label}
    </Text>
  );

  return (
    <Box mb="3">
      <Flex
        align="center"
        justify="between"
        gapX="6"
        gapY="2"
        wrap="wrap-reverse"
      >
        <Flex
          align="center"
          justify="end"
          wrap="wrap"
          gapX="4"
          gapY="2"
          style={{ flex: "1 1 auto", minWidth: 0 }}
        >
          {/* A refreshing report points at a snapshot with no results yet. */}
          {hasData ? (
            <>
              {/* A cluster's subunits can fall into several breakdown slices,
                  and report snapshots have no overall result to count from. */}
              {clusterSubUnitIdentifier && snapshot.dimension ? (
                <Tooltip content="Cluster counts aren't available when results are broken down by a dimension.">
                  <span tabIndex={0}>
                    <Text size="sm" color="text-low" whiteSpace="nowrap">
                      — {unitDisplayName}
                    </Text>
                  </span>
                </Tooltip>
              ) : (
                unitCount(unitDisplayName, totalUnits ?? 0)
              )}
              {clusterSubUnitIdentifier && totalSubUnits !== null
                ? unitCount(
                    getUnitDisplayName(clusterSubUnitIdentifier),
                    totalSubUnits,
                  )
                : null}
              <Tooltip content={datetime(getSnapshotDataAsOfDate(snapshot))}>
                <Text size="sm" color="text-low" whiteSpace="nowrap">
                  Updated {ago(getSnapshotDataAsOfDate(snapshot))}
                </Text>
              </Tooltip>
            </>
          ) : null}
          <Popover
            trigger={<Link type="button">Analysis details</Link>}
            align="end"
            content={
              <Flex direction="column" gap="2" style={{ minWidth: 220 }}>
                <Metadata
                  label="Engine"
                  value={
                    analysis?.settings?.statsEngine === "frequentist"
                      ? "Frequentist"
                      : "Bayesian"
                  }
                />
                <Metadata
                  label="CUPED"
                  value={
                    analysis?.settings?.regressionAdjusted
                      ? "Enabled"
                      : "Disabled"
                  }
                />
                {analysis?.settings?.statsEngine === "frequentist" && (
                  <Metadata
                    label="Sequential"
                    value={
                      analysis?.settings?.sequentialTesting
                        ? "Enabled"
                        : "Disabled"
                    }
                  />
                )}
                <Metadata
                  label="Run date"
                  value={datetime(getSnapshotDataAsOfDate(snapshot))}
                />
              </Flex>
            }
          />
          {canUpdateReport && mutateReport && mutateSnapshot ? (
            <RunQueriesButton
              ref={runQueriesButtonRef}
              icon="refresh"
              cta="Refresh"
              mutate={async () => {
                await mutateReport();
                await mutateSnapshot();
              }}
              model={snapshot}
              cancelEndpoint={`/snapshot/${snapshot.id}/cancel`}
              radixVariant="outline"
              onSubmit={async () => {
                try {
                  await apiCall(`/report/${report.id}/refresh`, {
                    method: "POST",
                  });
                  setRefreshError("");
                  await mutateReport();
                  await mutateSnapshot();
                } catch (e) {
                  setRefreshError(e.message);
                }
              }}
            />
          ) : null}
          {canUpdateReport && setEditAnalysisOpen ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => setEditAnalysisOpen(true)}
            >
              Edit Analysis
            </Button>
          ) : null}
        </Flex>

        <Flex
          align="center"
          wrap="wrap"
          gapX="4"
          gapY="2"
          style={{ flex: "1 1 auto", minWidth: 0, order: -1 }}
        >
          <DimensionChooser
            value={snapshot.dimension ?? ""}
            activationMetric={!!snapshot.settings.activationMetric}
            datasourceId={snapshot.settings.datasourceId}
            exposureQueryId={snapshot.settings.exposureQueryId}
            userIdType={report?.experimentAnalysisSettings?.userIdType}
            disabled={true}
            ssrPolyfills={ssrPolyfills}
          />
          <DifferenceTypeChooser
            differenceType={
              report?.experimentAnalysisSettings?.differenceType ?? "relative"
            }
            disabled={true}
            phase={0}
            setDifferenceType={() => {}}
            setAnalysisSettings={() => {}}
            mutate={() => {}}
          />
          {detail(
            "Dates",
            `${date(snapshot.settings.startDate)} — ${
              snapshot.settings.endDate
                ? date(snapshot.settings.endDate)
                : "now"
            }`,
          )}
          {lookbackOverride
            ? detail(
                "Lookback",
                lookbackOverride.type === "date"
                  ? `${date(lookbackOverride.value, "UTC")} — ${snapshot.settings.endDate ? date(snapshot.settings.endDate, "UTC") : "now"}`
                  : `${lookbackOverride.value} ${lookbackOverride.valueUnit}`,
              )
            : null}
        </Flex>
      </Flex>

      {refreshError && (
        <Callout status="error" size="sm" mt="3">
          <strong>Error refreshing data:</strong> {refreshError}
        </Callout>
      )}
      {!hasMetrics && (
        <Callout status="info" size="sm" mt="3">
          Add at least 1 metric to view results
        </Callout>
      )}
    </Box>
  );
}

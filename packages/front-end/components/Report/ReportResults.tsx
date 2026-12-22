import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import {
  ExperimentSnapshotReportInterface,
  MetricSnapshotSettings,
} from "shared/types/report";
import {
  getEffectiveLookbackOverride,
  getSnapshotDataAsOfDate,
  getAnalysisPValueCorrection,
  getAnalysisPValueThreshold,
} from "shared/experiments";
import { getSnapshotAnalysis } from "shared/util";
import {
  DEFAULT_PROPER_PRIOR_STDDEV,
  DEFAULT_STATS_ENGINE,
} from "shared/constants";
import { getValidDate } from "shared/dates";
import React, { ComponentProps, RefObject } from "react";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import { Flex } from "@radix-ui/themes";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { SignificanceThresholds } from "shared/types/stats";
import { SSRPolyfills } from "@/hooks/useSSRPolyfills";
import { getQueryStatus } from "@/components/Queries/RunQueriesButton";
import useOrgSettings from "@/hooks/useOrgSettings";
import useConfidenceLevels from "@/hooks/useConfidenceLevels";
import usePValueThreshold from "@/hooks/usePValueThreshold";
import Callout from "@/ui/Callout";
import DateResults from "@/components/Experiment/DateResults";
import BreakDownResults from "@/components/Experiment/BreakDownResults";
import CompactResults from "@/components/Experiment/CompactResults";
import {
  RESULTS_REDESIGN_FLAG,
  ResultsRedesignContext,
  useResultsRedesign,
} from "@/components/Experiment/ResultsRedesign";
import ReportAnalysisSettingsBar from "@/components/Report/ReportAnalysisSettingsBar";
import LoadingSpinner from "@/components/LoadingSpinner";
import { MetricDrilldownProvider } from "@/components/MetricDrilldown/MetricDrilldownContext";

function ReportResultsContents({
  report,
  experiment,
  snapshot,
  snapshotError,
  mutateReport,
  mutateSnapshot,
  ssrPolyfills,
  canEdit,
  setEditAnalysisOpen,
  runQueriesButtonRef,
  showDetails,
}: {
  report: ExperimentSnapshotReportInterface;
  experiment: Partial<ExperimentInterfaceStringDates> | undefined;
  snapshot?: ExperimentSnapshotInterface;
  snapshotError?: Error;
  mutateReport?: () => Promise<unknown> | unknown;
  mutateSnapshot?: () => Promise<unknown> | unknown;
  ssrPolyfills?: SSRPolyfills;
  canEdit?: boolean;
  setEditAnalysisOpen?: (o: boolean) => void;
  runQueriesButtonRef?: RefObject<HTMLButtonElement>;
  showDetails?: boolean;
}) {
  const resultsRedesign = useResultsRedesign();
  const phases = report.experimentMetadata.phases;
  const phase = phases.length - 1;
  const phaseObj = phases[phase];

  const variations = report.experimentMetadata.variations.map(
    (variation, i) => ({
      id: variation.id,
      index: i,
      name: variation.name,
      weight:
        report.experimentMetadata.phases?.[snapshot?.phase || 0]
          ?.variationWeights?.[i] ||
        1 / (report.experimentMetadata?.variations?.length || 2),
    }),
  );
  // find analysis matching the difference type
  const analysis = snapshot
    ? (getSnapshotAnalysis(
        snapshot,
        snapshot.analyses.find(
          (a) =>
            a.settings.differenceType ===
            report.experimentAnalysisSettings.differenceType,
        )?.settings,
      ) ?? undefined)
    : undefined;
  const queryStatusData = getQueryStatus(
    snapshot?.queries || [],
    snapshot?.error,
  );

  const settingsForSnapshotMetrics: MetricSnapshotSettings[] =
    snapshot?.settings?.metricSettings?.map((m) => ({
      metric: m.id,
      properPrior: m.computedSettings?.properPrior ?? false,
      properPriorMean: m.computedSettings?.properPriorMean ?? 0,
      properPriorStdDev:
        m.computedSettings?.properPriorStdDev ?? DEFAULT_PROPER_PRIOR_STDDEV,
      regressionAdjustmentReason:
        m.computedSettings?.regressionAdjustmentReason || "",
      regressionAdjustmentDays:
        m.computedSettings?.regressionAdjustmentDays || 0,
      regressionAdjustmentEnabled:
        !!m.computedSettings?.regressionAdjustmentEnabled,
      regressionAdjustmentAvailable:
        !!m.computedSettings?.regressionAdjustmentAvailable,
    })) || [];

  const _orgSettings = useOrgSettings();
  const pValueCorrection = getAnalysisPValueCorrection(
    analysis,
    ssrPolyfills?.useOrgSettings?.()?.pValueCorrection ||
      _orgSettings?.pValueCorrection,
  );

  const _confidenceLevels = useConfidenceLevels(experiment?.project);
  const _pValueThreshold = usePValueThreshold(experiment?.project);
  const bayesianConfidenceLevels =
    ssrPolyfills?.useConfidenceLevels?.(experiment?.project) ||
    _confidenceLevels;
  const pValueThreshold =
    ssrPolyfills?.usePValueThreshold?.(experiment?.project) || _pValueThreshold;
  const significanceThresholds: SignificanceThresholds = {
    bayesianConfidenceLevels,
    pValueThreshold: getAnalysisPValueThreshold(analysis, pValueThreshold),
  };

  const hasData = (analysis?.results?.[0]?.variations?.length ?? 0) > 0;

  const showBreakDownResults =
    hasData &&
    !!snapshot?.dimension &&
    snapshot.dimension.substring(0, 8) !== "pre:date" &&
    !!analysis?.settings?.dimensions?.length;

  const showDateResults =
    hasData &&
    snapshot?.dimension?.substring(0, 8) === "pre:date" &&
    !!analysis?.settings?.dimensions?.length;

  const showCompactResults =
    hasData &&
    !!snapshot &&
    !!analysis &&
    !analysis?.settings?.dimensions?.length;

  return (
    <>
      <ReportAnalysisSettingsBar
        report={report}
        snapshot={snapshot}
        mutateReport={mutateReport}
        mutateSnapshot={mutateSnapshot}
        ssrPolyfills={ssrPolyfills}
        canUpdateReport={canEdit}
        setEditAnalysisOpen={setEditAnalysisOpen}
        runQueriesButtonRef={runQueriesButtonRef}
      />
      <div className={resultsRedesign ? undefined : "appbox pt-3"}>
        {snapshotError ? (
          <div className="mx-3 mb-3">
            <Callout status="error">
              Report error
              {showDetails && (
                <>: {snapshotError?.message ?? "Unknown error"}</>
              )}
              {canEdit && (
                <div className="mt-2 text-muted">
                  Try refreshing this report, or click &quot;View Queries&quot;
                  from the report menu to debug.
                </div>
              )}
            </Callout>
          </div>
        ) : snapshot && !analysis ? (
          <div className="mx-3 mb-3">
            <Callout status="error">
              Missing analysis
              {canEdit && (
                <div className="mt-2 text-muted">
                  Try refreshing this report to resolve.
                </div>
              )}
            </Callout>
          </div>
        ) : !snapshot ? (
          <div className="d-flex justify-content-center my-4">
            <LoadingSpinner />
          </div>
        ) : (
          <MetricDrilldownProvider
            experimentId={report.experimentId ?? ""}
            significanceThresholds={significanceThresholds}
            phase={phase}
            analysis={analysis ?? null}
            variations={variations}
            goalMetrics={report.experimentAnalysisSettings.goalMetrics}
            secondaryMetrics={
              report.experimentAnalysisSettings.secondaryMetrics
            }
            guardrailMetrics={
              report.experimentAnalysisSettings.guardrailMetrics
            }
            metricOverrides={
              report.experimentAnalysisSettings.metricOverrides ?? []
            }
            settingsForSnapshotMetrics={settingsForSnapshotMetrics}
            customMetricSlices={
              report.experimentAnalysisSettings.customMetricSlices
            }
            statsEngine={
              analysis?.settings?.statsEngine || DEFAULT_STATS_ENGINE
            }
            pValueCorrection={pValueCorrection}
            startDate={getValidDate(phaseObj.dateStarted).toISOString()}
            endDate={getValidDate(phaseObj.dateEnded).toISOString()}
            reportDate={getSnapshotDataAsOfDate(snapshot)}
            isLatestPhase={phase === phases.length - 1}
            sequentialTestingEnabled={analysis?.settings?.sequentialTesting}
            lookbackOverride={getEffectiveLookbackOverride(
              snapshot?.settings?.attributionModel,
              snapshot?.settings?.lookbackOverride,
            )}
            differenceType={analysis?.settings.differenceType}
            ssrPolyfills={ssrPolyfills}
            isReportContext
            snapshot={snapshot}
          >
            {showDateResults ? (
              <DateResults
                goalMetrics={report.experimentAnalysisSettings.goalMetrics}
                secondaryMetrics={
                  report.experimentAnalysisSettings.secondaryMetrics
                }
                guardrailMetrics={
                  report.experimentAnalysisSettings.guardrailMetrics
                }
                results={analysis?.results ?? []}
                seriestype={snapshot.dimension ?? ""}
                variations={variations}
                statsEngine={
                  analysis?.settings?.statsEngine || DEFAULT_STATS_ENGINE
                }
                significanceThresholds={significanceThresholds}
                differenceType={analysis.settings.differenceType}
                ssrPolyfills={ssrPolyfills}
              />
            ) : showBreakDownResults ? (
              <BreakDownResults
                experimentId={snapshot.experiment}
                significanceThresholds={significanceThresholds}
                key={snapshot.dimension}
                results={analysis?.results ?? []}
                queryStatusData={queryStatusData}
                variations={variations}
                // variationFilter={variationFilter}
                // baselineRow={baselineRow}
                goalMetrics={report.experimentAnalysisSettings.goalMetrics}
                secondaryMetrics={
                  report.experimentAnalysisSettings.secondaryMetrics
                }
                guardrailMetrics={
                  report.experimentAnalysisSettings.guardrailMetrics
                }
                activationMetric={
                  report.experimentAnalysisSettings.activationMetric
                }
                metricOverrides={
                  report.experimentAnalysisSettings.metricOverrides ?? []
                }
                dimensionId={snapshot.dimension ?? ""}
                startDate={getValidDate(phaseObj.dateStarted).toISOString()}
                endDate={getValidDate(phaseObj.dateEnded).toISOString()}
                isLatestPhase={phase === phases.length - 1}
                phase={phase}
                reportDate={getSnapshotDataAsOfDate(snapshot)}
                status={"stopped"}
                statsEngine={analysis.settings.statsEngine}
                pValueCorrection={pValueCorrection}
                settingsForSnapshotMetrics={settingsForSnapshotMetrics}
                sequentialTestingEnabled={analysis?.settings?.sequentialTesting}
                differenceType={analysis.settings.differenceType}
                // metricFilter={metricFilter}
                // setMetricFilter={setMetricFilter}
                ssrPolyfills={ssrPolyfills}
                customMetricSlices={
                  report.experimentAnalysisSettings.customMetricSlices
                }
              />
            ) : showCompactResults ? (
              <CompactResults
                redesign={resultsRedesign ? { showValue: true } : undefined}
                experimentId={snapshot.experiment}
                significanceThresholds={significanceThresholds}
                variations={variations}
                snapshot={snapshot}
                multipleExposures={snapshot.multipleExposures || 0}
                results={analysis.results[0]}
                queryStatusData={queryStatusData}
                reportDate={getSnapshotDataAsOfDate(snapshot)}
                startDate={getValidDate(phaseObj.dateStarted).toISOString()}
                endDate={getValidDate(phaseObj.dateEnded).toISOString()}
                isLatestPhase={phase === phases.length - 1}
                phase={phase}
                status={"stopped"}
                goalMetrics={report.experimentAnalysisSettings.goalMetrics}
                secondaryMetrics={
                  report.experimentAnalysisSettings.secondaryMetrics
                }
                guardrailMetrics={
                  report.experimentAnalysisSettings.guardrailMetrics
                }
                metricOverrides={
                  report.experimentAnalysisSettings.metricOverrides ?? []
                }
                id={report.id}
                statsEngine={analysis.settings.statsEngine}
                pValueCorrection={pValueCorrection}
                settingsForSnapshotMetrics={settingsForSnapshotMetrics}
                sequentialTestingEnabled={analysis.settings?.sequentialTesting}
                differenceType={analysis.settings.differenceType}
                isTabActive={true}
                experimentType={report.experimentMetadata.type}
                ssrPolyfills={ssrPolyfills}
                customMetricSlices={
                  report.experimentAnalysisSettings.customMetricSlices
                }
              />
            ) : queryStatusData.status === "running" ? (
              <Flex justify="center" my="4">
                <LoadingSpinner />
              </Flex>
            ) : (
              <div className="mx-3 mb-3">
                <Callout status="error">
                  No analysis found for this report
                </Callout>
              </div>
            )}
          </MetricDrilldownProvider>
        )}
      </div>
    </>
  );
}

/** As on the experiment page, so the toolbar and dimension picker see it too. */
export default function ReportResults(
  props: ComponentProps<typeof ReportResultsContents>,
) {
  const type = props.report.experimentMetadata.type;
  const resultsRedesign =
    useFeatureIsOn(RESULTS_REDESIGN_FLAG) &&
    type !== "multi-armed-bandit" &&
    type !== "holdout";
  return (
    <ResultsRedesignContext.Provider value={resultsRedesign}>
      <ReportResultsContents {...props} />
    </ResultsRedesignContext.Provider>
  );
}

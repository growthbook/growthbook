import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import {
  ExperimentSnapshotInterface,
  ExperimentSnapshotTraffic,
} from "shared/types/experiment-snapshot";
import {
  DataSourceInterfaceWithParams,
  ExposureQuery,
} from "shared/types/datasource";
import { getLatestPhaseVariations } from "shared/experiments";
import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_DECISION_FRAMEWORK_ENABLED } from "shared/constants";
import { Flex } from "@radix-ui/themes";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import Link from "@/ui/Link";
import SRMCard from "@/components/HealthTab/SRMCard";
import CovariateImbalanceCard from "@/components/HealthTab/CovariateImbalanceCard";
import MultipleExposuresCard from "@/components/HealthTab/MultipleExposuresCard";
import ClusterIssueCard from "@/components/HealthTab/ClusterIssueCard";
import { IdentifierCode } from "@/components/Experiment/AssignmentQueryFields";
import { useUser } from "@/services/UserContext";
import useOrgSettings from "@/hooks/useOrgSettings";
import Button from "@/ui/Button";
import TrafficCard from "@/components/HealthTab/TrafficCard";
import ExposureLogsCard, {
  useCanRunExposureLogs,
} from "@/components/HealthTab/ExposureLogsCard";
import { IssueTags, IssueValue } from "@/components/HealthTab/IssueTags";
import LoadingSpinner from "@/components/LoadingSpinner";
import { useDefinitions } from "@/services/DefinitionsContext";
import track from "@/services/track";
import { useSnapshot } from "@/components/Experiment/SnapshotProvider";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import BanditSRMCard from "@/components/HealthTab/BanditSRMCard";
import Callout from "@/ui/Callout";
import { PowerCard } from "@/components/HealthTab/PowerCard";
import { SCROLL_MARGIN_UNDER_TABS } from "@/components/Layout/constants";
import {
  HealthTabConfigParams,
  HealthTabOnboardingModal,
} from "./HealthTabOnboardingModal";

const noExposureQueryMessage = msg`The health tab only works when your experiment has an Exposure Assignment Table. On the Results tab, click Analysis Settings and ensure you have selected the correct Exposure Assignment Table.`;

export interface Props {
  experiment: ExperimentInterfaceStringDates;
  onHealthNotify: () => void;
  onSnapshotUpdate: () => void;
  resetResultsSettings: () => void;
  isTabActive: boolean;
}

export default function HealthTab({
  experiment,
  onHealthNotify,
  onSnapshotUpdate,
  resetResultsSettings,
  isTabActive,
}: Props) {
  const { i18n } = useLingui();
  const {
    error,
    dimensionless: snapshot,
    phase,
    mutate,
    setAnalysisSettings,
  } = useSnapshot();

  const {
    runHealthTrafficQuery,
    decisionFrameworkEnabled,
    useStickyBucketing,
  } = useOrgSettings();
  const { refreshOrganization } = useUser();
  const permissionsUtil = usePermissionsUtil();
  const { getDatasourceById } = useDefinitions();
  const datasource = getDatasourceById(experiment.datasource);

  const exposureQuery = datasource?.settings.queries?.exposure?.find(
    (e) => e.id === experiment.exposureQueryId,
  );

  const hasPermissionToConfigHealthTag =
    (datasource &&
      permissionsUtil.canManageOrgSettings() &&
      permissionsUtil.canRunHealthQueries(datasource) &&
      permissionsUtil.canUpdateDataSourceSettings(datasource)) ||
    false;
  const [healthIssues, setHealthIssues] = useState<IssueValue[]>([]);
  // Cards bubble issues via effects that re-fire on every snapshot reference
  // change, even when the underlying issue is one we've already counted. The
  // parent badge counter (`onHealthNotify`) is just an incrementer, so without
  // a synchronous dedupe it would drift up on every poll/refetch. A Set ref
  // is the dedupe source of truth.
  // Ideally we have a separate service that does the health computation and it
  // doesn't happen inside each card. TODO later.
  const seenIssueValuesRef = useRef<Set<string>>(new Set());
  const [setupModalOpen, setSetupModalOpen] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);

  const isBandit = experiment.type === "multi-armed-bandit";
  const isHoldout = experiment.type === "holdout";
  const orgStickyBucketing = !!useStickyBucketing;

  const canRunExposureLogs = useCanRunExposureLogs(experiment);
  const [multipleExposuresRequest, setMultipleExposuresRequest] = useState(0);

  const showMultipleExposures =
    !isBandit ||
    (isBandit && orgStickyBucketing && !experiment.disableStickyBucketing);

  const healthTabConfigParams: HealthTabConfigParams = {
    experiment,
    phase,
    refreshOrganization,
    mutate,
    setAnalysisSettings,
    setLoading,
    resetResultsSettings,
  };

  // Reset the parent counter, the local issues list, and the dedupe set
  // together whenever the snapshot identity changes (or we unmount). Keeping
  // these three in lockstep is what guarantees the badge counts only issues
  // present in the current snapshot.
  useEffect(() => {
    return () => {
      seenIssueValuesRef.current = new Set();
      onSnapshotUpdate();
      setHealthIssues([]);
    };
  }, [experiment.id, snapshot?.id, onSnapshotUpdate]);

  const handleHealthNotification = useCallback(
    (issue: IssueValue) => {
      if (seenIssueValuesRef.current.has(issue.value)) return;
      seenIssueValuesRef.current.add(issue.value);
      setHealthIssues((prev) => [...prev, issue]);
      onHealthNotify();
    },
    [onHealthNotify],
  );

  // Returns the banner to render instead of the snapshot-derived cards, or
  // null when the snapshot is healthy. The exposure logs card below renders
  // either way: it queries the warehouse directly and needs no snapshot.
  function getSnapshotBlocker(): ReactNode | null {
    // If org has the health tab turned to off and has no data, prompt set up if the
    // datasource and exposure query are present
    if (
      !isBandit &&
      !runHealthTrafficQuery &&
      !snapshot?.health?.traffic.dimension?.dim_exposure_date
    ) {
      // If for some reason the datasource and exposure query are missing, then we should
      // not show the onboarding flow as there are other problems with this experiment
      if (!datasource || !exposureQuery) {
        return (
          <Callout status="info" mt="3">
            {i18n._(noExposureQueryMessage)}
          </Callout>
        );
      }
      const welcome = runHealthTrafficQuery === undefined;
      return (
        <Callout status="info" mt="3">
          <Flex gap="4">
            {hasPermissionToConfigHealthTag ? (
              <>
                {welcome ? (
                  <Trans>
                    Welcome to the new health tab! You can use this tab to view
                    experiment traffic over time, perform balance checks, and
                    check for multiple exposures. To get started, click the
                    button on the right.
                  </Trans>
                ) : (
                  <Trans>
                    Health queries are disabled in your Organization Settings.
                    To enable them and set up the health tab, click the button
                    on the right.
                  </Trans>
                )}
                <Button
                  color="inherit"
                  ml="2"
                  style={{ width: "200px" }}
                  onClick={async () => {
                    track("Health Tab Onboarding Opened", {
                      source: "health-tab",
                    });
                    setSetupModalOpen(true);
                  }}
                >
                  <Trans>Set up Health Tab</Trans>
                </Button>
                {setupModalOpen ? (
                  <HealthTabOnboardingModal
                    open={setupModalOpen}
                    close={() => setSetupModalOpen(false)}
                    dataSource={datasource}
                    exposureQuery={exposureQuery}
                    healthTabOnboardingPurpose={"setup"}
                    healthTabConfigParams={healthTabConfigParams}
                  />
                ) : null}
              </>
            ) : welcome ? (
              <Trans>
                Welcome to the new health tab! You can use this tab to view
                experiment traffic over time, perform balance checks, and check
                for multiple exposures. To get started, ask an admin in your
                organization to navigate to any experiment health tab and follow
                the onboarding process.
              </Trans>
            ) : (
              <Trans>
                Health queries are disabled in your Organization Settings. To
                enable them and set up the health tab, ask an admin in your
                organization to navigate to any experiment health tab and follow
                the onboarding process.
              </Trans>
            )}
          </Flex>
        </Callout>
      );
    }

    if (error) {
      return (
        <Callout status="error" mt="3">
          {error.message}
        </Callout>
      );
    }

    if (snapshot?.health?.traffic.error === "TOO_MANY_ROWS") {
      return (
        <Callout status="error" mt="3">
          <div className="mb-2">
            <Trans>
              Please update your{" "}
              <Link href={`/datasources/${experiment.datasource}`}>
                Datasource Settings
              </Link>{" "}
              to return fewer dimension slices per dimension or select fewer
              dimensions to use in traffic breakdowns.
            </Trans>
          </div>

          <div>
            <Trans>
              For more advice, see the documentation on the Health Tab{" "}
              <a href="https://docs.growthbook.io/app/experiment-results#adding-dimensions-to-health-tab">
                here
              </a>
              .
            </Trans>
          </div>
        </Callout>
      );
    }

    if (snapshot?.health?.traffic.error === "NO_ROWS_IN_UNIT_QUERY") {
      const assignment = snapshot.health?.clusterAssignment;
      const mapping = snapshot.health?.clusterSubUnitMapping;
      const hasClusterIssue =
        (!!assignment && !assignment.error && assignment.mixedClusters > 0) ||
        (!!mapping && !mapping.error && mapping.multiClusterUnits > 0);
      const clusterId = snapshot.settings.exposureQueryIdentifierType;
      return (
        <>
          {hasClusterIssue ? (
            <Callout status="warning" mt="3">
              {clusterId ? (
                <Trans>
                  No units remain after the cluster checks below removed every
                  inconsistent <IdentifierCode>{clusterId}</IdentifierCode>{" "}
                  value. Fix the issues below, then refresh results.
                </Trans>
              ) : (
                <Trans>
                  No units remain after the cluster checks below removed every
                  inconsistent cluster. Fix the issues below, then refresh
                  results.
                </Trans>
              )}
            </Callout>
          ) : (
            <Callout status="info" mt="3">
              <Trans>
                No data found. It is likely there are no units in your
                experiment yet.
              </Trans>
            </Callout>
          )}
          {hasClusterIssue ? (
            <ClusterIssueCards
              snapshot={snapshot}
              onNotify={handleHealthNotification}
            />
          ) : null}
        </>
      );
    }

    const trafficError = snapshot?.health?.traffic.error;
    if (trafficError) {
      return (
        <Callout status="info" mt="3">
          <Trans>
            There was an error running the query for health tab: {trafficError}.
          </Trans>
        </Callout>
      );
    }

    if (!snapshot?.health?.traffic.dimension?.dim_exposure_date) {
      if (loading) {
        return (
          <Callout status="info" mt="3" icon={<LoadingSpinner />}>
            <Trans>Snapshot refreshing, health data loading...</Trans>
          </Callout>
        );
      }
      if (!datasource || !exposureQuery) {
        return (
          <Callout status="info" mt="3">
            {i18n._(noExposureQueryMessage)}{" "}
            <Trans>
              Then, next time you update results, the health tab will be
              available.
            </Trans>
          </Callout>
        );
      }
      if (isBandit) {
        if (experiment.status === "draft") {
          return (
            <Callout status="info" mt="3">
              <Trans>Start the Bandit to see health data.</Trans>
            </Callout>
          );
        } else {
          return (
            <Callout status="info" mt="3">
              <Trans>
                No updates yet. Traffic and health results will appear after a
                successful refresh of the results.
              </Trans>
            </Callout>
          );
        }
      }
      return (
        <Callout status="info" mt="3">
          <Trans>
            Please return to the results page and run a query to see health
            data.
          </Trans>
        </Callout>
      );
    }
    return null;
  }

  const blocker = getSnapshotBlocker();
  const traffic = snapshot?.health?.traffic;

  // No wrapper margin here: the cards bring their own mt-2 and the callouts
  // set mt="3", so a wrapper would stack a second gap on top.
  return (
    <>
      {blocker}
      {!blocker && snapshot && traffic?.dimension?.dim_exposure_date ? (
        <HealthSnapshotCards
          experiment={experiment}
          snapshot={snapshot}
          traffic={traffic}
          phase={phase}
          datasource={datasource ?? null}
          exposureQuery={exposureQuery}
          healthIssues={healthIssues}
          handleHealthNotification={handleHealthNotification}
          healthTabConfigParams={healthTabConfigParams}
          hasPermissionToConfigHealthTag={hasPermissionToConfigHealthTag}
          isBandit={isBandit}
          isHoldout={isHoldout}
          showMultipleExposures={showMultipleExposures}
          onViewMultipleExposures={
            canRunExposureLogs
              ? () => setMultipleExposuresRequest((n) => n + 1)
              : undefined
          }
          decisionFrameworkEnabled={decisionFrameworkEnabled}
        />
      ) : null}
      <ExposureLogsCard
        key={[
          experiment.id,
          experiment.datasource,
          experiment.exposureQueryId,
          experiment.exposureQueryIdentifierType ?? "",
          phase,
        ].join("-")}
        experiment={experiment}
        isTabActive={isTabActive}
        phase={phase}
        multipleExposuresRequest={multipleExposuresRequest}
      />
    </>
  );
}

const numberFormatter = new Intl.NumberFormat();

function ClusterIssueCards({
  snapshot,
  onNotify,
}: {
  snapshot: ExperimentSnapshotInterface;
  onNotify: (issue: IssueValue) => void;
}) {
  const { t } = useLingui();
  const clusterId = snapshot.settings.exposureQueryIdentifierType;
  const subUnitId = snapshot.settings.clusterSubUnitIdentifier;
  const clusterIds =
    snapshot.settings.isClusterExperiment && clusterId && subUnitId
      ? { cluster: clusterId, subUnit: subUnitId }
      : null;
  const clusterAssignment = snapshot.health?.clusterAssignment;
  const clusterSubUnitMapping = snapshot.health?.clusterSubUnitMapping;
  if (!clusterIds || (!clusterAssignment && !clusterSubUnitMapping)) {
    return null;
  }
  // "1 of 25 region_id values": the noun follows the total, the verb the count.
  const { cluster, subUnit } = clusterIds;
  const mixedClusters = clusterAssignment?.mixedClusters ?? 0;
  const totalClusters = clusterAssignment?.totalClusters ?? 0;
  const multiClusterUnits = clusterSubUnitMapping?.multiClusterUnits ?? 0;
  const totalUnits = clusterSubUnitMapping?.totalUnits ?? 0;
  const mixedClustersText = numberFormatter.format(mixedClusters);
  const totalClustersText = numberFormatter.format(totalClusters);
  const multiClusterUnitsText = numberFormatter.format(multiClusterUnits);
  const totalUnitsText = numberFormatter.format(totalUnits);

  return (
    <>
      {clusterSubUnitMapping ? (
        <div id="clusterMapping" style={{ scrollMarginTop: "100px" }}>
          <ClusterIssueCard
            id="clusterMapping"
            title={t`Cluster Mapping Check`}
            description={
              <Trans>
                Detects whether each <IdentifierCode>{subUnit}</IdentifierCode>{" "}
                belongs to only one <IdentifierCode>{cluster}</IdentifierCode>
              </Trans>
            }
            affectedCount={clusterSubUnitMapping.multiClusterUnits}
            totalCount={clusterSubUnitMapping.totalUnits}
            error={clusterSubUnitMapping.error}
            onNotify={onNotify}
            healthyMessage={
              <Trans>
                Every <IdentifierCode>{subUnit}</IdentifierCode> mapped to one{" "}
                <IdentifierCode>{cluster}</IdentifierCode>.
              </Trans>
            }
            belowThresholdMessage={(threshold, share) => (
              <Trans>
                {multiClusterUnitsText} of {totalUnitsText}{" "}
                <IdentifierCode>{subUnit}</IdentifierCode>{" "}
                <Plural value={totalUnits} one="value" other="values" /> (
                {share}) appeared in more than one{" "}
                <IdentifierCode>{cluster}</IdentifierCode> and{" "}
                <Plural value={multiClusterUnits} one="was" other="were" />{" "}
                removed from results, but that is below your threshold of{" "}
                {threshold}.
              </Trans>
            )}
            warningMessage={(share) => (
              <Trans>
                {multiClusterUnitsText} of {totalUnitsText}{" "}
                <IdentifierCode>{subUnit}</IdentifierCode>{" "}
                <Plural value={totalUnits} one="value" other="values" /> (
                {share}) appeared in more than one{" "}
                <IdentifierCode>{cluster}</IdentifierCode> and{" "}
                <Plural value={multiClusterUnits} one="was" other="were" />{" "}
                automatically removed from results. Check that{" "}
                <IdentifierCode>{cluster}</IdentifierCode> is a stable grouping
                for each <IdentifierCode>{subUnit}</IdentifierCode>.
              </Trans>
            )}
          />
        </div>
      ) : null}
      {clusterAssignment ? (
        <div id="clusterAssignment" style={{ scrollMarginTop: "100px" }}>
          <ClusterIssueCard
            id="clusterAssignment"
            title={t`Cluster Assignment Check`}
            description={
              <Trans>
                Detects whether every <IdentifierCode>{subUnit}</IdentifierCode>{" "}
                in a <IdentifierCode>{cluster}</IdentifierCode> saw the same
                variation
              </Trans>
            }
            affectedCount={clusterAssignment.mixedClusters}
            totalCount={clusterAssignment.totalClusters}
            error={clusterAssignment.error}
            onNotify={onNotify}
            healthyMessage={
              <Trans>
                Every <IdentifierCode>{cluster}</IdentifierCode> had a single
                variation.
              </Trans>
            }
            belowThresholdMessage={(threshold, share) => (
              <Trans>
                {mixedClustersText} of {totalClustersText}{" "}
                <IdentifierCode>{cluster}</IdentifierCode>{" "}
                <Plural value={totalClusters} one="value" other="values" /> (
                {share}) had <IdentifierCode>{subUnit}</IdentifierCode> values
                in more than one variation and{" "}
                <Plural value={mixedClusters} one="was" other="were" /> removed
                from results, but that is below your threshold of {threshold}.
              </Trans>
            )}
            warningMessage={(share) => (
              <Trans>
                {mixedClustersText} of {totalClustersText}{" "}
                <IdentifierCode>{cluster}</IdentifierCode>{" "}
                <Plural value={totalClusters} one="value" other="values" /> (
                {share}) had <IdentifierCode>{subUnit}</IdentifierCode> values
                in more than one variation and{" "}
                <Plural value={mixedClusters} one="was" other="were" />{" "}
                automatically removed from results. Check that the{" "}
                <IdentifierCode>{cluster}</IdentifierCode> in your assignment
                query matches the attribute the SDK hashes on.
              </Trans>
            )}
          />
        </div>
      ) : null}
    </>
  );
}

function HealthSnapshotCards({
  experiment,
  snapshot,
  traffic,
  phase,
  datasource,
  exposureQuery,
  healthIssues,
  handleHealthNotification,
  healthTabConfigParams,
  hasPermissionToConfigHealthTag,
  isBandit,
  isHoldout,
  showMultipleExposures,
  onViewMultipleExposures,
  decisionFrameworkEnabled,
}: {
  experiment: ExperimentInterfaceStringDates;
  snapshot: ExperimentSnapshotInterface;
  traffic: ExperimentSnapshotTraffic;
  phase: number;
  datasource: DataSourceInterfaceWithParams | null;
  exposureQuery?: ExposureQuery;
  healthIssues: IssueValue[];
  handleHealthNotification: (issue: IssueValue) => void;
  healthTabConfigParams: HealthTabConfigParams;
  hasPermissionToConfigHealthTag: boolean;
  isBandit: boolean;
  isHoldout: boolean;
  showMultipleExposures: boolean;
  onViewMultipleExposures?: () => void;
  decisionFrameworkEnabled?: boolean;
}) {
  const totalUsers =
    traffic.overall?.variationUnits?.reduce((acc, a) => acc + a, 0) ?? 0;

  const isClusterExperiment = !!snapshot.settings.isClusterExperiment;

  const subUnitMultipleExposures = snapshot.health?.subUnitMultipleExposures;
  const multipleExposuresCount =
    isClusterExperiment && subUnitMultipleExposures
      ? subUnitMultipleExposures.multipleExposedSubUnits
      : snapshot.multipleExposures;
  const multipleExposuresTotalUnits =
    isClusterExperiment && subUnitMultipleExposures
      ? subUnitMultipleExposures.totalSubUnits
      : totalUsers;
  const multipleExposuresError = isClusterExperiment
    ? subUnitMultipleExposures?.error
    : undefined;

  // Sub-unit traffic would give an invalid SRM for a cluster experiment, so
  // it's never a fallback for missing cluster traffic.
  const srmTraffic = isClusterExperiment
    ? snapshot.health?.clusterTraffic
    : traffic;
  const srmTotalUsers =
    srmTraffic?.overall?.variationUnits?.reduce((acc, a) => acc + a, 0) ?? 0;

  const phaseObj = experiment.phases?.[phase];
  const exposureIdentifierType = snapshot.settings.exposureQueryIdentifierType;

  const variations = getLatestPhaseVariations(experiment).map((v, i) => {
    return {
      id: v.key || v.index + "",
      index: v.index,
      name: v.name,
      weight: phaseObj?.variationWeights?.[i] || 0,
    };
  });

  return (
    <div className="mt-2">
      <IssueTags issues={healthIssues} />
      <TrafficCard
        traffic={traffic}
        variations={variations}
        isBandit={isBandit}
        cluster={
          snapshot.settings.isClusterExperiment &&
          snapshot.settings.exposureQueryIdentifierType &&
          snapshot.settings.clusterSubUnitIdentifier
            ? {
                identifier: snapshot.settings.exposureQueryIdentifierType,
                subUnitIdentifier: snapshot.settings.clusterSubUnitIdentifier,
                traffic: snapshot.health?.clusterTraffic,
              }
            : undefined
        }
        disableDimensionSRM={isClusterExperiment}
      />
      <div
        id="balanceCheck"
        style={{ scrollMarginTop: SCROLL_MARGIN_UNDER_TABS }}
      >
        {isBandit ? (
          <BanditSRMCard
            experiment={experiment}
            snapshot={snapshot}
            phase={phaseObj}
            onNotify={handleHealthNotification}
          />
        ) : srmTraffic ? (
          <SRMCard
            traffic={srmTraffic}
            variations={variations}
            totalUsers={srmTotalUsers}
            onNotify={handleHealthNotification}
            snapshotId={snapshot.id}
            dataSource={datasource}
            exposureQuery={exposureQuery}
            healthTabConfigParams={healthTabConfigParams}
            canConfigHealthTab={hasPermissionToConfigHealthTag}
            hideDimensions={isClusterExperiment}
          />
        ) : (
          <Callout status="info" my="4">
            <Trans>
              The balance check per{" "}
              <IdentifierCode>{exposureIdentifierType}</IdentifierCode>{" "}
              isn&apos;t available for this experiment yet.
            </Trans>
          </Callout>
        )}
      </div>
      {!isBandit && snapshot.settings.regressionAdjustmentEnabled && (
        <div
          id="covariateBalanceCheck"
          style={{
            scrollMarginTop: SCROLL_MARGIN_UNDER_TABS,
          }}
        >
          <CovariateImbalanceCard
            experiment={experiment}
            variations={variations}
            snapshot={snapshot}
            onNotify={handleHealthNotification}
          />
        </div>
      )}
      {showMultipleExposures && (
        <div
          id="multipleExposures"
          style={{
            scrollMarginTop: SCROLL_MARGIN_UNDER_TABS,
          }}
        >
          <MultipleExposuresCard
            totalUsers={multipleExposuresTotalUnits}
            onNotify={handleHealthNotification}
            multipleExposures={multipleExposuresCount}
            snapshotId={snapshot.id}
            isClusterExperiment={isClusterExperiment}
            error={multipleExposuresError}
            onViewExposures={onViewMultipleExposures}
          />
        </div>
      )}

      <ClusterIssueCards
        snapshot={snapshot}
        onNotify={handleHealthNotification}
      />

      {!isBandit &&
      !isHoldout &&
      (decisionFrameworkEnabled ?? DEFAULT_DECISION_FRAMEWORK_ENABLED) ? (
        <PowerCard
          experiment={experiment}
          snapshot={snapshot}
          onNotify={handleHealthNotification}
        />
      ) : null}
    </div>
  );
}

import { useCallback, useMemo } from "react";
import {
  getHealthSettings,
  getExperimentResultStatus,
  resolveDecisionCriteria,
  getStatusIndicatorData,
} from "shared/enterprise";
import {
  DecisionCriteriaData,
  ExperimentDataForStatusStringDates,
  ExperimentHealthSettings,
} from "shared/types/experiment";
import { MetricGroupInterface } from "shared/types/metric-groups";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";

export function useRunningExperimentStatus() {
  const { hasCommercialFeature } = useUser();
  const { decisionCriteria, metricGroups } = useDefinitions();
  const settings = useOrgSettings();
  const healthSettings = getHealthSettings(
    settings,
    hasCommercialFeature("decision-framework"),
  );

  const getDecisionCriteria = (experimentCriteriaId?: string) =>
    resolveDecisionCriteria({
      experimentCriteriaId,
      orgDefaultCriteriaId: settings?.defaultDecisionCriteriaId,
      customCriteria: decisionCriteria,
    });

  return {
    getDecisionCriteria,
    getRunningExperimentResultStatus: (
      experimentData: ExperimentDataForStatusStringDates,
    ) =>
      getRunningExperimentResultStatus({
        experimentData,
        healthSettings,
        metricGroups,
        decisionCriteria: getDecisionCriteria(
          experimentData.decisionFrameworkSettings?.decisionCriteriaId,
        ),
      }),
  };
}

export function useHealthSettings(): ExperimentHealthSettings {
  const settings = useOrgSettings();
  const hasDecisionFramework =
    useUser().hasCommercialFeature("decision-framework");
  return useMemo(
    () => getHealthSettings(settings, hasDecisionFramework),
    [settings, hasDecisionFramework],
  );
}

export function useExperimentStatusIndicator() {
  const settings = useOrgSettings();
  const { decisionCriteria, metricGroups, getExperimentMetricById } =
    useDefinitions();
  const healthSettings = useHealthSettings();

  return useCallback(
    (
      experimentData: ExperimentDataForStatusStringDates,
      skipArchived: boolean = false,
    ) =>
      getStatusIndicatorData({
        experimentData,
        skipArchived,
        healthSettings,
        decisionCriteria: resolveDecisionCriteria({
          experimentCriteriaId:
            experimentData.decisionFrameworkSettings?.decisionCriteriaId,
          orgDefaultCriteriaId: settings?.defaultDecisionCriteriaId,
          customCriteria: decisionCriteria,
        }),
        metricGroups,
        resolveMetricName: (metricId) =>
          getExperimentMetricById(metricId)?.name ?? metricId,
      }),
    [
      healthSettings,
      decisionCriteria,
      settings?.defaultDecisionCriteriaId,
      metricGroups,
      getExperimentMetricById,
    ],
  );
}

function getRunningExperimentResultStatus({
  experimentData,
  healthSettings,
  decisionCriteria,
  metricGroups,
}: {
  experimentData: ExperimentDataForStatusStringDates;
  healthSettings: ExperimentHealthSettings;
  decisionCriteria: DecisionCriteriaData;
  metricGroups: MetricGroupInterface[];
}) {
  if (experimentData.status !== "running") {
    return undefined;
  }
  return getExperimentResultStatus({
    experimentData,
    healthSettings,
    decisionCriteria,
    metricGroups,
  });
}

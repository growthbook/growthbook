import {
  getHealthSettings,
  getExperimentResultStatus,
  resolveDecisionCriteria,
  getStatusIndicatorData,
} from "shared/enterprise";
import {
  DecisionCriteriaData,
  DecisionCriteriaInterface,
  ExperimentDataForStatusStringDates,
  ExperimentHealthSettings,
} from "shared/types/experiment";
import { MetricGroupInterface } from "shared/types/metric-groups";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";

function getExperimentDecisionCriteria({
  orgCustomDecisionCriterias,
  experimentDecisionCriteriaId,
  defaultDecisionCriteriaId,
}: {
  orgCustomDecisionCriterias: DecisionCriteriaInterface[];
  experimentDecisionCriteriaId?: string;
  defaultDecisionCriteriaId?: string;
}): DecisionCriteriaData {
  return resolveDecisionCriteria(
    experimentDecisionCriteriaId ?? defaultDecisionCriteriaId,
    (id) => orgCustomDecisionCriterias.find((dc) => dc.id === id),
    defaultDecisionCriteriaId,
  );
}

export function useRunningExperimentStatus() {
  const { hasCommercialFeature } = useUser();
  const { decisionCriteria, metricGroups } = useDefinitions();
  const settings = useOrgSettings();
  const healthSettings = getHealthSettings(
    settings,
    hasCommercialFeature("decision-framework"),
  );

  return {
    getDecisionCriteria: (experimentDecisionCriteriaId?: string) =>
      getExperimentDecisionCriteria({
        orgCustomDecisionCriterias: decisionCriteria,
        experimentDecisionCriteriaId,
        defaultDecisionCriteriaId: settings?.defaultDecisionCriteriaId,
      }),
    getRunningExperimentResultStatus: (
      experimentData: ExperimentDataForStatusStringDates,
    ) =>
      getRunningExperimentResultStatus({
        experimentData,
        healthSettings,
        metricGroups,
        decisionCriteria: getExperimentDecisionCriteria({
          orgCustomDecisionCriterias: decisionCriteria,
          experimentDecisionCriteriaId:
            experimentData.decisionFrameworkSettings?.decisionCriteriaId,
          defaultDecisionCriteriaId: settings?.defaultDecisionCriteriaId,
        }),
      }),
  };
}

export function useExperimentStatusIndicator() {
  const { hasCommercialFeature } = useUser();
  const { decisionCriteria, metricGroups, getExperimentMetricById } =
    useDefinitions();
  const settings = useOrgSettings();
  const healthSettings = getHealthSettings(
    settings,
    hasCommercialFeature("decision-framework"),
  );

  return (
    experimentData: ExperimentDataForStatusStringDates,
    skipArchived: boolean = false,
  ) =>
    getStatusIndicatorData({
      experimentData,
      skipArchived,
      healthSettings,
      decisionCriteria: getExperimentDecisionCriteria({
        orgCustomDecisionCriterias: decisionCriteria,
        experimentDecisionCriteriaId:
          experimentData.decisionFrameworkSettings?.decisionCriteriaId,
        defaultDecisionCriteriaId: settings?.defaultDecisionCriteriaId,
      }),
      metricGroups,
      resolveMetricName: (metricId) =>
        getExperimentMetricById(metricId)?.name ?? metricId,
    });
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

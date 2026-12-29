import React, { FC, useCallback, useMemo, useState } from "react";
import {
  UseFormReturn,
  useFieldArray,
  useForm,
  FormProvider,
} from "react-hook-form";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { getValidDate } from "shared/dates";
import {
  DEFAULT_LOOKBACK_OVERRIDE_VALUE_UNIT,
  MAX_PRECOMPUTED_UNIT_DIMENSIONS,
} from "shared/constants";
import {
  resolveAnalysisIdentifierType,
  isProjectListValidForProject,
  getHashAttributeIdentifierTypeMap,
  getSelectableIdentifierTypes,
} from "shared/util";
import { getScopedSettings, getUnsetAnalysisSettings } from "shared/settings";
import {
  getClusterSubUnit,
  getDatasourcePrecomputedSqlDimensions,
  getLatestPhaseVariations,
  isDimensionOfferedForProject,
  precomputedDimensionsEnabled,
} from "shared/experiments";
import { Box, Flex, Separator } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import {
  getDefaultIdentifierType,
  getExposureQueriesInScope,
  getExposureQuery,
  getSavedExposureQueryId,
  getUnavailableDefaultQueryId,
  omitUnavailableDefaultQuery,
  UNAVAILABLE_ASSIGNMENT_QUERY_LABEL,
} from "@/services/datasources";
import useOrgSettings from "@/hooks/useOrgSettings";
import AssignmentQueryFields, {
  AssignmentQueryDriftWarning,
  ClusterExperimentFields,
  CLUSTER_OFF_FOR_DATASOURCE_MESSAGE,
  getClusterUnavailableQueryMessage,
  getClusterChangeAfterLaunch,
  POST_STRATIFICATION_CLUSTER_MESSAGE,
  useAssignmentQuerySelection,
} from "@/components/Experiment/AssignmentQueryFields";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import { useUser } from "@/services/UserContext";
import { hasFileConfig } from "@/services/env";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import StatsEngineSelect from "@/components/Settings/forms/StatsEngineSelect";
import Field from "@/components/Forms/Field";
import SelectField from "@/components/Forms/SelectField";
import UpgradeMessage from "@/components/Marketing/UpgradeMessage";
import UpgradeModal from "@/components/Settings/UpgradeModal";
import BanditSettings from "@/components/GeneralSettings/BanditSettings";
import HelperText from "@/ui/HelperText";
import Callout from "@/ui/Callout";
import DatePicker from "@/components/DatePicker";
import {
  datasourceHasWritableEphemeralPipeline,
  getIneligibleClusterMetrics,
  getIsExperimentIncludedInIncrementalRefresh,
} from "@/services/experiments";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import Text from "@/ui/Text";
import Checkbox from "@/ui/Checkbox";
import AdvancedSection from "@/components/AdvancedSection";
import MetricAnalysisWindowSelector from "./MetricAnalysisWindowSelector";
import MetricsOverridesSelector from "./MetricsOverridesSelector";
import CustomMetricSlicesSelector from "./CustomMetricSlicesSelector";
import PrecomputedSqlDimensionsField from "./PrecomputedSqlDimensionsField";
import {
  EditMetricsFormInterface,
  fixMetricOverridesBeforeSaving,
  getDefaultMetricOverridesFormValue,
} from "./EditMetricsForm";
import ActivationMetricRow from "./ActivationMetricRow";
import {
  ConversionWindowsRow,
  QueryFilterHelp,
  SettingsCard,
} from "./TabbedPage/AnalysisPlanAdvanced";
import SetupFieldRow, { SetupFieldGroup } from "./TabbedPage/SetupFieldRow";
import { QuickEditRow } from "./TabbedPage/QuickEditButton";
import BanditDecisionMetricSettings from "./BanditDecisionMetricSettings";
import ExperimentMetricsSelector from "./ExperimentMetricsSelector";

export type AnalysisFormFocus = "datasource" | "exposureQuery" | "goalMetrics";

export const DATASOURCE_CHANGE_NOTE =
  "Metrics and segments that aren't from the new Data Source are removed.";

export const getIneligibleGroupsMessage = (groupNames: string[]) =>
  `Remove these metric groups before saving. They include metrics that cluster experiments can't analyze: ${groupNames.join(", ")}.`;

export function IneligibleClusterMetricsCallouts({
  ineligible,
}: {
  ineligible: ReturnType<typeof getIneligibleClusterMetrics>;
}) {
  return (
    <>
      {ineligible.droppedNames.length > 0 && (
        <Callout status="warning" mb="3">
          {`Saving will remove metrics that cluster experiments can't analyze: ${ineligible.droppedNames.join(", ")}.`}
        </Callout>
      )}
      {ineligible.groupNames.length > 0 && (
        <Callout status="warning" mb="3">
          {getIneligibleGroupsMessage(ineligible.groupNames)}
        </Callout>
      )}
    </>
  );
}

const AnalysisForm: FC<{
  experiment: ExperimentInterfaceStringDates;
  envs: string[];
  phase: number;
  cancel: () => void;
  mutate: () => void;
  editVariationIds?: boolean;
  editDates?: boolean;
  editMetrics?: boolean;
  source?: string;
  /**
   * A holdout's assignment query must cover every Project the holdout spans.
   */
  holdoutProjects?: string[];
  /** Opens with this field focused. */
  focus?: AnalysisFormFocus | null;
}> = ({
  experiment,
  envs,
  cancel,
  mutate,
  phase,
  source,
  holdoutProjects,
  editVariationIds = true,
  editDates = true,
  editMetrics = false,
  focus = null,
}) => {
  const {
    segments,
    getProjectById,
    getDatasourceById,
    getExperimentMetricById,
    getSegmentById,
    datasources,
    dimensions,
    getFactTableById,
    metricGroups,
  } = useDefinitions();

  const { organization, hasCommercialFeature } = useUser();

  const permissionsUtil = usePermissionsUtil();

  const orgSettings = useOrgSettings();

  const hasOverrideMetricsFeature = hasCommercialFeature("override-metrics");
  const [upgradeModal, setUpgradeModal] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [editingDataSource, setEditingDataSource] = useState(
    !experiment.datasource || !experiment.exposureQueryId,
  );

  const pid = experiment?.project;
  const project = pid ? getProjectById(pid) : null;

  const { settings: scopedSettings } = getScopedSettings({
    organization,
    project: project ?? undefined,
    experiment,
  });

  // What the experiment leaves unset starts at what saving it will store.
  const settled = {
    ...experiment,
    ...getUnsetAnalysisSettings({
      organization,
      project: project ?? undefined,
      experiment,
    }),
  };

  const hasRegressionAdjustmentFeature = hasCommercialFeature(
    "regression-adjustment",
  );
  const hasPostStratificationFeature = hasCommercialFeature(
    "post-stratification",
  );
  const hasSequentialTestingFeature =
    hasCommercialFeature("sequential-testing");

  let canRunExperiment = !experiment.archived;
  if (envs.length > 0) {
    if (!permissionsUtil.canRunExperiment(experiment, envs)) {
      canRunExperiment = false;
    }
  }

  const phaseObj = experiment.phases[phase];
  const initialDatasource = getDatasourceById(experiment.datasource);
  const initialDatasourceSettings = initialDatasource?.settings;
  const unavailableDefaultQueryId =
    experiment.status === "draft"
      ? null
      : getUnavailableDefaultQueryId(initialDatasource, experiment);
  const savedExposureQueryId =
    unavailableDefaultQueryId ?? experiment.exposureQueryId;
  const initialExposureQuery = getExposureQuery(
    initialDatasourceSettings,
    savedExposureQueryId,
    experiment.userIdType,
  );
  // A drifted or unavailable query keeps its identifier so the form can flag it
  const initialIdentifierType = initialExposureQuery
    ? resolveAnalysisIdentifierType(
        initialExposureQuery,
        experiment.exposureQueryIdentifierType,
      )
    : savedExposureQueryId
      ? experiment.exposureQueryIdentifierType
      : getDefaultIdentifierType({
          identifierTypes: getSelectableIdentifierTypes(
            initialDatasource
              ? getExposureQueriesInScope(
                  initialDatasource,
                  experiment.project,
                  holdoutProjects,
                )
              : [],
          ),
          hashAttributeIdentifierTypeMap:
            getHashAttributeIdentifierTypeMap(initialDatasource),
          hashAttribute: experiment.hashAttribute,
        });

  const form = useForm({
    defaultValues: {
      trackingKey: experiment.trackingKey || "",
      datasource: experiment.datasource || "",
      exposureQueryId: getSavedExposureQueryId(
        initialDatasourceSettings,
        savedExposureQueryId,
        experiment.userIdType,
      ),
      exposureQueryIdentifierType: initialIdentifierType,
      isClusterExperiment: !!experiment.isClusterExperiment,
      clusterSubUnitIdentifier: experiment.clusterSubUnitIdentifier ?? "",
      activationMetric: experiment.activationMetric || "",
      segment: experiment.segment || "",
      queryFilter: experiment.queryFilter || "",
      skipPartialData: experiment.skipPartialData ? "strict" : "loose",
      attributionModel:
        experiment.attributionModel ||
        orgSettings.attributionModel ||
        "firstExposure",
      dateStarted: getValidDate(phaseObj?.dateStarted ?? "").toISOString(),
      dateEnded: getValidDate(phaseObj?.dateEnded ?? "").toISOString(),
      variations: getLatestPhaseVariations(experiment) || [],
      phases: experiment.phases || [],
      sequentialTestingEnabled:
        hasSequentialTestingFeature && !!settled.sequentialTestingEnabled,
      sequentialTestingTuningParameter:
        settled.sequentialTestingTuningParameter,
      goalMetrics: experiment.goalMetrics,
      guardrailMetrics: experiment.guardrailMetrics || [],
      secondaryMetrics: experiment.secondaryMetrics || [],
      customMetricSlices: experiment.customMetricSlices || [],
      precomputedUnitDimensionIds: experiment.precomputedUnitDimensionIds || [],
      overridePrecomputedUnitDimensions:
        !!experiment.overridePrecomputedUnitDimensions,
      metricOverrides: getDefaultMetricOverridesFormValue(
        experiment.metricOverrides || [],
        getExperimentMetricById,
        orgSettings,
      ),
      lookbackOverride: experiment.lookbackOverride
        ? experiment.lookbackOverride.type === "date"
          ? {
              type: "date" as const,
              value: getValidDate(experiment.lookbackOverride.value),
            }
          : {
              ...experiment.lookbackOverride,
              valueUnit:
                experiment.lookbackOverride.valueUnit ??
                DEFAULT_LOOKBACK_OVERRIDE_VALUE_UNIT,
            }
        : undefined,
      statsEngine: settled.statsEngine,
      regressionAdjustmentEnabled: settled.regressionAdjustmentEnabled,
      postStratificationEnabled: settled.postStratificationEnabled,
      type: experiment.type || "standard",
      banditScheduleValue:
        experiment.banditScheduleValue ??
        scopedSettings.banditScheduleValue.value,
      banditScheduleUnit:
        experiment.banditScheduleUnit ??
        scopedSettings.banditScheduleUnit.value,
      banditBurnInValue:
        experiment.banditBurnInValue ?? scopedSettings.banditBurnInValue.value,
      banditBurnInUnit:
        experiment.banditBurnInUnit ?? scopedSettings.banditBurnInUnit.value,
      banditConversionWindowValue: experiment.banditConversionWindowValue as
        | number
        | undefined,
      banditConversionWindowUnit: (experiment.banditConversionWindowUnit ??
        "hours") as "hours" | "days",
      disableStickyBucketing: experiment.disableStickyBucketing ?? false,
    },
  });

  const [disableBanditConversionWindow, setDisableBanditConversionWindow] =
    useState(() => {
      if (experiment.type !== "multi-armed-bandit") return false;
      const hasOverride =
        experiment.banditConversionWindowValue != null &&
        experiment.banditConversionWindowUnit != null;
      return !hasOverride;
    });

  const { apiCall } = useAuth();

  const datasource = getDatasourceById(form.watch("datasource"));
  const datasourceProperties = datasource?.properties;

  const filteredSegments = segments.filter(
    (s) => s.datasource === datasource?.id,
  );

  // Error: Type instantiation is excessively deep and possibly infinite.
  const variations = useFieldArray({
    control: form.control,
    name: "variations",
  });

  const exposureQueryId = form.watch("exposureQueryId");
  const exposureQueryIdentifierType = form.watch("exposureQueryIdentifierType");
  const exposureQuery = datasource?.settings?.queries?.exposure?.find(
    (e) => e.id === exposureQueryId,
  );

  const setExposureQueryId = useCallback(
    (value: string) => form.setValue("exposureQueryId", value),
    [form],
  );
  const setExposureQueryIdentifierType = useCallback(
    (identifierType: string | undefined) => {
      form.setValue("exposureQueryIdentifierType", identifierType);
      if (!identifierType) return;
      const selectedUnitDimensionIds =
        form.getValues("precomputedUnitDimensionIds") || [];
      if (!selectedUnitDimensionIds.length) return;
      const datasourceId = form.getValues("datasource");
      const kept = selectedUnitDimensionIds.filter((id) => {
        const dimension = dimensions.find((d) => d.id === id);
        return (
          dimension?.datasource === datasourceId &&
          dimension.userIdType === identifierType
        );
      });
      form.setValue("precomputedUnitDimensionIds", kept);
      // With no dimensions left to override with, go back to the Data Source's
      if (!kept.length)
        form.setValue("overridePrecomputedUnitDimensions", false);
    },
    [form, dimensions],
  );
  const assignmentQuerySelection = useAssignmentQuerySelection({
    datasource,
    project: experiment.project,
    holdoutProjects,
    hashAttribute: experiment.hashAttribute,
    exposureQueryId,
    identifierType: exposureQueryIdentifierType,
    setExposureQueryId,
    setIdentifierType: setExposureQueryIdentifierType,
    autoRepair: false,
    savedSelection: {
      datasource: experiment.datasource,
      exposureQueryId: savedExposureQueryId,
    },
  });

  const type = form.watch("type");
  const isBandit = type === "multi-armed-bandit";
  const isHoldout = type === "holdout";

  const supportsClusterExperiments = !!datasource?.properties?.exposureQueries;
  const isClusterExperiment =
    supportsClusterExperiments && form.watch("isClusterExperiment");
  const clusterSubUnitIdentifier = form.watch("clusterSubUnitIdentifier");
  const goalMetrics = form.watch("goalMetrics");
  const secondaryMetrics = form.watch("secondaryMetrics");
  const guardrailMetrics = form.watch("guardrailMetrics");
  // Same inputs as the metric pickers, so both agree on what's eligible.
  const ineligibleClusterMetrics = useMemo(() => {
    const clusterSubUnit = getClusterSubUnit({
      isClusterExperiment,
      clusterSubUnitIdentifier,
    });
    return getIneligibleClusterMetrics(
      clusterSubUnit && exposureQuery
        ? [...goalMetrics, ...secondaryMetrics, ...guardrailMetrics]
        : [],
      {
        clusterIdentifier: exposureQueryIdentifierType,
        clusterSubUnitIdentifier: clusterSubUnit,
        getFactTable: getFactTableById,
        datasourceSettings: datasource?.settings,
        metricGroups,
        getExperimentMetricById,
      },
    );
  }, [
    isClusterExperiment,
    exposureQueryIdentifierType,
    clusterSubUnitIdentifier,
    goalMetrics,
    secondaryMetrics,
    guardrailMetrics,
    metricGroups,
    getFactTableById,
    exposureQuery,
    datasource,
    getExperimentMetricById,
  ]);

  const isExperimentIncludedInIncrementalRefresh =
    getIsExperimentIncludedInIncrementalRefresh(
      datasource ?? undefined,
      experiment.id,
      experiment.type,
    );

  const datasourceField = form.watch("datasource");
  const hasPipelineModeFeature = hasCommercialFeature("pipeline-mode");
  const precomputedUnitDimensionOptions = useMemo(
    () =>
      dimensions
        .filter(
          (d) =>
            d.datasource === datasourceField &&
            (!exposureQuery ||
              d.userIdType ===
                resolveAnalysisIdentifierType(
                  exposureQuery,
                  exposureQueryIdentifierType,
                )) &&
            isDimensionOfferedForProject(
              d,
              experiment.project,
              experiment.precomputedUnitDimensionIds ?? [],
            ),
        )
        .map((d) => ({ label: d.name, value: d.id })),
    [
      dimensions,
      datasourceField,
      exposureQuery,
      exposureQueryIdentifierType,
      experiment.project,
      experiment.precomputedUnitDimensionIds,
    ],
  );
  const datasourceHasWritableEphemeralPipelineEnabled = useMemo(
    () =>
      datasourceHasWritableEphemeralPipeline(
        datasource,
        hasPipelineModeFeature,
      ),
    [datasource, hasPipelineModeFeature],
  );

  if (upgradeModal) {
    return (
      <UpgradeModal
        close={() => setUpgradeModal(false)}
        source="override-metrics"
        commercialFeature="override-metrics"
      />
    );
  }

  const hasMetrics =
    form.watch("goalMetrics").length > 0 ||
    form.watch("guardrailMetrics").length > 0 ||
    form.watch("secondaryMetrics").length > 0;
  // Under the Incremental Pipeline each one runs as its own breakdown
  const hasEligiblePrecomputedSqlDimensions =
    precomputedUnitDimensionOptions.length > 0 &&
    (datasourceHasWritableEphemeralPipelineEnabled ||
      isExperimentIncludedInIncrementalRefresh);
  const hasAdvancedSettings = !isBandit && !isHoldout;
  const showSegments =
    !!datasourceProperties?.experimentSegments && filteredSegments.length > 0;
  const hasExposureSettings =
    showSegments || datasourceProperties?.queryLanguage === "sql";
  const hasMetricSettings =
    !!datasourceProperties?.separateExperimentResultQueries || hasMetrics;
  const selectedPrecomputedUnitDimensionIds =
    form.watch("precomputedUnitDimensionIds") || [];
  const datasourcePrecomputedSqlDimensions =
    precomputedDimensionsEnabled(orgSettings) && exposureQuery
      ? getDatasourcePrecomputedSqlDimensions(dimensions, {
          datasourceId: datasourceField,
          userIdType: resolveAnalysisIdentifierType(
            exposureQuery,
            exposureQueryIdentifierType,
          ),
          project: experiment.project,
        })
      : [];

  const removeInvalidPrecomputedUnitDimensionIds = ({
    datasourceId,
    userIdType,
  }: {
    datasourceId: string;
    userIdType?: string;
  }) => {
    const selectedUnitDimensionIds =
      form.watch("precomputedUnitDimensionIds") || [];
    if (selectedUnitDimensionIds.length === 0) return;

    form.setValue(
      "precomputedUnitDimensionIds",
      selectedUnitDimensionIds.filter((id) => {
        const dimension = dimensions.find((d) => d.id === id);
        return (
          dimension?.datasource === datasourceId &&
          (!userIdType || dimension.userIdType === userIdType)
        );
      }),
    );
  };

  return (
    <ModalStandard
      trackingEventModalType="analysis-form"
      trackingEventModalSource={source}
      header={"Analysis Settings"}
      open={true}
      close={cancel}
      size="lg"
      submit={validatedSubmit(form, async (value) => {
        const { dateStarted, dateEnded, skipPartialData, ...values } = value;

        const body: Partial<ExperimentInterfaceStringDates> & {
          phaseStartDate: string;
          phaseEndDate?: string;
          currentPhase?: number;
        } = {
          ...omitUnavailableDefaultQuery(
            values,
            experiment,
            unavailableDefaultQueryId,
          ),
          currentPhase: phase,
          phaseStartDate: dateStarted,
          skipPartialData: skipPartialData === "strict",
        };

        fixMetricOverridesBeforeSaving(body.metricOverrides || []);

        const { droppedIds, groupNames } = ineligibleClusterMetrics;
        if (groupNames.length) {
          throw new Error(getIneligibleGroupsMessage(groupNames));
        }
        if (droppedIds.size) {
          const keep = (ids?: string[]) =>
            ids?.filter((id) => !droppedIds.has(id));
          body.goalMetrics = keep(body.goalMetrics);
          body.secondaryMetrics = keep(body.secondaryMetrics);
          body.guardrailMetrics = keep(body.guardrailMetrics);
        }

        if (!supportsClusterExperiments) {
          body.isClusterExperiment = false;
        }
        if (!body.isClusterExperiment) {
          delete body.clusterSubUnitIdentifier;
        }

        if (experiment.status === "stopped") {
          body.phaseEndDate = dateEnded;
        }
        // Include lookbackOverride; use undefined to clear when user selects "None"
        if (value.lookbackOverride !== undefined) {
          body.lookbackOverride = value.lookbackOverride;
        } else if (experiment.lookbackOverride !== undefined) {
          body.lookbackOverride = undefined;
        }

        // bandits
        if (
          body.type === "multi-armed-bandit" &&
          !hasCommercialFeature("multi-armed-bandits")
        ) {
          throw new Error("Bandits are a premium feature");
        }
        if (body.type === "multi-armed-bandit") {
          body.statsEngine = "bayesian";
          body.precomputedUnitDimensionIds = [];
          if (!body.datasource) {
            throw new Error("You must select a datasource");
          }
          if ((body.goalMetrics?.length ?? 0) !== 1) {
            throw new Error("You must select 1 decision metric");
          }
          const phaseId = (body.phases?.length ?? 0) - 1;
          if (body.phases?.[phaseId] && body.variations) {
            body.phases[phaseId].variationWeights = body.variations.map(
              () => 1 / (body?.variations?.length || 2),
            );
          }
          const banditScheduleHours =
            (body.banditScheduleValue ?? 0) *
            (body.banditScheduleUnit === "days" ? 24 : 1);
          if (banditScheduleHours < 0.25 || (body.banditBurnInValue ?? 0) < 0) {
            throw new Error("Invalid Bandit schedule");
          }
          if (disableBanditConversionWindow) {
            body.banditConversionWindowValue = null;
            body.banditConversionWindowUnit = null;
          } else if (
            !body.banditConversionWindowValue ||
            !body.banditConversionWindowUnit
          ) {
            throw new Error(
              "Enter a conversion window override or disable the conversion window override",
            );
          }
        }

        await apiCall(`/experiment/${experiment.id}`, {
          method: "POST",
          body: JSON.stringify(body),
        });
        mutate();
      })}
      cta="Save"
    >
      <Box>
        {isBandit && (
          <FormProvider {...form}>
            <BanditSettings
              page="experiment-settings"
              settings={scopedSettings}
              lockExploratoryStage={experiment.banditStage === "exploit"}
            />
            <hr className="my-3" />
            {experiment.status === "running" && (
              <HelperText status="info" mb="4">
                The following settings cannot be modified because the Bandit is
                already live
              </HelperText>
            )}
          </FormProvider>
        )}

        {!editingDataSource ? (
          <SetupFieldGroup>
            <QuickEditRow
              label="Edit data settings"
              onEdit={!isBandit ? () => setEditingDataSource(true) : null}
            >
              <Box flexGrow="1">
                <SetupFieldRow label="Data Source" content="text">
                  <Text color="text-high">
                    {datasource?.name || <em>None</em>}
                  </Text>
                </SetupFieldRow>
                {datasource?.properties?.exposureQueries && (
                  <>
                    <SetupFieldRow label="Identifier type" content="text">
                      <Text color="text-high">
                        {exposureQueryIdentifierType || <em>Choose...</em>}
                      </Text>
                    </SetupFieldRow>
                    {isClusterExperiment && (
                      <SetupFieldRow
                        label="Subunit identifier type"
                        content="text"
                      >
                        <Text color="text-high">
                          {clusterSubUnitIdentifier || <em>Choose...</em>}
                        </Text>
                      </SetupFieldRow>
                    )}
                    <SetupFieldRow label="Assignment query" content="text">
                      <Text color="text-high">
                        {exposureQuery?.name ||
                          (assignmentQuerySelection.unavailable ? (
                            UNAVAILABLE_ASSIGNMENT_QUERY_LABEL
                          ) : (
                            <em>Choose...</em>
                          ))}
                      </Text>
                      <AssignmentQueryDriftWarning
                        selection={assignmentQuerySelection}
                        as="helperText"
                      />
                    </SetupFieldRow>
                  </>
                )}
                {datasource && !isHoldout && (
                  <SetupFieldRow label="Experiment key" content="text">
                    <Text color="text-high">
                      {form.watch("trackingKey") || <em>None</em>}
                    </Text>
                  </SetupFieldRow>
                )}
              </Box>
            </QuickEditRow>
          </SetupFieldGroup>
        ) : (
          <>
            <SetupFieldRow label="Data Source">
              <SelectField
                value={datasource?.id || ""}
                autoFocus={focus === "datasource"}
                disabled={isBandit && experiment.status !== "draft"}
                onChange={(newDatasource) => {
                  form.setValue("datasource", newDatasource);

                  // If unsetting the datasource, leave all the other settings alone
                  // That way, it will be restored if the user switches back to the previous value
                  if (!newDatasource) {
                    return;
                  }

                  // If the exposure query is now invalid
                  const ds = getDatasourceById(newDatasource);
                  if (
                    !getExposureQuery(
                      ds?.settings,
                      form.watch("exposureQueryId"),
                    )
                  ) {
                    form.setValue("exposureQueryId", "");
                    form.setValue(
                      "exposureQueryIdentifierType",
                      getDefaultIdentifierType({
                        identifierTypes: getSelectableIdentifierTypes(
                          ds
                            ? getExposureQueriesInScope(
                                ds,
                                experiment.project,
                                holdoutProjects,
                              )
                            : [],
                        ),
                        hashAttributeIdentifierTypeMap:
                          getHashAttributeIdentifierTypeMap(ds),
                        hashAttribute: experiment.hashAttribute,
                      }),
                    );
                  }

                  // If the segment is now invalid
                  const segment = form.watch("segment");
                  if (
                    segment &&
                    getSegmentById(segment)?.datasource !== newDatasource
                  ) {
                    form.setValue("segment", "");
                  }

                  const isValidMetric = (id: string) =>
                    getExperimentMetricById(id)?.datasource === newDatasource;

                  // If the activationMetric is now invalid
                  const activationMetric = form.watch("activationMetric");
                  if (activationMetric && !isValidMetric(activationMetric)) {
                    form.setValue("activationMetric", "");
                  }

                  // Filter the selected metrics to only valid ones
                  const goals = form.watch("goalMetrics");
                  form.setValue("goalMetrics", goals.filter(isValidMetric));

                  const secondaryMetrics = form.watch("secondaryMetrics");
                  form.setValue(
                    "secondaryMetrics",
                    secondaryMetrics.filter(isValidMetric),
                  );

                  const guardrails = form.watch("guardrailMetrics");
                  form.setValue(
                    "guardrailMetrics",
                    guardrails.filter(isValidMetric),
                  );

                  removeInvalidPrecomputedUnitDimensionIds({
                    datasourceId: newDatasource,
                  });
                  // Its SQL dimensions don't apply to the new Data Source,
                  // so go back to that Data Source's own
                  form.setValue("overridePrecomputedUnitDimensions", false);
                }}
                options={datasources
                  .filter(
                    (ds) =>
                      ds.id === experiment.datasource ||
                      isProjectListValidForProject(
                        ds.projects,
                        experiment.project,
                      ),
                  )
                  .map((d) => ({
                    value: d.id,
                    label: `${d.name}${d.description ? ` — ${d.description}` : ""}`,
                  }))}
                className="portal-overflow-ellipsis"
                helpText={
                  experiment.datasource ? DATASOURCE_CHANGE_NOTE : undefined
                }
              />
              {experiment.isClusterExperiment &&
              datasource &&
              !supportsClusterExperiments ? (
                <HelperText status="warning" size="sm" mt="2">
                  {CLUSTER_OFF_FOR_DATASOURCE_MESSAGE}
                </HelperText>
              ) : null}
            </SetupFieldRow>
            {datasource?.properties?.exposureQueries && (
              <AssignmentQueryFields
                asRows
                selection={assignmentQuerySelection}
                placeholder="Choose..."
                autoFocus={focus === "exposureQuery"}
                disabled={isBandit && experiment.status !== "draft"}
              />
            )}
            {supportsClusterExperiments && !isBandit && !isHoldout && (
              <ClusterExperimentFields
                asRows
                datasource={datasource}
                exposureQuery={exposureQuery}
                identifierType={
                  exposureQuery
                    ? resolveAnalysisIdentifierType(
                        exposureQuery,
                        exposureQueryIdentifierType,
                      )
                    : undefined
                }
                isClusterExperiment={isClusterExperiment}
                subUnitIdentifier={clusterSubUnitIdentifier}
                setIsClusterExperiment={(value) =>
                  form.setValue("isClusterExperiment", value)
                }
                setSubUnitIdentifier={(value) =>
                  form.setValue("clusterSubUnitIdentifier", value)
                }
                changedAfterLaunch={getClusterChangeAfterLaunch(experiment, {
                  isClusterExperiment,
                  clusterSubUnitIdentifier,
                })}
                // Its subunits can't be listed, so keep the saved one as is.
                disabled={assignmentQuerySelection.unavailable}
                disabledReason={getClusterUnavailableQueryMessage(true)}
              />
            )}
            {datasource && !isHoldout && (
              <SetupFieldRow label="Experiment key">
                <Field
                  {...form.register("trackingKey")}
                  helpText={
                    <>
                      Unique identifier for this experiment, used to track
                      impressions and analyze results. Will match against the{" "}
                      <code>experiment_id</code> column in your data source.
                    </>
                  }
                  disabled={
                    !canRunExperiment ||
                    (isBandit && experiment.status !== "draft")
                  }
                />
              </SetupFieldRow>
            )}
          </>
        )}
        {editVariationIds && (
          <SetupFieldRow
            label="Variation IDs"
            tooltip="Matched against the variation_id column in your Data Source."
          >
            <Flex gap="3" wrap="wrap">
              {variations.fields.map((v, i) => (
                <Box key={i} flexGrow="1" flexBasis="120px">
                  <Field
                    label={v.name}
                    labelClassName="mb-0"
                    containerClassName="mb-0"
                    {...form.register(`variations.${i}.key`)}
                    placeholder={i + ""}
                  />
                </Box>
              ))}
            </Flex>
          </SetupFieldRow>
        )}
        {!!phaseObj &&
          editDates &&
          !isBandit &&
          !isHoldout &&
          experiment.status !== "draft" && (
            <>
              <SetupFieldRow
                label="Start time"
                tooltip="Only include users who entered the experiment on or after this date."
              >
                <DatePicker
                  timeZone="utc"
                  date={form.watch("dateStarted")}
                  setDate={(v) => {
                    form.setValue("dateStarted", v ? v.toISOString() : "");
                  }}
                  scheduleEndDate={form.watch("dateEnded")}
                  disableAfter={form.watch("dateEnded") || undefined}
                />
              </SetupFieldRow>
              {experiment.status === "stopped" && (
                <SetupFieldRow
                  label="End time"
                  tooltip="Only include users who entered the experiment on or before this date."
                >
                  <DatePicker
                    timeZone="utc"
                    date={form.watch("dateEnded")}
                    setDate={(v) => {
                      form.setValue("dateEnded", v ? v.toISOString() : "");
                    }}
                    scheduleStartDate={form.watch("dateStarted")}
                    disableBefore={form.watch("dateStarted") || undefined}
                  />
                </SetupFieldRow>
              )}
            </>
          )}
        <SetupFieldRow label="Stats engine">
          <Box maxWidth="300px">
            <StatsEngineSelect
              label={null}
              labelClassName=""
              containerClassName="mb-0"
              className=""
              value={form.watch("statsEngine")}
              onChange={(v) => {
                form.setValue("statsEngine", v);
              }}
              allowUndefined={false}
              disabled={isBandit}
            />
          </Box>
        </SetupFieldRow>
        {!isHoldout && (
          <SetupFieldRow label="Variance reduction" content="text">
            <Flex direction="column" gap="2" align="start">
              <Checkbox
                label={
                  <PremiumTooltip commercialFeature="regression-adjustment">
                    CUPED
                  </PremiumTooltip>
                }
                weight="regular"
                value={
                  hasRegressionAdjustmentFeature &&
                  !!form.watch("regressionAdjustmentEnabled")
                }
                setValue={(v) =>
                  form.setValue("regressionAdjustmentEnabled", v)
                }
                disabled={
                  !hasRegressionAdjustmentFeature ||
                  (isBandit && experiment.status !== "draft")
                }
              />
              {precomputedDimensionsEnabled(orgSettings) ? (
                <Checkbox
                  label={
                    // Upgrading wouldn't enable it, so only the cluster reason shows.
                    isClusterExperiment ? (
                      "Post-stratification"
                    ) : (
                      <PremiumTooltip commercialFeature="post-stratification">
                        Post-stratification
                      </PremiumTooltip>
                    )
                  }
                  weight="regular"
                  value={
                    hasPostStratificationFeature &&
                    !isClusterExperiment &&
                    !!form.watch("postStratificationEnabled")
                  }
                  setValue={(v) =>
                    form.setValue("postStratificationEnabled", v)
                  }
                  disabled={
                    !hasPostStratificationFeature ||
                    isClusterExperiment ||
                    (isBandit && experiment.status !== "draft")
                  }
                  disabledMessage={
                    isClusterExperiment
                      ? POST_STRATIFICATION_CLUSTER_MESSAGE
                      : undefined
                  }
                />
              ) : null}
            </Flex>
          </SetupFieldRow>
        )}
        {(form.watch("statsEngine") || scopedSettings.statsEngine.value) ===
          "frequentist" &&
          !isBandit &&
          !isHoldout && (
            <SetupFieldRow label="Corrections" content="text">
              <Flex direction="column" gap="2" align="start">
                <Checkbox
                  label={
                    <PremiumTooltip commercialFeature="sequential-testing">
                      Sequential testing
                    </PremiumTooltip>
                  }
                  weight="regular"
                  value={!!form.watch("sequentialTestingEnabled")}
                  setValue={(v) => form.setValue("sequentialTestingEnabled", v)}
                  disabled={!hasSequentialTestingFeature}
                />
                {form.watch("sequentialTestingEnabled") ? (
                  <Flex align="center" gap="3" pl="5">
                    <Text>Tuning parameter</Text>
                    <Box width="120px">
                      <Field
                        type="number"
                        containerClassName="mb-0"
                        min="0"
                        disabled={
                          !hasSequentialTestingFeature || hasFileConfig()
                        }
                        {...form.register("sequentialTestingTuningParameter", {
                          valueAsNumber: true,
                          validate: (v) => {
                            return !((v ?? 0) <= 0);
                          },
                        })}
                      />
                    </Box>
                  </Flex>
                ) : null}
              </Flex>
            </SetupFieldRow>
          )}

        <Separator size="4" my="4" />

        {editMetrics && (
          <>
            {isBandit && (
              <>
                <FormProvider {...form}>
                  <BanditDecisionMetricSettings
                    disableBanditConversionWindow={
                      disableBanditConversionWindow
                    }
                    setDisableBanditConversionWindow={
                      setDisableBanditConversionWindow
                    }
                    project={experiment.project}
                  />
                </FormProvider>
                {experiment.status !== "draft" && <Separator my="5" size="4" />}
              </>
            )}
            <IneligibleClusterMetricsCallouts
              ineligible={ineligibleClusterMetrics}
            />
            <ExperimentMetricsSelector
              asRows
              autoFocus={focus === "goalMetrics"}
              datasource={form.watch("datasource")}
              exposureQueryId={exposureQueryId}
              exposureQueryIdentifierType={exposureQueryIdentifierType}
              project={experiment.project}
              goalMetrics={form.watch("goalMetrics")}
              secondaryMetrics={form.watch("secondaryMetrics")}
              guardrailMetrics={form.watch("guardrailMetrics")}
              setGoalMetrics={
                !isBandit
                  ? (goalMetrics) => form.setValue("goalMetrics", goalMetrics)
                  : undefined
              }
              setSecondaryMetrics={(secondaryMetrics) =>
                form.setValue("secondaryMetrics", secondaryMetrics)
              }
              setGuardrailMetrics={
                !isHoldout
                  ? (guardrailMetrics) =>
                      form.setValue("guardrailMetrics", guardrailMetrics)
                  : undefined
              }
              forceSingleGoalMetric={isBandit}
              noQuantileGoalMetrics={isBandit}
              filterConversionWindowMetrics={isHoldout}
              goalDisabled={isBandit && experiment.status !== "draft"}
              experimentId={experiment.id}
              experimentType={experiment.type}
              isClusterExperiment={isClusterExperiment}
              clusterSubUnitIdentifier={clusterSubUnitIdentifier}
            />

            {!!datasource && !isBandit && !isHoldout && (
              <ActivationMetricRow
                datasource={form.watch("datasource")}
                exposureQueryId={exposureQueryId}
                exposureQueryIdentifierType={exposureQueryIdentifierType}
                project={experiment.project}
                value={form.watch("activationMetric")}
                onChange={(metric) => form.setValue("activationMetric", metric)}
                incrementalRefresh={isExperimentIncludedInIncrementalRefresh}
                isClusterExperiment={isClusterExperiment}
              />
            )}

            <CustomMetricSlicesSelector
              asRow
              goalMetrics={form.watch("goalMetrics")}
              secondaryMetrics={form.watch("secondaryMetrics")}
              guardrailMetrics={form.watch("guardrailMetrics")}
              customMetricSlices={form.watch("customMetricSlices") || []}
              setCustomMetricSlices={(slices) =>
                form.setValue("customMetricSlices", slices)
              }
            />

            {hasAdvancedSettings && (
              <Box>
                <Separator size="4" my="5" />
                <AdvancedSection open={advancedOpen} setOpen={setAdvancedOpen}>
                  {hasExposureSettings && (
                    <SettingsCard title="Exposures">
                      {showSegments && (
                        <SetupFieldRow
                          label="Segment"
                          tooltip="Only users in this segment will be included."
                        >
                          <SelectField
                            value={form.watch("segment")}
                            onChange={(value) =>
                              form.setValue("segment", value || "")
                            }
                            initialOption="None (all users)"
                            options={filteredSegments.map((s) => ({
                              label: s.name,
                              value: s.id,
                            }))}
                          />
                        </SetupFieldRow>
                      )}
                      {datasourceProperties?.queryLanguage === "sql" && (
                        <SetupFieldRow label="Custom SQL filter">
                          <Field
                            textarea
                            {...form.register("queryFilter")}
                            placeholder="e.g. user_id NOT IN ('123', '456')"
                            containerClassName="mb-0"
                          />
                          <QueryFilterHelp exposureQuery={exposureQuery} />
                        </SetupFieldRow>
                      )}
                    </SettingsCard>
                  )}
                  {hasMetricSettings && (
                    <SettingsCard title="Metrics">
                      {datasourceProperties?.separateExperimentResultQueries && (
                        <>
                          <ConversionWindowsRow
                            strict={form.watch("skipPartialData") === "strict"}
                            setStrict={(strict) =>
                              form.setValue(
                                "skipPartialData",
                                strict ? "strict" : "loose",
                              )
                            }
                            incrementalRefresh={
                              isExperimentIncludedInIncrementalRefresh
                            }
                          />
                          <SetupFieldRow
                            label="Metric windows"
                            tooltip="Apply custom metric window behavior in this experiment."
                          >
                            <MetricAnalysisWindowSelector
                              bare
                              attributionModel={
                                form.watch("attributionModel") ||
                                orgSettings.attributionModel ||
                                "firstExposure"
                              }
                              lookbackOverride={form.watch("lookbackOverride")}
                              onAttributionModelChange={(v) =>
                                form.setValue("attributionModel", v)
                              }
                              onLookbackOverrideChange={(v) =>
                                form.setValue("lookbackOverride", v)
                              }
                              phaseEndDate={
                                experiment.status === "stopped" && phaseObj
                                  ? getValidDate(phaseObj.dateEnded ?? "")
                                  : new Date()
                              }
                              disabled={
                                isExperimentIncludedInIncrementalRefresh
                              }
                            />
                          </SetupFieldRow>
                        </>
                      )}
                      {hasMetrics && (
                        <SetupFieldRow
                          label="Metric overrides"
                          tooltip="Override metric behaviors within this experiment."
                          stacked
                        >
                          <MetricsOverridesSelector
                            experiment={experiment}
                            // The source being edited here, not the stored one.
                            datasource={form.watch("datasource")}
                            statsEngine={
                              form.watch("statsEngine") ||
                              scopedSettings.statsEngine.value
                            }
                            form={
                              form as unknown as UseFormReturn<EditMetricsFormInterface>
                            }
                            disabled={
                              !hasOverrideMetricsFeature ||
                              isExperimentIncludedInIncrementalRefresh
                            }
                          />
                          {!hasOverrideMetricsFeature && (
                            <UpgradeMessage
                              showUpgradeModal={() => setUpgradeModal(true)}
                              commercialFeature="override-metrics"
                              upgradeMessage="override metrics"
                            />
                          )}
                        </SetupFieldRow>
                      )}
                    </SettingsCard>
                  )}
                  {hasEligiblePrecomputedSqlDimensions && (
                    <SettingsCard title="Dimensions">
                      <SetupFieldRow
                        label="Pre-computed SQL Dimensions"
                        tooltip={`Computed on every update, so their breakdowns are ready without a refresh. Up to ${MAX_PRECOMPUTED_UNIT_DIMENSIONS}.`}
                        content="text"
                      >
                        <PrecomputedSqlDimensionsField
                          override={
                            !!form.watch("overridePrecomputedUnitDimensions")
                          }
                          dimensionIds={selectedPrecomputedUnitDimensionIds}
                          options={precomputedUnitDimensionOptions}
                          datasourceDimensions={
                            datasourcePrecomputedSqlDimensions
                          }
                          orgPrecomputeOff={
                            !precomputedDimensionsEnabled(orgSettings)
                          }
                          onChange={(changes) => {
                            if (
                              changes.overridePrecomputedUnitDimensions !==
                              undefined
                            ) {
                              form.setValue(
                                "overridePrecomputedUnitDimensions",
                                changes.overridePrecomputedUnitDimensions,
                              );
                            }
                            if (changes.precomputedUnitDimensionIds) {
                              form.setValue(
                                "precomputedUnitDimensionIds",
                                changes.precomputedUnitDimensionIds,
                              );
                            }
                          }}
                        />
                      </SetupFieldRow>
                    </SettingsCard>
                  )}
                </AdvancedSection>
              </Box>
            )}
          </>
        )}
      </Box>
    </ModalStandard>
  );
};

export default AnalysisForm;

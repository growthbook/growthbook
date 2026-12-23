import { HoldoutInterfaceStringDates } from "shared/validators";
import { ExperimentSnapshotReportInterface } from "shared/types/report";
import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import {
  getExposureQueryIdentifierTypes,
  resolveAnalysisIdentifierType,
} from "shared/util";
import React, { RefObject, useCallback, useMemo, useState } from "react";
import {
  getClusterSubUnit,
  getPhaseWeightsByVariation,
} from "shared/experiments";
import { useForm } from "react-hook-form";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { date, getValidDate } from "shared/dates";
import { DifferenceType } from "shared/types/stats";
import {
  DEFAULT_LOOKBACK_OVERRIDE_VALUE_UNIT,
  DEFAULT_SEQUENTIAL_TESTING_TUNING_PARAMETER,
  DEFAULT_STATS_ENGINE,
} from "shared/constants";
import { Box, Flex, Separator } from "@radix-ui/themes";
import Button from "@/ui/Button";
import Text from "@/ui/Text";
import DatePicker from "@/components/DatePicker";
import useApi from "@/hooks/useApi";
import Field from "@/components/Forms/Field";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/Tabs";
import DimensionChooser from "@/components/Dimensions/DimensionChooser";
import SelectField from "@/components/Forms/SelectField";
import Checkbox from "@/ui/Checkbox";
import MetricSelector from "@/components/Experiment/MetricSelector";
import { MetricsSelectorTooltip } from "@/components/Experiment/MetricsSelector";
import ExperimentMetricsSelector from "@/components/Experiment/ExperimentMetricsSelector";
import CustomMetricSlicesSelector from "@/components/Experiment/CustomMetricSlicesSelector";
import AssignmentQueryFields, {
  ClusterExperimentFields,
  useAssignmentQuerySelection,
} from "@/components/Experiment/AssignmentQueryFields";
import { useDefinitions } from "@/services/DefinitionsContext";
import { getIneligibleClusterMetrics } from "@/services/experiments";
import {
  getIneligibleGroupsMessage,
  IneligibleClusterMetricsCallouts,
} from "@/components/Experiment/AnalysisForm";
import MetricAnalysisWindowSelector from "@/components/Experiment/MetricAnalysisWindowSelector";
import MetricsOverridesSelector from "@/components/Experiment/MetricsOverridesSelector";
import StatsEngineSelect from "@/components/Settings/forms/StatsEngineSelect";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import { GBCuped, GBSequential } from "@/components/Icons";
import { hasFileConfig } from "@/services/env";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useUser } from "@/services/UserContext";
import FeatureVariationsInput from "@/components/Features/FeatureVariationsInput";
import { useAuth } from "@/services/auth";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import { useIncrementer } from "@/hooks/useIncrementer";
import UpgradeMessage from "@/components/Marketing/UpgradeMessage";
import UpgradeModal from "@/components/Settings/UpgradeModal";

type TabOptions = "overview" | "metrics" | "analysis" | "variations";
const NO_METRICS: string[] = [];
export default function ConfigureReport({
  report,
  snapshot,
  mutate,
  close,
  canEdit,
  runQueriesButtonRef,
}: {
  report: ExperimentSnapshotReportInterface;
  snapshot?: ExperimentSnapshotInterface;
  mutate: () => Promise<unknown> | unknown;
  close: () => void;
  canEdit?: boolean;
  runQueriesButtonRef?: RefObject<HTMLButtonElement>;
}) {
  const {
    getDatasourceById,
    segments,
    getFactTableById,
    metricGroups,
    getExperimentMetricById,
  } = useDefinitions();
  const orgSettings = useOrgSettings();
  const { hasCommercialFeature } = useUser();
  const { apiCall } = useAuth();
  const [datePickerKey, incrementDatePickerKey] = useIncrementer();

  const form = useForm<Partial<ExperimentSnapshotReportInterface>>({
    defaultValues: {
      ...report,
      experimentAnalysisSettings: {
        ...report.experimentAnalysisSettings,
        dateStarted: getValidDate(
          report.experimentAnalysisSettings?.dateStarted ?? "",
        ),
        dateEnded: report.experimentAnalysisSettings?.dateEnded
          ? getValidDate(report.experimentAnalysisSettings.dateEnded)
          : null,
        lookbackOverride: report.experimentAnalysisSettings?.lookbackOverride
          ? report.experimentAnalysisSettings.lookbackOverride.type === "date"
            ? {
                type: "date" as const,
                value: getValidDate(
                  report.experimentAnalysisSettings.lookbackOverride.value,
                ),
              }
            : {
                ...report.experimentAnalysisSettings.lookbackOverride,
                valueUnit:
                  report.experimentAnalysisSettings.lookbackOverride
                    .valueUnit ?? DEFAULT_LOOKBACK_OVERRIDE_VALUE_UNIT,
              }
          : undefined,
      },
    },
  });
  const submit = validatedSubmit(form, async (value) => {
    if (!canEdit) return;

    if (useToday && value.experimentAnalysisSettings) {
      value.experimentAnalysisSettings.dateEnded = null;
    }
    const settings = value.experimentAnalysisSettings;
    if (isClusterExperiment && settings) {
      if (!settings.clusterSubUnitIdentifier) {
        throw new Error("Choose a subunit identifier type.");
      }
      settings.activationMetric = "";
      const { droppedIds, groupNames } = ineligibleClusterMetrics;
      if (groupNames.length) {
        throw new Error(getIneligibleGroupsMessage(groupNames));
      }
      if (droppedIds.size) {
        const keep = (ids: string[] = []) =>
          ids.filter((id) => !droppedIds.has(id));
        settings.goalMetrics = keep(settings.goalMetrics);
        settings.secondaryMetrics = keep(settings.secondaryMetrics);
        settings.guardrailMetrics = keep(settings.guardrailMetrics);
      }
    }
    await apiCall<{
      updatedReport: ExperimentSnapshotReportInterface;
    }>(`/report/${report.id}`, {
      method: "PUT",
      body: JSON.stringify(value),
    });
    await mutate();
    setTimeout(() => {
      runQueriesButtonRef?.current?.click();
    }, 150);
  });

  const [tab, setTab] = useState<TabOptions>("overview");
  const [useToday, setUseToday] = useState(
    !form.watch("experimentAnalysisSettings.dateEnded"),
  );
  const [upgradeModal, setUpgradeModal] = useState(false);

  const { data: experimentData } = useApi<{
    experiment: ExperimentInterfaceStringDates;
  }>(`/experiment/${report.experimentId}`);
  const experiment = experimentData?.experiment;
  const isHoldout = experiment?.type === "holdout";
  const { data: holdoutData } = useApi<{
    holdout: HoldoutInterfaceStringDates;
  }>(`/holdout/${experiment?.holdoutId}`, {
    shouldRun: () => isHoldout && !!experiment?.holdoutId,
  });

  const latestPhaseIndex = (experiment?.phases?.length ?? 1) - 1;
  // Must match how putReport resolves the phase, or the save targets a
  // different row than the form edited.
  const reportPhaseIndex =
    report.experimentMetadata.phaseIndex ?? snapshot?.phase ?? latestPhaseIndex;

  const editorVariations = form.watch("experimentMetadata.variations") ?? [];
  const editorPhase = form.watch(
    `experimentMetadata.phases.${reportPhaseIndex}`,
  );
  const editorWeights = getPhaseWeightsByVariation(
    editorPhase,
    editorVariations,
  );
  // A weight's slot follows the phase's own variation order, which drifts from
  // the displayed list once the experiment reorders its variations.
  const phaseWeightSlot = (displayIndex: number) => {
    const id = editorVariations[displayIndex]?.id;
    const slots = editorPhase?.variations?.length
      ? editorPhase.variations
      : editorVariations;
    return slots.findIndex((v) => v.id === id);
  };

  const datasource = experiment?.datasource
    ? getDatasourceById(experiment.datasource)
    : null;
  const filteredSegments = segments.filter(
    (s) => s.datasource === experiment?.datasource,
  );
  const datasourceProperties = datasource?.properties;
  const exposureQueries = datasource?.settings?.queries?.exposure;
  const exposureQueryId = form.watch(
    "experimentAnalysisSettings.exposureQueryId",
  );
  const exposureQuery = exposureQueries?.find((e) => e.id === exposureQueryId);
  const storedIdentifierType = form.watch(
    "experimentAnalysisSettings.exposureQueryIdentifierType",
  );
  const setExposureQueryId = useCallback(
    (value: string) =>
      form.setValue("experimentAnalysisSettings.exposureQueryId", value),
    [form],
  );
  const setExposureQueryIdentifierType = useCallback(
    (value: string | undefined) =>
      form.setValue(
        "experimentAnalysisSettings.exposureQueryIdentifierType",
        value,
      ),
    [form],
  );
  const assignmentQuerySelection = useAssignmentQuerySelection({
    datasource,
    project: experiment?.project,
    holdoutProjects: isHoldout ? holdoutData?.holdout.projects : undefined,
    hashAttribute: experiment?.hashAttribute,
    exposureQueryId,
    identifierType: resolveAnalysisIdentifierType(
      exposureQuery,
      storedIdentifierType,
    ),
    setExposureQueryId,
    setIdentifierType: setExposureQueryIdentifierType,
    autoRepair: false,
    keepCurrentSelection: true,
  });

  const hasRegressionAdjustmentFeature = hasCommercialFeature(
    "regression-adjustment",
  );
  const hasSequentialTestingFeature =
    hasCommercialFeature("sequential-testing");
  const hasOverrideMetricsFeature = hasCommercialFeature("override-metrics");

  const isBandit = experiment?.type === "multi-armed-bandit";
  const supportsClusterExperiments =
    !!datasourceProperties?.exposureQueries && !isBandit && !isHoldout;
  const isClusterExperiment =
    supportsClusterExperiments &&
    !!form.watch("experimentAnalysisSettings.isClusterExperiment");
  const clusterSubUnitIdentifier =
    form.watch("experimentAnalysisSettings.clusterSubUnitIdentifier") ?? "";
  const setClusterSubUnitIdentifier = useCallback(
    (value: string) =>
      form.setValue(
        "experimentAnalysisSettings.clusterSubUnitIdentifier",
        value,
      ),
    [form],
  );
  const goalMetrics =
    form.watch("experimentAnalysisSettings.goalMetrics") ?? NO_METRICS;
  const secondaryMetrics =
    form.watch("experimentAnalysisSettings.secondaryMetrics") ?? NO_METRICS;
  const guardrailMetrics =
    form.watch("experimentAnalysisSettings.guardrailMetrics") ?? NO_METRICS;
  const clusterIdentifier = assignmentQuerySelection.identifierType;
  // Same check as the experiment editor, so both agree on what's eligible.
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
        clusterIdentifier,
        clusterSubUnitIdentifier: clusterSubUnit,
        getFactTable: getFactTableById,
        datasourceSettings: datasource?.settings,
        metricGroups,
        getExperimentMetricById,
      },
    );
  }, [
    isClusterExperiment,
    clusterSubUnitIdentifier,
    exposureQuery,
    goalMetrics,
    secondaryMetrics,
    guardrailMetrics,
    clusterIdentifier,
    getFactTableById,
    datasource?.settings,
    metricGroups,
    getExperimentMetricById,
  ]);

  const hasMetrics =
    goalMetrics.length > 0 ||
    guardrailMetrics.length > 0 ||
    secondaryMetrics.length > 0;

  if (upgradeModal) {
    return (
      <UpgradeModal
        close={() => setUpgradeModal(false)}
        source="override-metrics"
        commercialFeature="override-metrics"
      />
    );
  }
  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as TabOptions)}>
      <ModalStandard
        open={true}
        header="Edit Analysis"
        close={close}
        size="lg"
        trackingEventModalType="configure-report"
        cta="Save and refresh"
        submit={submit}
        aboveBody={
          <TabsList>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="metrics">Metrics</TabsTrigger>
            <TabsTrigger value="analysis">Analysis</TabsTrigger>
            <TabsTrigger value="variations">Variations & Traffic</TabsTrigger>
          </TabsList>
        }
      >
        <TabsContent value="overview">
          <DimensionChooser
            value={form.watch("experimentAnalysisSettings.dimension") || ""}
            setValue={(v: string) =>
              form.setValue("experimentAnalysisSettings.dimension", v)
            }
            setSnapshotDimension={(v: string) =>
              form.setValue("experimentAnalysisSettings.dimension", v)
            }
            datasourceId={experiment?.datasource}
            exposureQueryId={form.watch(
              "experimentAnalysisSettings.exposureQueryId",
            )}
            userIdType={form.watch("experimentAnalysisSettings.userIdType")}
            newUi={false}
            cutoffBounds={{
              min: getValidDate(
                form.watch("experimentAnalysisSettings.dateStarted"),
              ),
              max: form.watch("experimentAnalysisSettings.dateEnded")
                ? getValidDate(
                    form.watch("experimentAnalysisSettings.dateEnded") ?? "",
                  )
                : new Date(),
            }}
          />
          <SelectField
            label="Difference Type"
            value={
              form.watch("experimentAnalysisSettings.differenceType") ||
              "relative"
            }
            onChange={(v) =>
              form.setValue(
                "experimentAnalysisSettings.differenceType",
                v as DifferenceType,
              )
            }
            sort={false}
            options={[
              {
                label: "Relative",
                value: "relative",
              },
              {
                label: "Absolute",
                value: "absolute",
              },
              {
                label: "Scaled Impact",
                value: "scaled",
              },
            ]}
            helpText="Choose the units to display lifts in"
          />
          <Flex gap="4" wrap="wrap">
            <Box flexGrow="1" flexBasis="200px">
              <DatePicker
                key={`${datePickerKey}_date1`}
                label="Analysis start"
                timeZone="utc"
                containerClassName="mb-2"
                date={form.watch("experimentAnalysisSettings.dateStarted")}
                setDate={(d) =>
                  form.setValue("experimentAnalysisSettings.dateStarted", d)
                }
                disableAfter={
                  form.watch("experimentAnalysisSettings.dateEnded") ??
                  undefined
                }
              />
              <Button
                variant="ghost"
                size="md"
                style={{ height: 45, textAlign: "left" }}
                onClick={() => {
                  form.setValue(
                    "experimentAnalysisSettings.dateStarted",
                    getValidDate(experiment?.phases?.[0]?.dateStarted),
                  );
                  incrementDatePickerKey();
                }}
              >
                <div style={{ lineHeight: 1.25 }}>
                  Use {isBandit ? "Bandit" : "Experiment"} start date
                  <br />
                  <small>
                    {date(experiment?.phases?.[0]?.dateStarted ?? "", "UTC")}{" "}
                    UTC
                  </small>
                </div>
              </Button>
              {(experiment?.phases?.length ?? 1) > 1 ? (
                <Box mt="1">
                  <Button
                    variant="ghost"
                    size="md"
                    mt="2"
                    style={{ height: 45, textAlign: "left" }}
                    onClick={() => {
                      form.setValue(
                        "experimentAnalysisSettings.dateStarted",
                        getValidDate(
                          experiment?.phases?.[latestPhaseIndex]?.dateStarted ??
                            "",
                        ),
                      );
                      incrementDatePickerKey();
                    }}
                  >
                    <div style={{ lineHeight: 1.25, padding: "3px 0" }}>
                      Use latest phase ({latestPhaseIndex + 1}) start date
                      <br />
                      <small>
                        {date(
                          experiment?.phases?.[latestPhaseIndex]?.dateStarted ??
                            "",
                          "UTC",
                        )}{" "}
                        UTC
                      </small>
                    </div>
                  </Button>
                </Box>
              ) : null}
            </Box>
            <Box flexGrow="1" flexBasis="200px">
              {useToday ? (
                <Field
                  label="End (UTC)"
                  containerClassName="mb-2"
                  readOnly
                  value="today"
                  style={{ height: 38 }}
                />
              ) : (
                <DatePicker
                  key={`${datePickerKey}_date2`}
                  label="End"
                  timeZone="utc"
                  containerClassName="mb-2"
                  date={
                    form.watch("experimentAnalysisSettings.dateEnded") ??
                    undefined
                  }
                  setDate={(d) =>
                    form.setValue("experimentAnalysisSettings.dateEnded", d)
                  }
                  disableBefore={form.watch(
                    "experimentAnalysisSettings.dateStarted",
                  )}
                />
              )}
              <Flex align="center">
                {experiment?.status === "stopped" &&
                experiment?.phases?.[latestPhaseIndex]?.dateEnded ? (
                  <Box flexGrow="1">
                    <Button
                      variant="ghost"
                      size="md"
                      mt="2"
                      style={{ height: 45, textAlign: "left" }}
                      onClick={() => {
                        form.setValue(
                          "experimentAnalysisSettings.dateEnded",
                          getValidDate(
                            experiment?.phases?.[latestPhaseIndex]?.dateEnded,
                          ),
                        );
                        incrementDatePickerKey();
                        setUseToday(false);
                      }}
                    >
                      <div style={{ lineHeight: 1.25, padding: "3px 0" }}>
                        Use {isBandit ? "Bandit" : "Experiment"} end date
                        <br />
                        <small>
                          {date(
                            experiment?.phases?.[latestPhaseIndex]?.dateEnded ??
                              "",
                            "UTC",
                          )}{" "}
                          UTC
                        </small>
                      </div>
                    </Button>
                  </Box>
                ) : null}
                <Checkbox
                  label="Today"
                  mb="0"
                  mr="2"
                  value={useToday}
                  setValue={(v) => setUseToday(v as boolean)}
                />
              </Flex>
            </Box>
          </Flex>
        </TabsContent>

        <TabsContent value="metrics">
          <IneligibleClusterMetricsCallouts
            ineligible={ineligibleClusterMetrics}
          />
          <ExperimentMetricsSelector
            datasource={form.watch("experimentAnalysisSettings.datasource")}
            exposureQueryId={form.watch(
              "experimentAnalysisSettings.exposureQueryId",
            )}
            exposureQueryIdentifierType={
              assignmentQuerySelection.identifierType
            }
            isClusterExperiment={form.watch(
              "experimentAnalysisSettings.isClusterExperiment",
            )}
            clusterSubUnitIdentifier={form.watch(
              "experimentAnalysisSettings.clusterSubUnitIdentifier",
            )}
            project={experiment?.project}
            forceSingleGoalMetric={experiment?.type === "multi-armed-bandit"}
            noQuantileGoalMetrics={experiment?.type === "multi-armed-bandit"}
            goalMetrics={
              form.watch("experimentAnalysisSettings.goalMetrics") ?? []
            }
            secondaryMetrics={
              form.watch("experimentAnalysisSettings.secondaryMetrics") ?? []
            }
            guardrailMetrics={
              form.watch("experimentAnalysisSettings.guardrailMetrics") ?? []
            }
            setGoalMetrics={(goalMetrics) =>
              form.setValue(
                "experimentAnalysisSettings.goalMetrics",
                goalMetrics,
              )
            }
            setSecondaryMetrics={(secondaryMetrics) =>
              form.setValue(
                "experimentAnalysisSettings.secondaryMetrics",
                secondaryMetrics,
              )
            }
            setGuardrailMetrics={(guardrailMetrics) =>
              form.setValue(
                "experimentAnalysisSettings.guardrailMetrics",
                guardrailMetrics,
              )
            }
            experimentType={experiment?.type}
          />

          <Box mt="4">
            <CustomMetricSlicesSelector
              goalMetrics={
                form.watch("experimentAnalysisSettings.goalMetrics") ?? []
              }
              secondaryMetrics={
                form.watch("experimentAnalysisSettings.secondaryMetrics") ?? []
              }
              guardrailMetrics={
                form.watch("experimentAnalysisSettings.guardrailMetrics") ?? []
              }
              customMetricSlices={
                form.watch("experimentAnalysisSettings.customMetricSlices") ??
                []
              }
              setCustomMetricSlices={(slices) =>
                form.setValue(
                  "experimentAnalysisSettings.customMetricSlices",
                  slices,
                )
              }
            />
          </Box>

          <Separator size="4" my="5" />
          {datasourceProperties?.separateExperimentResultQueries &&
            experiment && (
              <MetricAnalysisWindowSelector
                attributionModel={
                  form.watch("experimentAnalysisSettings.attributionModel") ||
                  "firstExposure"
                }
                lookbackOverride={
                  form.watch("experimentAnalysisSettings.lookbackOverride") ??
                  undefined
                }
                onAttributionModelChange={(v) =>
                  form.setValue(
                    "experimentAnalysisSettings.attributionModel",
                    v,
                  )
                }
                onLookbackOverrideChange={(v) =>
                  form.setValue(
                    "experimentAnalysisSettings.lookbackOverride",
                    v,
                  )
                }
                analysisEndDate={
                  form.watch("experimentAnalysisSettings.dateEnded") ??
                  new Date()
                }
                disabled={false}
              />
            )}
          {hasMetrics && experiment && (
            <>
              <Box mt="4">
                <PremiumTooltip commercialFeature="override-metrics">
                  <label>Metric Overrides</label>
                </PremiumTooltip>
                <Text as="p" size="sm" color="text-mid" mb="2">
                  Override metric behaviors within this experiment. Anything you
                  don&apos;t override follows the metric&apos;s own settings.
                </Text>
                <MetricsOverridesSelector
                  experiment={experiment}
                  form={form}
                  statsEngine={
                    form.watch("experimentAnalysisSettings.statsEngine") ||
                    DEFAULT_STATS_ENGINE
                  }
                  fieldMap={{
                    goalMetrics: "experimentAnalysisSettings.goalMetrics",
                    guardrailMetrics:
                      "experimentAnalysisSettings.guardrailMetrics",
                    secondaryMetrics:
                      "experimentAnalysisSettings.secondaryMetrics",
                    activationMetric:
                      "experimentAnalysisSettings.activationMetric",
                    metricOverrides:
                      "experimentAnalysisSettings.metricOverrides",
                  }}
                  disabled={!hasOverrideMetricsFeature}
                />
                {!hasOverrideMetricsFeature && (
                  <UpgradeMessage
                    showUpgradeModal={() => setUpgradeModal(true)}
                    commercialFeature="override-metrics"
                    upgradeMessage="override metrics"
                  />
                )}
              </Box>
            </>
          )}
        </TabsContent>

        <TabsContent value="analysis">
          {exposureQueries ? (
            <AssignmentQueryFields selection={assignmentQuerySelection} />
          ) : null}
          {supportsClusterExperiments && (
            <ClusterExperimentFields
              datasource={datasource}
              exposureQuery={exposureQuery}
              identifierType={
                exposureQuery
                  ? assignmentQuerySelection.identifierType
                  : undefined
              }
              isClusterExperiment={isClusterExperiment}
              subUnitIdentifier={clusterSubUnitIdentifier}
              setIsClusterExperiment={(value) =>
                form.setValue(
                  "experimentAnalysisSettings.isClusterExperiment",
                  value,
                )
              }
              setSubUnitIdentifier={setClusterSubUnitIdentifier}
            />
          )}
          <IneligibleClusterMetricsCallouts
            ineligible={ineligibleClusterMetrics}
          />
          <Field
            label="Tracking Key"
            {...form.register(`experimentAnalysisSettings.trackingKey`)}
            helpText="Unique identifier for this Experiment, used to track impressions and analyze results"
          />
          <MetricSelector
            datasource={form.watch("experimentAnalysisSettings.datasource")}
            exposureQueryId={form.watch(
              "experimentAnalysisSettings.exposureQueryId",
            )}
            exposureQueryIdentifierType={
              assignmentQuerySelection.identifierType
            }
            project={experiment?.project}
            includeFacts={true}
            label={
              <>
                Activation Metric{" "}
                <MetricsSelectorTooltip
                  onlyBinomial={true}
                  noFactFunnelMetrics={true}
                  isSingular={true}
                />
              </>
            }
            initialOption="None"
            onlyBinomial
            filterFactFunnelMetrics
            value={
              isClusterExperiment
                ? ""
                : form.watch("experimentAnalysisSettings.activationMetric") ||
                  ""
            }
            onChange={(value) =>
              form.setValue(
                "experimentAnalysisSettings.activationMetric",
                value || "",
              )
            }
            disabled={isClusterExperiment}
            helpText={
              isClusterExperiment
                ? "Activation metrics aren't supported for cluster experiments."
                : "Users must convert on this metric before being included"
            }
          />
          {datasourceProperties?.experimentSegments && (
            <SelectField
              label="Segment"
              value={form.watch("experimentAnalysisSettings.segment") || ""}
              onChange={(value) =>
                form.setValue("experimentAnalysisSettings.segment", value || "")
              }
              initialOption="None (All Users)"
              options={filteredSegments.map((s) => {
                return {
                  label: s.name,
                  value: s.id,
                };
              })}
              helpText="Only users in this segment will be included"
            />
          )}
          {datasourceProperties?.separateExperimentResultQueries && (
            <SelectField
              label="Metric Conversion Windows"
              value={
                form.watch("experimentAnalysisSettings.skipPartialData")
                  ? "strict"
                  : "loose"
              }
              onChange={(v) => {
                form.setValue(
                  "experimentAnalysisSettings.skipPartialData",
                  v === "strict",
                );
              }}
              options={[
                {
                  label: "Include In-Progress Conversions",
                  value: "loose",
                },
                {
                  label: "Exclude In-Progress Conversions",
                  value: "strict",
                },
              ]}
              helpText="How to treat users not enrolled in the experiment long enough to complete conversion window."
            />
          )}

          <Separator size="4" my="5" />

          <StatsEngineSelect
            value={form.watch("experimentAnalysisSettings.statsEngine")}
            onChange={(v) => {
              form.setValue("experimentAnalysisSettings.statsEngine", v);
            }}
            allowUndefined={false}
            className=""
          />
          <SelectField
            label={
              <PremiumTooltip commercialFeature="regression-adjustment">
                <GBCuped className="mr-1" />
                Use Regression Adjustment (CUPED)
              </PremiumTooltip>
            }
            value={
              form.watch(
                "experimentAnalysisSettings.regressionAdjustmentEnabled",
              )
                ? "on"
                : "off"
            }
            onChange={(v) => {
              form.setValue(
                "experimentAnalysisSettings.regressionAdjustmentEnabled",
                v === "on",
              );
            }}
            options={[
              {
                label: "On",
                value: "on",
              },
              {
                label: "Off",
                value: "off",
              },
            ]}
            disabled={!hasRegressionAdjustmentFeature}
          />
          {form.watch("experimentAnalysisSettings.statsEngine") ===
            "frequentist" && (
            <Flex gap="4" wrap="wrap">
              <Box flexGrow="1" flexBasis="200px">
                <SelectField
                  label={
                    <PremiumTooltip commercialFeature="sequential-testing">
                      <GBSequential className="mr-1" />
                      Use Sequential Testing
                    </PremiumTooltip>
                  }
                  value={
                    form.watch(
                      "experimentAnalysisSettings.sequentialTestingEnabled",
                    )
                      ? "on"
                      : "off"
                  }
                  onChange={(v) => {
                    form.setValue(
                      "experimentAnalysisSettings.sequentialTestingEnabled",
                      v === "on",
                    );
                  }}
                  options={[
                    {
                      label: "On",
                      value: "on",
                    },
                    {
                      label: "Off",
                      value: "off",
                    },
                  ]}
                  helpText="Only applicable to Frequentist analyses"
                  disabled={!hasSequentialTestingFeature}
                />
              </Box>
              {form.watch(
                "experimentAnalysisSettings.sequentialTestingEnabled",
              ) ? (
                <Box width="250px">
                  <Field
                    label="Tuning parameter"
                    type="number"
                    min="0"
                    disabled={!hasSequentialTestingFeature || hasFileConfig()}
                    helpText={
                      <>
                        (
                        {orgSettings.sequentialTestingTuningParameter ??
                          DEFAULT_SEQUENTIAL_TESTING_TUNING_PARAMETER}{" "}
                        is organization default)
                      </>
                    }
                    {...form.register(
                      "experimentAnalysisSettings.sequentialTestingTuningParameter",
                      {
                        valueAsNumber: true,
                        validate: (v) => {
                          // @ts-expect-error TS(2532) If you come across this, please fix it!: Object is possibly 'undefined'.
                          return !(v <= 0);
                        },
                      },
                    )}
                  />
                </Box>
              ) : null}
            </Flex>
          )}

          <Separator size="4" mt="2" mb="5" />

          {datasourceProperties?.queryLanguage === "sql" && (
            <Flex gap="4" wrap="wrap">
              <Box flexGrow="1" flexBasis="300px">
                <Field
                  label="Custom SQL Filter"
                  labelClassName="font-weight-bold"
                  {...form.register("experimentAnalysisSettings.queryFilter")}
                  textarea
                  placeholder="e.g. user_id NOT IN ('123', '456')"
                  helpText="WHERE clause to add to the default experiment query"
                />
              </Box>
              <Box
                flexGrow="1"
                flexBasis="240px"
                pt="2"
                pl="3"
                style={{ borderLeft: "1px solid var(--gray-a5)" }}
              >
                Available columns:
                <Flex wrap="wrap" gap="2" mt="1" mb="2">
                  {["timestamp", "variation_id"]
                    .concat(
                      exposureQuery
                        ? getExposureQueryIdentifierTypes(exposureQuery)
                        : [],
                    )
                    .concat(exposureQuery?.dimensions || [])
                    .map((d) => {
                      return (
                        <Box
                          key={d}
                          px="1"
                          style={{ border: "1px solid var(--gray-a5)" }}
                        >
                          <code>{d}</code>
                        </Box>
                      );
                    })}
                </Flex>
                <Box>
                  <strong>Tip:</strong> Use a subquery inside an <code>IN</code>{" "}
                  or <code>NOT IN</code> clause for more advanced filtering.
                </Box>
              </Box>
            </Flex>
          )}
        </TabsContent>

        <TabsContent value="variations">
          <FeatureVariationsInput
            label={null}
            coverageTooltip="Used to compute scaled impact (Difference type: scaled)"
            setWeight={(i, weight) => {
              const slot = phaseWeightSlot(i);
              if (slot === -1) return;
              form.setValue(
                `experimentMetadata.phases.${reportPhaseIndex}.variationWeights.${slot}`,
                weight,
              );
            }}
            variations={editorVariations.map((v, i) => ({
              value: v.key || "",
              name: v.name,
              weight: editorWeights[i] ?? 0,
              id: v.id,
            }))}
            setVariations={(v) => {
              form.setValue(
                "experimentMetadata.variations",
                v.map((data) => {
                  const { value, ...newData } = data;
                  return {
                    // default values
                    name: "",
                    description: "",
                    screenshots: [],
                    ...newData,
                    key: value,
                  };
                }),
              );
              form.setValue(
                `experimentMetadata.phases.${reportPhaseIndex}.variationWeights`,
                v.map((v) => v.weight),
              );
              form.setValue(
                `experimentMetadata.phases.${reportPhaseIndex}.variations`,
                v.map((data) => ({
                  id: data.id,
                  status: "active" as const,
                })),
              );
            }}
            coverage={form.watch(
              `experimentMetadata.phases.${reportPhaseIndex}.coverage`,
            )}
            setCoverage={(c) =>
              form.setValue(
                `experimentMetadata.phases.${reportPhaseIndex}.coverage`,
                c,
              )
            }
            showPreview={false}
            showDescriptions={false}
          />
        </TabsContent>
      </ModalStandard>
    </Tabs>
  );
}

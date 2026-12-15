import React, { FC, useCallback, useState } from "react";
import { MAX_DESCRIPTION_LENGTH } from "shared/constants";
import { FormProvider, useForm } from "react-hook-form";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { useRouter } from "next/router";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import { OrganizationSettings } from "shared/types/organization";
import {
  coverageToHoldoutSize,
  resolveAnalysisIdentifierType,
  holdoutSizeToCoverage,
  isProjectListValidForProject,
  MAX_HOLDOUT_SIZE,
  validateAndFixCondition,
} from "shared/util";
import { kebabCase } from "lodash";
import { Tooltip, Separator } from "@radix-ui/themes";
import Collapsible from "react-collapsible";
import { PiCaretRightFill } from "react-icons/pi";
import { FeatureEnvironment } from "shared/types/feature";
import {
  CreateHoldoutInput,
  HoldoutInterfaceStringDates,
} from "shared/validators";
import { getConnectionsSDKCapabilities } from "shared/sdk-versioning";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import { useAuth } from "@/services/auth";
import track from "@/services/track";
import { useDefinitions } from "@/services/DefinitionsContext";
import {
  AssignmentQueryCopySource,
  getCopiedAssignmentQueryNotice,
  getCopySourceIdentifierType,
  getExposureQuery,
} from "@/services/datasources";
import { useAttributeSchema, useEnvironments } from "@/services/features";
import useOrgSettings from "@/hooks/useOrgSettings";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useDemoDataSourceProject } from "@/hooks/useDemoDataSourceProject";
import { useIncrementer } from "@/hooks/useIncrementer";
import TagsInput from "@/components/Tags/TagsInput";
import ModalPaged from "@/ui/Modal/Patterns/ModalPaged";
import { DocHeaderIcon } from "@/components/DocLink";
import Field from "@/components/Forms/Field";
import SelectField, {
  GroupedValue,
  SingleValue,
} from "@/components/Forms/SelectField";
import ConditionInput from "@/components/Features/ConditionInput";
import { formatAttributeOptionLabel } from "@/components/Features/AttributeOptionTooltip";
import useHashAttributeOptions from "@/components/Experiment/useHashAttributeOptions";
import SavedGroupTargetingField, {
  validateSavedGroupTargeting,
} from "@/components/Features/SavedGroupTargetingField";
import {
  coverageToPercent,
  decimalToPercent,
  typedPercentToCoverage,
} from "@/services/utils";
import variationInputStyles from "@/components/Features/VariationsInput.module.scss";
import useSDKConnections from "@/hooks/useSDKConnections";
import SDKCapabilityWarning from "@/components/Features/SDKCapabilityWarning";
import ExperimentMetricsSelector from "@/components/Experiment/ExperimentMetricsSelector";
import StatsEngineSelect from "@/components/Settings/forms/StatsEngineSelect";
import EnvironmentSelect from "@/components/Features/FeatureModal/EnvironmentSelect";
import MultiSelectField from "@/ui/MultiSelectField";
import AssignmentQueryFields, {
  useAssignmentQuerySelection,
} from "@/components/Experiment/AssignmentQueryFields";

const weekAgo = new Date();
weekAgo.setDate(weekAgo.getDate() - 7);

export type NewHoldoutFormProps = {
  initialHoldout?: Partial<HoldoutInterfaceStringDates>;
  initialExperiment?: Partial<ExperimentInterfaceStringDates>;
  includeDescription?: boolean;
  duplicate?: boolean;
  source: string;
  msg?: string;
  onClose?: () => void;
  onCreate?: (id: string) => void;
  mutate?: () => void;
};

export function getNewExperimentDatasourceDefaults(
  datasources: DataSourceInterfaceWithParams[],
  settings: OrganizationSettings,
  project?: string,
  initialValue?: Partial<ExperimentInterfaceStringDates>,
): Pick<
  ExperimentInterfaceStringDates,
  "datasource" | "exposureQueryId" | "exposureQueryIdentifierType"
> {
  const validDatasources = datasources.filter(
    (d) =>
      d.id === initialValue?.datasource ||
      isProjectListValidForProject(d.projects, project),
  );

  if (!validDatasources.length) return { datasource: "", exposureQueryId: "" };

  const initialId = initialValue?.datasource || settings.defaultDataSource;

  const initialDatasource =
    (initialId && validDatasources.find((d) => d.id === initialId)) ||
    validDatasources[0];

  const exposureQuery = getExposureQuery(
    initialDatasource.settings,
    initialValue?.exposureQueryId,
    initialValue?.userIdType,
  );
  return {
    datasource: initialDatasource.id,
    exposureQueryId: exposureQuery?.id || "",
    /**
     * Copy what the source analyzes on; left unset, a legacy source's copy
     * would default differently.
     */
    exposureQueryIdentifierType:
      exposureQuery && exposureQuery.id === initialValue?.exposureQueryId
        ? resolveAnalysisIdentifierType(
            exposureQuery,
            initialValue.exposureQueryIdentifierType,
          )
        : initialValue?.exposureQueryIdentifierType,
  };
}

export const genEnvironmentSettings = ({
  environments,
}: {
  environments: ReturnType<typeof useEnvironments>;
}): Record<string, FeatureEnvironment> => {
  const envSettings: Record<string, FeatureEnvironment> = {};

  environments.forEach((e) => {
    // The environment's own default state, nothing else: the holdout endpoints
    // authorize via the Holdout permissions, project-scoped, so keying defaults
    // on Feature Publish silently pre-disabled environments for holdout users
    // who hold no feature permissions at all.
    envSettings[e.id] = { enabled: e.defaultState ?? true };
  });

  return envSettings;
};

const NewHoldoutForm: FC<NewHoldoutFormProps> = ({
  initialHoldout,
  initialExperiment = {
    type: "holdout",
  },
  onClose,
  onCreate = null,
  includeDescription = true,
  duplicate,
  source,
  msg,
  mutate,
}) => {
  const router = useRouter();
  const [page, setPage] = useState("overview");

  const {
    datasources,
    getDatasourceById,
    getExperimentMetricById,
    refreshTags,
    project,
    projects,
  } = useDefinitions();

  const environments = useEnvironments();

  const settings = useOrgSettings();
  const { statsEngine: orgStatsEngine } = useOrgSettings();
  const permissionsUtils = usePermissionsUtil();

  const { data: sdkConnectionsData } = useSDKConnections();

  const hasSDKWithRemoteEval = (sdkConnectionsData?.connections || []).some(
    (c) => c.remoteEvalEnabled,
  );

  const [conditionKey, forceConditionRender] = useIncrementer();

  const attributeSchema = useAttributeSchema(false, project);
  const hashAttributes =
    attributeSchema?.filter((a) => a.hashAttribute)?.map((a) => a.property) ||
    [];
  const hashAttribute = hashAttributes.includes("id")
    ? "id"
    : hashAttributes[0] || "id";

  const form = useForm<
    Partial<
      Omit<
        ExperimentInterfaceStringDates,
        "id" | "linkedFeatures" | "linkedExperiments"
      > &
        HoldoutInterfaceStringDates
    >
  >({
    defaultValues: {
      projects: initialHoldout?.projects || [],
      name: initialHoldout?.name || "",
      ...getNewExperimentDatasourceDefaults(
        datasources,
        settings,
        initialExperiment?.project || project || "",
        initialExperiment,
      ),
      hashAttribute: initialExperiment?.hashAttribute || hashAttribute,
      goalMetrics: initialExperiment?.goalMetrics || [],
      secondaryMetrics: initialExperiment?.secondaryMetrics || [],
      tags: initialExperiment?.tags || [],
      description: initialExperiment?.description || "",
      phases: [
        {
          coverage: initialExperiment?.phases?.[0]?.coverage || 0.1,
          dateStarted: new Date().toISOString().substr(0, 16),
          name: "Holdout",
          reason: "",
          variationWeights: [0.5, 0.5],
          savedGroups: initialExperiment?.phases?.[0]?.savedGroups || [],
          condition: initialExperiment?.phases?.[0]?.condition || "",
        },
      ],
      environmentSettings:
        initialHoldout?.environmentSettings ||
        genEnvironmentSettings({ environments }),
    },
  });

  const hashAttributeOptions = useHashAttributeOptions(
    project,
    form.watch("hashAttribute"),
  );

  const selectedProjects = form.watch("projects") ?? [];
  const hasSDKWithPrerequisites = getConnectionsSDKCapabilities({
    connections: sdkConnectionsData?.connections ?? [],
    project: selectedProjects[0] || "",
  }).includes("prerequisites");

  // TODO: add custom fields back in when we have a way to filter them by multiple projects
  // const customFields = filterCustomFieldsForSectionAndProject(
  //   useCustomFields(),
  //   "experiment",
  //   selectedProject
  // );

  const datasource = form.watch("datasource")
    ? getDatasourceById(form.watch("datasource") ?? "")
    : null;

  const { apiCall } = useAuth();

  const onSubmit = form.handleSubmit(async (rawValue) => {
    const value = { ...rawValue, name: rawValue.name?.trim() };

    if ((value.name?.length ?? 0) < 1) {
      setPage("overview");
      throw new Error("Name must not be empty");
    }

    // A copy whose identifier no query declares is left for the user to pick.
    if (
      assignmentQueryCopySource &&
      value.exposureQueryId &&
      !value.exposureQueryIdentifierType
    ) {
      throw new Error("Choose an identifier type for the assignment query");
    }

    const phase = value.phases?.[0];

    validateSavedGroupTargeting(phase?.savedGroups);

    validateAndFixCondition(phase?.condition, (condition) => {
      form.setValue("phases.0.condition", condition);
      forceConditionRender();
    });

    const payload: CreateHoldoutInput = {
      name: value.name ?? "",
      description: value.description,
      projects: value.projects,
      tags: value.tags,
      hashAttribute: value.hashAttribute,
      holdoutSize:
        phase?.coverage === undefined
          ? undefined
          : coverageToHoldoutSize(phase.coverage),
      targetingCondition: phase?.condition,
      savedGroups: phase?.savedGroups,
      datasourceId: value.datasource,
      assignmentQueryId: value.exposureQueryId,
      assignmentQueryIdentifierType: value.exposureQueryIdentifierType,
      goalMetrics: value.goalMetrics,
      secondaryMetrics: value.secondaryMetrics,
      environmentSettings: value.environmentSettings,
      statsEngine: value.statsEngine,
      customFields: value.customFields,
    };

    const res = await apiCall<{
      experiment: ExperimentInterfaceStringDates;
      holdout: HoldoutInterfaceStringDates;
    }>("/holdout", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    mutate?.();

    // TODO remove if data correlates
    track("Create Holdout", {
      source,
      numTags: value.tags?.length || 0,
      numMetrics:
        (value.goalMetrics?.length || 0) +
        (value.secondaryMetrics?.length || 0),
    });

    value.tags && refreshTags(value.tags);
    if (onCreate) {
      onCreate(res.holdout.id);
    } else if (res.holdout) {
      router.push(`/holdout/${res.holdout.id}`);
    }
  });

  const availableProjects: (SingleValue | GroupedValue)[] = projects
    .slice()
    .sort((a, b) => (a.name > b.name ? 1 : -1))
    .filter((p) => permissionsUtils.canCreateHoldout({ projects: [p.id] }))
    .map((p) => ({ value: p.id, label: p.name }));

  const canCreateWithoutProject = permissionsUtils.canCreateHoldout({
    projects: [],
  });
  const hasProjectPermission =
    canCreateWithoutProject ||
    permissionsUtils.canCreateHoldout({ projects: selectedProjects });

  const exposureQueryId = form.watch("exposureQueryId");
  const exposureQueryIdentifierType = form.watch("exposureQueryIdentifierType");
  const setExposureQueryId = useCallback(
    (value: string) => form.setValue("exposureQueryId", value),
    [form],
  );
  const setExposureQueryIdentifierType = useCallback(
    (value: string | undefined) =>
      form.setValue("exposureQueryIdentifierType", value),
    [form],
  );
  /** A duplicate, or a holdout started from an experiment. */
  const assignmentQueryCopySource: AssignmentQueryCopySource | null =
    initialExperiment?.exposureQueryId
      ? { kind: "copy", ...initialExperiment }
      : null;
  const assignmentQuerySelection = useAssignmentQuerySelection({
    copiedIdentifierType: getCopySourceIdentifierType(
      datasource,
      assignmentQueryCopySource,
    ),
    datasource,
    project: undefined,
    holdoutProjects: selectedProjects,
    hashAttribute: form.watch("hashAttribute"),
    exposureQueryId,
    identifierType: exposureQueryIdentifierType,
    setExposureQueryId,
    setIdentifierType: setExposureQueryIdentifierType,
  });

  const { currentProjectIsDemo } = useDemoDataSourceProject();

  let header = "Add new Holdout";
  if (duplicate) {
    header = "Duplicate Holdout";
  }
  const trackingEventModalType = kebabCase(header);

  const nameFieldHandlers = form.register("name", {
    setValueAs: (s) => s?.trim(),
  });

  const environmentSettings = form.watch("environmentSettings") || {};

  const prerequisiteAlert = (
    <SDKCapabilityWarning
      capability="prerequisites"
      project={selectedProjects[0] || ""}
      someMessage="Some of your SDK Connections in this project may not support Prerequisite evaluation, which is mandatory for Holdouts."
      noneMessage="None of your SDK Connections in this project support Prerequisite evaluation, which is mandatory for Holdouts. Either upgrade your SDKs or add a supported SDK."
      mb="4"
    />
  );

  const prerequisiteBlock =
    !hasSDKWithPrerequisites &&
    "Add an SDK Connection that supports Prerequisites";

  const remoteEvalAlert = hasSDKWithRemoteEval ? (
    <Callout status="info" mb="4">
      When using a Remote Evaluated SDK Connection with Holdouts, you must use a
      compatible version of <strong>GrowthBook Proxy</strong> (1.2.8+) or the{" "}
      <strong>remote evaluation library</strong> (1.1.0+).
    </Callout>
  ) : null;

  return (
    <FormProvider {...form}>
      <ModalPaged
        open={true}
        trackingEventModalType={trackingEventModalType}
        trackingEventModalSource={source}
        header={
          <>
            {header}
            <DocHeaderIcon docSection="holdouts" />
          </>
        }
        close={() => onClose?.()}
        submit={onSubmit}
        size="lg"
        page={page}
        setPage={setPage}
        pages={[
          {
            id: "overview",
            label: "Overview",
            blocked: !hasProjectPermission
              ? !selectedProjects.length && availableProjects.length > 0
                ? "Select a Project to continue"
                : "You don't have permission to create holdouts"
              : prerequisiteBlock,
            content: (
              <div className="px-2">
                {msg && <Callout status="info">{msg}</Callout>}

                {currentProjectIsDemo && (
                  <Callout status="warning">
                    You are creating a holdout in the Sample Data Project.
                  </Callout>
                )}

                {prerequisiteAlert}
                {remoteEvalAlert}

                <Field
                  size="legacy"
                  label={"Holdout Name"}
                  required
                  minLength={2}
                  {...nameFieldHandlers}
                />
                {projects?.length > 0 && (
                  <div className="form-group">
                    <MultiSelectField
                      legacyHeight
                      label={
                        <>
                          Projects{" "}
                          <Tooltip
                            content={
                              "The dropdown below has been filtered to only include projects where you have permission to create Holdouts."
                            }
                          />
                        </>
                      }
                      placeholder={
                        canCreateWithoutProject
                          ? "All Projects"
                          : "Select projects..."
                      }
                      value={form.watch("projects") || []}
                      options={availableProjects}
                      onChange={(v) => form.setValue("projects", v)}
                      customClassName="label-overflow-ellipsis"
                      helpText="Assign this holdout to specific projects"
                    />
                  </div>
                )}

                {includeDescription && (
                  <Field
                    size="legacy"
                    label="Description"
                    textarea
                    minRows={1}
                    maxLength={MAX_DESCRIPTION_LENGTH}
                    {...form.register("description")}
                    placeholder={
                      "Short human-readable description of the Holdout"
                    }
                  />
                )}
                <div className="form-group">
                  <label>Tags</label>
                  <TagsInput
                    value={form.watch("tags") ?? []}
                    onChange={(tags) => form.setValue("tags", tags)}
                  />
                </div>
                <EnvironmentSelect
                  // No per-environment rule: the create endpoint authorizes via
                  // canCreateHoldout, project-scoped — requiring Feature Publish
                  // here blocked holdout users who hold no feature permissions.
                  environmentSettings={environmentSettings}
                  environments={environments}
                  setValue={(env, on) => {
                    // Read live: enabling every environment calls this once per environment.
                    const current = form.getValues("environmentSettings") || {};
                    form.setValue("environmentSettings", {
                      ...current,
                      [env.id]: { ...current[env.id], enabled: on },
                    });
                  }}
                />
                {/* {hasCommercialFeature("custom-metadata") && !!customFields?.length && (
              <CustomFieldInput
                customFields={customFields}
                currentCustomFields={form.watch("customFields") || {}}
                setCustomFields={(value) => {
                  form.setValue("customFields", value);
                }}
                section={"experiment"}
                project={selectedProject}
              />
            )} */}
              </div>
            ),
          },
          {
            id: "traffic",
            label: "Traffic",
            content: (
              <div className="px-2">
                {prerequisiteAlert}

                <div className="mb-4">
                  <Text as="label" weight="semibold" mb="1">
                    Assign Variation by Attribute
                  </Text>
                  <Text as="div" color="text-mid" mb="2">
                    Will be hashed together with the Tracking Key to determine
                    which variation to assign
                  </Text>
                  <SelectField
                    size="legacy"
                    withRadixThemedPortal
                    containerClassName="flex-1"
                    options={hashAttributeOptions}
                    value={form.watch("hashAttribute") ?? ""}
                    onChange={(v) => {
                      form.setValue("hashAttribute", v);
                    }}
                    formatOptionLabel={formatAttributeOptionLabel}
                  />
                </div>

                <div>
                  <Text as="label" weight="medium" mb="1">
                    Holdout Size
                  </Text>
                  <Text as="div" color="text-mid" mb="2">
                    Enter the percent of traffic that you would like to be in
                    the holdout. The same amount of traffic will be in the
                    control.
                  </Text>
                  <div
                    className={`${variationInputStyles.percentInputWrap} ${variationInputStyles.hideArrows}`}
                  >
                    <Field
                      size="legacy"
                      style={{ width: 95 }}
                      value={
                        isNaN(form.watch("phases.0.coverage") ?? 0)
                          ? ""
                          : coverageToPercent(
                              coverageToHoldoutSize(
                                form.watch("phases.0.coverage") ?? 0,
                              ),
                            )
                      }
                      onChange={(e) => {
                        let holdoutSize = typedPercentToCoverage(
                          e.target.value,
                        );
                        if (holdoutSize > MAX_HOLDOUT_SIZE)
                          holdoutSize = MAX_HOLDOUT_SIZE;
                        if (holdoutSize < 0) holdoutSize = 0;
                        form.setValue(
                          "phases.0.coverage",
                          holdoutSizeToCoverage(holdoutSize),
                        );
                      }}
                      type="number"
                      min={0}
                      max={decimalToPercent(MAX_HOLDOUT_SIZE)}
                      step="any"
                    />
                    <span>%</span>
                  </div>
                </div>
              </div>
            ),
          },
          {
            id: "targeting",
            label: "Targeting",
            content: (
              <div>
                {prerequisiteAlert}

                <SavedGroupTargetingField
                  value={form.watch("phases.0.savedGroups") || []}
                  setValue={(savedGroups) =>
                    form.setValue("phases.0.savedGroups", savedGroups)
                  }
                  project={project || ""}
                />
                <Separator size="4" my="5" />
                <ConditionInput
                  defaultValue={form.watch("phases.0.condition") || ""}
                  onChange={(value) =>
                    form.setValue("phases.0.condition", value)
                  }
                  key={conditionKey}
                  project={project || ""}
                />
              </div>
            ),
          },
          {
            id: "metrics",
            label: "Metrics",
            blocked: prerequisiteBlock,
            content: (
              <div className="px-2">
                {prerequisiteAlert}

                <div className="rounded px-3 pt-3 pb-1 bg-highlight mb-4">
                  <SelectField
                    size="legacy"
                    label="Data Source"
                    labelClassName="font-weight-bold"
                    value={form.watch("datasource") ?? ""}
                    onChange={(newDatasource) => {
                      form.setValue("datasource", newDatasource);

                      // If unsetting the datasource, leave all the other settings alone
                      // That way, it will be restored if the user switches back to the previous value
                      if (!newDatasource) return;

                      const isValidMetric = (id: string) =>
                        getExperimentMetricById(id)?.datasource ===
                        newDatasource;

                      // If the activationMetric is now invalid
                      const activationMetric = form.watch("activationMetric");
                      if (
                        activationMetric &&
                        !isValidMetric(activationMetric)
                      ) {
                        form.setValue("activationMetric", "");
                      }
                    }}
                    options={datasources.map((d) => {
                      const isDefaultDataSource =
                        d.id === settings.defaultDataSource;
                      return {
                        value: d.id,
                        label: `${d.name}${
                          d.description ? ` — ${d.description}` : ""
                        }${isDefaultDataSource ? " (default)" : ""}`,
                      };
                    })}
                    className="portal-overflow-ellipsis"
                  />

                  {datasource?.properties?.exposureQueries ? (
                    <AssignmentQueryFields
                      selection={assignmentQuerySelection}
                      size="legacy"
                      notice={getCopiedAssignmentQueryNotice(
                        datasource,
                        assignmentQueryCopySource,
                        {
                          exposureQueryId,
                          identifierType: exposureQueryIdentifierType,
                        },
                      )}
                    />
                  ) : null}
                </div>

                <ExperimentMetricsSelector
                  datasource={datasource?.id}
                  exposureQueryId={exposureQueryId}
                  exposureQueryIdentifierType={exposureQueryIdentifierType}
                  project={project}
                  goalMetrics={form.watch("goalMetrics") ?? []}
                  secondaryMetrics={form.watch("secondaryMetrics") ?? []}
                  guardrailMetrics={[]}
                  setGoalMetrics={(goalMetrics) =>
                    form.setValue("goalMetrics", goalMetrics)
                  }
                  setSecondaryMetrics={(secondaryMetrics) =>
                    form.setValue("secondaryMetrics", secondaryMetrics)
                  }
                  collapseSecondary={true}
                  goalMetricsDescription="The primary metrics you are trying to improve within this holdout. "
                  filterConversionWindowMetrics={true}
                  experimentType="holdout"
                />

                <hr className="mt-4" />

                <Collapsible
                  trigger={
                    <div className="link-purple font-weight-bold mt-4 mb-2">
                      <PiCaretRightFill className="chevron mr-1" />
                      Advanced Settings
                    </div>
                  }
                  transitionTime={100}
                >
                  <div className="rounded px-3 pt-3 pb-1 bg-highlight">
                    <StatsEngineSelect
                      className="mb-4"
                      label={<div>Statistics Engine</div>}
                      value={form.watch("statsEngine") ?? orgStatsEngine}
                      onChange={(v) => form.setValue("statsEngine", v)}
                      allowUndefined={false}
                    />
                  </div>
                </Collapsible>
              </div>
            ),
          },
        ]}
      />
    </FormProvider>
  );
};

export default NewHoldoutForm;

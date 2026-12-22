import { useState } from "react";
import { useForm } from "react-hook-form";
import { Flex, Grid } from "@radix-ui/themes";
import { upperFirst } from "lodash";
import { PiPlus } from "react-icons/pi";
import { populationEndpoints } from "shared/api-endpoints";
import {
  attachPopulationStepSource,
  findPopulationStepSourcesIn,
  getPopulationProjectViolations,
  getPopulationRuleViolations,
  getPopulationDependencyOptions,
  getPopulationStepInputs,
  getRowFilterViolation,
} from "shared/populations";
import { isResourceAvailableTo } from "shared/util";
import type {
  ApiPopulation,
  SavedExperimentExposurePopulationStep,
} from "shared/validators";
import type { RowFilter } from "shared/types/fact-table";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import MultiSelectField from "@/ui/MultiSelectField";
import RadioGroup from "@/ui/RadioGroup";
import { Select, SelectItem } from "@/ui/Select";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import Field from "@/components/Forms/Field";
import DataSourcePicker from "@/components/DataSourcePicker";
import { RowFilterInput } from "@/components/FactTables/RowFilterInput";
import ThresholdBasisRow from "@/components/FactTables/MetricEditor/typeFields/ThresholdBasisRow";
import PopulationPreview from "@/components/Populations/PopulationPreview";
import {
  POPULATION_SOURCE_LABELS,
  type PopulationFormValues,
  type PopulationSourceType,
  toFormValues,
  toStep,
  withSelected,
} from "@/components/Populations/populationUtils";
import ExperimentPopulationFields from "@/enterprise/components/ProductAnalytics/SideBar/ExperimentPopulationFields";
import { getExperimentIdentifierTypes } from "@/enterprise/components/ProductAnalytics/metricMixing";
import useFullFactTable from "@/hooks/useFullFactTable";
import { usePopulationExperiments } from "@/hooks/usePopulationExperiments";
import useDebouncedValue from "@/hooks/useDebouncedValue";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import useProjectOptions from "@/hooks/useProjectOptions";
import { getNewExperimentDatasourceDefaults } from "@/services/datasources";
import { useDefinitions } from "@/services/DefinitionsContext";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useRestApiCall } from "@/services/restApi";

const SOURCE_DESCRIPTIONS: Record<PopulationSourceType, string> = {
  factTable: "Every unit with matching rows in a fact table.",
  experimentExposure: "Every unit exposed to an experiment during a phase.",
};

const SOURCE_TYPES: PopulationSourceType[] = [
  "factTable",
  "experimentExposure",
];
const SOURCE_OPTIONS = SOURCE_TYPES.map((type) => ({
  value: type,
  label: POPULATION_SOURCE_LABELS[type],
  description: SOURCE_DESCRIPTIONS[type],
}));

function isPopulationSourceType(value: string): value is PopulationSourceType {
  return SOURCE_TYPES.some((type) => type === value);
}

function getNoExperimentsMessage({
  isNew,
  hasProjects,
  someAreOutsideProjects,
}: {
  isNew: boolean;
  hasProjects: boolean;
  someAreOutsideProjects: boolean;
}): string {
  // A saved Population keeps its Data Source and changes Projects on its own page.
  const experiments = isNew ? "experiments" : "experiments on this Data Source";
  const requirement = isNew
    ? `No ${experiments} can be used in this Population. An experiment needs a Data Source, an assignment query, and at least one phase.`
    : `No ${experiments} can be used in this Population. An experiment needs at least one phase and an assignment query.`;
  if (!someAreOutsideProjects) return requirement;
  // A new Population's Data Source comes from its experiment, so its Projects
  // limit the experiment's Data Source as well.
  const limited = isNew ? "they or their Data Source are" : "they are";
  if (hasProjects) {
    return `${requirement} Experiments aren't listed when ${limited} outside this Population's Projects.`;
  }
  return `${requirement} Experiments aren't listed when ${limited} limited to certain Projects.${
    isNew ? " Choose a Project to see its experiments." : ""
  }`;
}

export default function PopulationEditor({
  existing,
  onSaved,
  onCancel,
}: {
  existing: ApiPopulation | null;
  onSaved: (population: ApiPopulation) => Promise<unknown> | void;
  onCancel: () => void;
}) {
  const {
    datasources,
    factTables,
    project,
    projects: orgProjects,
    getDatasourceById,
    getFactTableById,
  } = useDefinitions();
  const restApiCall = useRestApiCall();
  const permissionsUtil = usePermissionsUtil();
  const settings = useOrgSettings();
  const [error, setError] = useState<string | null>(null);

  const isNew = !existing;
  // Only a new Population picks Projects here. Existing ones change them on
  // their own page.
  const [projects, setProjects] = useState<string[]>(
    existing?.projects ?? (project ? [project] : []),
  );
  const canCreateInAllProjects = permissionsUtil.canCreatePopulation({
    projects: [],
  });
  const projectOptions = useProjectOptions(
    (id) => permissionsUtil.canCreatePopulation({ projects: [id] }),
    projects,
  );
  // Without a fact table or an assignment query, nothing can define one.
  const hasSources =
    factTables.length > 0 ||
    datasources.some((d) => !!d.settings?.queries?.exposure?.length);
  const dependencyOptions = getPopulationDependencyOptions({
    datasources,
    factTables,
    projects,
  });

  // Same default as a new metric, falling back to any Data Source with a
  // usable fact table.
  const defaultDatasource =
    getNewExperimentDatasourceDefaults({
      datasources: dependencyOptions.datasources,
      settings,
      project,
    }).datasource ||
    dependencyOptions.datasources[0]?.id ||
    "";
  const form = useForm<PopulationFormValues>({
    defaultValues: toFormValues(existing, {
      datasource: defaultDatasource,
      sourceType: defaultDatasource ? "factTable" : "experimentExposure",
    }),
  });
  const values = form.watch();
  const [showDescription, setShowDescription] = useState(!!values.description);
  const [showThreshold, setShowThreshold] = useState(!!values.aggregateFilter);

  const isExperimentSource = values.sourceType === "experimentExposure";
  const selectedExperimentId = values.experimentStep.source.experimentId;
  // Every Project's experiments, since the Population's Projects are chosen
  // here and not by the Project switcher.
  const {
    experiments,
    loading: experimentsLoading,
    failed: experimentsFailed,
    retry: retryExperiments,
  } = usePopulationExperiments({
    project: undefined,
    selectedExperimentId,
    enabled: isExperimentSource,
  });
  const selectedExperiment =
    experiments.find((e) => e.id === selectedExperimentId) ?? null;
  const isInPopulationProjects = (dependency: { projects?: string[] }) =>
    isResourceAvailableTo(dependency, { projects });
  // A new Population takes its experiment's Data Source, so that must be in
  // its Projects too.
  const isExperimentInPopulationProjects = (
    experiment: (typeof experiments)[number],
  ) => {
    if (
      !isInPopulationProjects({
        projects: experiment.project ? [experiment.project] : [],
      })
    ) {
      return false;
    }
    if (!isNew) return true;
    const experimentDatasource = getDatasourceById(experiment.datasource);
    return (
      !!experimentDatasource && isInPopulationProjects(experimentDatasource)
    );
  };
  // Only experiments a change of Projects could bring back: one without a
  // Data Source never shows.
  const isExperimentOutsidePopulationProjects = (
    experiment: (typeof experiments)[number],
  ) =>
    (!isNew || !!getDatasourceById(experiment.datasource)) &&
    !isExperimentInPopulationProjects(experiment);
  const usableExperiments = experiments.filter(
    (e) => e === selectedExperiment || isExperimentInPopulationProjects(e),
  );
  // A new experiment Population reads from its experiment's Data Source. A
  // saved Population keeps its own.
  const getDatasourceId = (sourceType: PopulationSourceType) =>
    isNew && sourceType === "experimentExposure"
      ? (selectedExperiment?.datasource ?? "")
      : values.datasource;
  const datasourceId = getDatasourceId(values.sourceType);

  const { factTable } = useFullFactTable(values.factTableId || null);
  const factTablesInDatasource = dependencyOptions.factTables.filter(
    (ft) => ft.datasource === values.datasource,
  );
  // The definitions list leaves out archived fact tables, and changing
  // Projects can leave the selected sources out.
  const selectedDatasource = getDatasourceById(datasourceId);
  const datasourceOptions = withSelected(
    dependencyOptions.datasources,
    getDatasourceById(values.datasource),
  );
  const selectedFactTable = getFactTableById(values.factTableId);
  const factTableOptions = withSelected(
    factTablesInDatasource,
    selectedFactTable,
  );
  // Listed with the rule problems, but only block saving: the preview runs
  // the same query whatever the Projects.
  const projectProblems = getPopulationProjectViolations({
    population: { projects, steps: [toStep(values)] },
    previous: existing,
    datasource: selectedDatasource,
    factTables:
      !isExperimentSource && selectedFactTable ? [selectedFactTable] : [],
    experiments:
      isExperimentSource && selectedExperiment ? [selectedExperiment] : [],
  });
  // Null until that source's experiment or fact table is chosen and loaded.
  const getSourceIdTypes = (
    sourceType: PopulationSourceType,
  ): string[] | null =>
    sourceType === "experimentExposure"
      ? selectedExperiment
        ? getExperimentIdentifierTypes(
            selectedExperiment,
            getDatasourceById(getDatasourceId(sourceType)),
          )
        : null
      : (factTable?.userIdTypes ?? null);
  const sourceIdTypes = getSourceIdTypes(values.sourceType);
  const hasSource = sourceIdTypes !== null;
  // Keep saved identifier types the source no longer supports, so they show
  // up and can be removed.
  const idTypeOptions =
    sourceIdTypes !== null
      ? [...new Set([...sourceIdTypes, ...values.userIdTypes])]
      : [];
  const isFilterComplete = (filter: RowFilter) =>
    getRowFilterViolation(filter, factTable ?? undefined) === null;
  // A saved filter deleted from the fact table still looks filled in, so the
  // cue says where to look.
  const hasUnfinishedSavedFilter = values.rowFilters.some(
    (filter) => filter.operator === "saved_filter" && !isFilterComplete(filter),
  );
  const missing = {
    name: !values.name.trim(),
    factTable: !isExperimentSource && !values.factTableId,
    experiment: isExperimentSource && !selectedExperimentId,
    // Only asked for once a source is chosen, since choosing one fills it in.
    identifierType: hasSource && values.userIdTypes.length === 0,
    // An unfinished filter adds no SQL, so the query would ignore it.
    rowFilters:
      !isExperimentSource && !values.rowFilters.every(isFilterComplete),
    // toStep drops a threshold with no comparison.
    comparison:
      !isExperimentSource && showThreshold && !values.aggregateFilter.trim(),
    // Every listed Project allows it, so only an empty list can fail.
    projects: isNew && !permissionsUtil.canCreatePopulation({ projects }),
  };

  // A missing experiment is only known once the experiments have loaded.
  const experimentsLoadingForSource = isExperimentSource && experimentsLoading;
  const experimentsFailedForSource = isExperimentSource && experimentsFailed;
  const experimentsUnknown =
    experimentsLoadingForSource || experimentsFailedForSource;
  // The same rules the server enforces on save. They need a source and
  // identifier types to check against.
  const problems =
    missing.factTable ||
    missing.experiment ||
    missing.identifierType ||
    experimentsUnknown ||
    !selectedDatasource
      ? []
      : getPopulationRuleViolations(
          {
            userIdTypes: values.userIdTypes,
            // Unfinished filters already block Save through missing.rowFilters
            // and get their own cue, so the rules only see finished ones.
            steps: [
              attachPopulationStepSource(
                toStep({
                  ...values,
                  rowFilters: values.rowFilters.filter(isFilterComplete),
                }),
                findPopulationStepSourcesIn({
                  factTables: factTable ? [factTable] : [],
                  experiments: selectedExperiment ? [selectedExperiment] : [],
                }),
              ),
            ],
          },
          selectedDatasource,
        );

  // The preview runs without a name; saving needs one.
  const canPreview =
    !missing.factTable &&
    !missing.experiment &&
    !experimentsUnknown &&
    !missing.identifierType &&
    !missing.rowFilters &&
    !missing.comparison &&
    problems.length === 0;
  const canSave =
    canPreview &&
    !missing.name &&
    !missing.projects &&
    projectProblems.length === 0;

  // Explains a disabled Save. Rule and Project problems are already listed
  // under Definition.
  const missingFields: string[] = [];
  if (missing.name) missingFields.push("enter a name");
  if (missing.projects) missingFields.push("choose at least one Project");
  if (isExperimentSource) {
    if (missing.experiment) missingFields.push("select an experiment");
  } else if (!values.datasource) missingFields.push("select a Data Source");
  else if (missing.factTable) missingFields.push("select a fact table");
  if (missing.identifierType) missingFields.push("select an identifier type");
  if (missing.rowFilters) {
    missingFields.push("finish or remove unfinished row filters");
  }
  if (missing.comparison) missingFields.push("enter a threshold amount");
  if (experimentsLoadingForSource) {
    missingFields.push("wait for the experiments to load");
  }
  if (experimentsFailedForSource) missingFields.push("reload the experiments");
  const missingMessage = missingFields.length
    ? upperFirst(
        new Intl.ListFormat("en", { type: "conjunction" }).format(
          missingFields,
        ),
      )
    : null;
  // Save reacts at once, but new problems wait until typing pauses so a
  // half-typed comparison like ">" doesn't flash an error. Fixes clear at once.
  const debouncedProblems = useDebouncedValue(
    JSON.stringify(problems),
    problems,
  );
  const visibleProblems = [
    ...(problems.length ? debouncedProblems : []),
    ...projectProblems,
  ];

  const liveDraft = {
    datasource: datasourceId,
    userIdTypes: values.userIdTypes,
    steps: canPreview ? [toStep(values)] : [],
  };
  const debouncedDraft = useDebouncedValue(
    JSON.stringify(liveDraft),
    liveDraft,
  );
  // Like the metric editor, an invalid draft disables the preview at once
  // instead of after the delay.
  const draft = canPreview ? debouncedDraft : liveDraft;

  function changeDatasource(datasource: string) {
    form.reset({
      ...toFormValues(null, { datasource, sourceType: "factTable" }),
      name: values.name,
      description: values.description,
      experimentStep: values.experimentStep,
    });
    setShowThreshold(false);
  }

  function removeThreshold() {
    form.setValue("aggregateFilterColumn", "");
    form.setValue("aggregateFilter", "");
    setShowThreshold(false);
  }

  function keepUserIdTypesSupportedBy(supportedIdTypes: string[]) {
    const keptIdTypes = values.userIdTypes.filter((t) =>
      supportedIdTypes.includes(t),
    );
    form.setValue(
      "userIdTypes",
      keptIdTypes.length ? keptIdTypes : supportedIdTypes.slice(0, 1),
    );
  }

  function changeSourceType(sourceType: PopulationSourceType) {
    form.setValue("sourceType", sourceType);
    const supportedIdTypes = getSourceIdTypes(sourceType);
    if (supportedIdTypes !== null) keepUserIdTypesSupportedBy(supportedIdTypes);
  }

  function changeExperimentStep(step: SavedExperimentExposurePopulationStep) {
    const experimentChanged = step.source.experimentId !== selectedExperimentId;
    form.setValue("experimentStep", step);
    if (!experimentChanged) return;
    const experiment = experiments.find(
      (e) => e.id === step.source.experimentId,
    );
    keepUserIdTypesSupportedBy(
      experiment
        ? getExperimentIdentifierTypes(
            experiment,
            getDatasourceById(experiment.datasource),
          )
        : [],
    );
  }

  function changeFactTable(factTableId: string) {
    form.setValue("factTableId", factTableId);
    keepUserIdTypesSupportedBy(
      getFactTableById(factTableId)?.userIdTypes ?? [],
    );
    form.setValue("rowFilters", []);
    // The threshold's column belongs to the old fact table, and keeping only
    // its comparison would quietly turn it into a row count.
    removeThreshold();
  }

  async function save() {
    const steps = getPopulationStepInputs([toStep(values)]);
    if (steps === null) {
      throw new Error(
        "The phase this Population used was deleted. Choose another phase.",
      );
    }
    const body = {
      name: values.name.trim(),
      description: values.description,
      userIdTypes: values.userIdTypes,
      steps,
    };
    if (existing) {
      const { population } = await restApiCall(
        populationEndpoints.updatePopulation,
        { params: { id: existing.id }, body },
      );
      await onSaved(population);
    } else {
      const { population } = await restApiCall(
        populationEndpoints.createPopulation,
        {
          body: {
            ...body,
            datasource: datasourceId,
            projects,
          },
        },
      );
      await onSaved(population);
    }
  }

  return (
    <Flex direction="column" gap="3">
      <Flex align="center" justify="between" gap="3" wrap="wrap">
        <Flex align="center" gap="3" wrap="wrap">
          <Heading as="h1" mb="0">
            {isNew ? "New Population" : `Edit ${existing.name}`}
          </Heading>
          {isNew && (
            <Badge label="Draft" color="pink" variant="solid" radius="full" />
          )}
        </Flex>
        <Flex gap="2">
          <Button variant="soft" color="gray" onClick={onCancel}>
            Cancel
          </Button>
          <Tooltip content={missingMessage} enabled={!!missingMessage}>
            {/* A disabled button gets no hover events, so the span triggers the tooltip. */}
            <span tabIndex={missingMessage ? 0 : undefined}>
              <Button onClick={save} setError={setError} disabled={!canSave}>
                Save Population
              </Button>
            </span>
          </Tooltip>
        </Flex>
      </Flex>

      {error && <Callout status="error">{error}</Callout>}

      {isNew && !hasSources ? (
        <Callout status="info">
          There are no fact tables or experiments you can create a Population
          from. <Link href="/fact-tables">Go to fact tables</Link>
        </Callout>
      ) : (
        <Grid columns={{ initial: "1", md: "minmax(0, 1fr) 420px" }} gap="4">
          <Flex direction="column" gap="4" minWidth="0">
            <Frame px="4" py="4" mb="0">
              <Heading as="h4" size="sm" mb="3">
                Details
              </Heading>
              <Flex direction="column" gap="3">
                <TextField
                  label="Name"
                  autoFocus
                  markRequired
                  value={values.name}
                  onChange={(e) => form.setValue("name", e.target.value)}
                />
                {showDescription ? (
                  <Field
                    label="Description"
                    textarea
                    value={values.description}
                    onChange={(e) =>
                      form.setValue("description", e.target.value)
                    }
                  />
                ) : (
                  <Flex direction="column" align="start" gap="3">
                    <Text weight="semibold">Description</Text>
                    <Link size="sm" onClick={() => setShowDescription(true)}>
                      + Add a description
                    </Link>
                  </Flex>
                )}
                {isNew && orgProjects.length > 0 && (
                  <MultiSelectField
                    label="Projects"
                    value={projects}
                    onChange={setProjects}
                    options={projectOptions}
                    placeholder={
                      canCreateInAllProjects
                        ? "All Projects"
                        : "Select Projects"
                    }
                    helpText={
                      canCreateInAllProjects
                        ? "Leave empty to make the Population available in all Projects."
                        : undefined
                    }
                    error={
                      missing.projects
                        ? "Choose at least one Project."
                        : undefined
                    }
                  />
                )}
              </Flex>
            </Frame>

            <Frame px="4" py="4" mb="0">
              <Heading as="h4" size="sm" mb="3">
                Definition
              </Heading>
              <Flex direction="column" gap="3">
                <Flex direction="column" gap="1">
                  <Text weight="semibold">Source</Text>
                  <RadioGroup
                    value={values.sourceType}
                    setValue={(value) => {
                      if (isPopulationSourceType(value)) {
                        changeSourceType(value);
                      }
                    }}
                    options={SOURCE_OPTIONS}
                  />
                </Flex>
                {isNew && !isExperimentSource && (
                  <Flex direction="column" align="start" gap="1">
                    <Text weight="semibold">Data Source</Text>
                    <DataSourcePicker
                      value={values.datasource}
                      options={datasourceOptions}
                      onChange={changeDatasource}
                      confirmMessage={
                        values.factTableId
                          ? (name) =>
                              `Changing the Data Source clears the definition. Switch to "${name}"?`
                          : null
                      }
                    />
                    {!datasourceOptions.length && (
                      <HelperText status="info">
                        {projects.length
                          ? "No Data Sources with fact tables are in every chosen Project. Choose other Projects."
                          : "No Data Sources with fact tables are in all Projects. Choose a Project to see its Data Sources."}
                      </HelperText>
                    )}
                  </Flex>
                )}
                {isExperimentSource ? (
                  <>
                    <ExperimentPopulationFields
                      usedBy="population"
                      step={values.experimentStep}
                      unit={values.userIdTypes[0] ?? null}
                      datasource={isNew ? null : values.datasource}
                      units={null}
                      experiments={usableExperiments}
                      noExperimentsMessage={getNoExperimentsMessage({
                        isNew,
                        hasProjects: projects.length > 0,
                        someAreOutsideProjects: experiments.some(
                          isExperimentOutsidePopulationProjects,
                        ),
                      })}
                      loading={experimentsLoading}
                      error={experimentsFailed}
                      onRetry={retryExperiments}
                      onChange={changeExperimentStep}
                    />
                    {isNew && selectedDatasource && (
                      <Text color="text-mid">
                        Data Source: {selectedDatasource.name}
                      </Text>
                    )}
                  </>
                ) : (
                  <>
                    <Select
                      label="Fact table"
                      placeholder="Select a fact table"
                      value={values.factTableId}
                      setValue={changeFactTable}
                    >
                      {factTableOptions.map((ft) => (
                        <SelectItem key={ft.id} value={ft.id}>
                          {ft.archived ? `${ft.name} (archived)` : ft.name}
                        </SelectItem>
                      ))}
                    </Select>
                    {!!values.datasource && !factTableOptions.length && (
                      <HelperText status="info">
                        {projects.length
                          ? "No fact tables on this Data Source are in every chosen Project."
                          : "No fact tables on this Data Source are in all Projects."}
                      </HelperText>
                    )}
                  </>
                )}
                {hasSource && (
                  <MultiSelectField
                    label="Identifier types"
                    value={values.userIdTypes}
                    options={idTypeOptions.map((t) => ({
                      label: t,
                      value: t,
                    }))}
                    onChange={(userIdTypes) =>
                      form.setValue("userIdTypes", userIdTypes)
                    }
                  />
                )}
                {!isExperimentSource && factTable && (
                  <>
                    <RowFilterInput
                      factTable={factTable}
                      value={values.rowFilters}
                      setValue={(rowFilters) =>
                        form.setValue("rowFilters", rowFilters)
                      }
                    />
                    {missing.rowFilters && (
                      <Text size="sm" color="text-mid" as="p">
                        Finish or remove any unfinished filters.
                        {hasUnfinishedSavedFilter &&
                          " Select a saved filter, or check whether the selected one was deleted from the fact table."}
                      </Text>
                    )}
                    {showThreshold ? (
                      <Flex direction="column" gap="1">
                        <Flex align="end" gap="3" wrap="wrap">
                          <ThresholdBasisRow
                            value={{
                              aggregateFilterColumn:
                                values.aggregateFilterColumn,
                              aggregateFilter: values.aggregateFilter,
                            }}
                            onChange={(threshold) => {
                              form.setValue(
                                "aggregateFilterColumn",
                                threshold.aggregateFilterColumn ?? "",
                              );
                              form.setValue(
                                "aggregateFilter",
                                threshold.aggregateFilter ?? "",
                              );
                            }}
                            factTable={factTable}
                          />
                          <Link size="sm" mb="2" onClick={removeThreshold}>
                            Remove
                          </Link>
                        </Flex>
                        {missing.comparison && (
                          <Text size="sm" color="text-mid" as="p">
                            Enter an amount, or remove the threshold
                          </Text>
                        )}
                      </Flex>
                    ) : (
                      <Flex direction="column" align="start" gap="2">
                        <Text weight="semibold">Threshold</Text>
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<PiPlus size={14} />}
                          onClick={() => setShowThreshold(true)}
                        >
                          Add threshold
                        </Button>
                      </Flex>
                    )}
                  </>
                )}
                {visibleProblems.length > 0 && (
                  <Callout status="error">
                    {visibleProblems.map((problem) => (
                      <div key={problem}>{problem}</div>
                    ))}
                  </Callout>
                )}
              </Flex>
            </Frame>
          </Flex>

          <Frame
            px="5"
            py="5"
            mb="0"
            minWidth="0"
            style={{
              position: "sticky",
              top: "calc(var(--page-top-offset) + var(--space-4))",
              alignSelf: "start",
            }}
          >
            <PopulationPreview population={draft} />
          </Frame>
        </Grid>
      )}
    </Flex>
  );
}

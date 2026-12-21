import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { Flex, Grid } from "@radix-ui/themes";
import { upperFirst } from "lodash";
import { PiPlus } from "react-icons/pi";
import { populationEndpoints } from "shared/api-endpoints";
import {
  getExperimentProjects,
  getPopulationExperimentOptions,
  getPopulationProjectViolations,
  getPopulationRuleViolations,
  getPopulationDependencyOptions,
  getRowFilterViolation,
  parseExperimentExposureStep,
} from "shared/populations";
import type { ApiPopulation } from "shared/validators";
import type { RowFilter } from "shared/types/fact-table";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import MultiSelectField from "@/ui/MultiSelectField";
import SegmentedControl from "@/ui/SegmentedControl";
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
  type PopulationFormValues,
  getFormUserIdTypes,
  keepSupportedIdTypes,
  toFormValues,
  toStep,
  withSelected,
} from "@/components/Populations/populationUtils";
import { ExperimentStepFields } from "@/enterprise/components/ProductAnalytics/SideBar/ExperimentPopulationFields";
import { getExperimentIdentifierTypes } from "@/enterprise/components/ProductAnalytics/metricMixing";
import useFullFactTable from "@/hooks/useFullFactTable";
import useDebouncedValue from "@/hooks/useDebouncedValue";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { usePopulationExperiments } from "@/hooks/usePopulationExperiments";
import useProjectOptions from "@/hooks/useProjectOptions";
import { getNewExperimentDatasourceDefaults } from "@/services/datasources";
import { useDefinitions } from "@/services/DefinitionsContext";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useRestApiCall } from "@/services/restApi";

function getNoExperimentsMessage({
  someAreInOtherProjects,
  hasProjects,
  isNew,
}: {
  someAreInOtherProjects: boolean;
  hasProjects: boolean;
  isNew: boolean;
}): string {
  // A saved Population keeps its Data Source and changes Projects on its own page.
  const experiments = isNew ? "experiments" : "experiments on this Data Source";
  if (!someAreInOtherProjects) {
    return `No ${experiments} can be used as a Population. An experiment must be a standard experiment with at least one phase and an assignment query.`;
  }
  if (hasProjects) {
    return `No ${experiments} can be used in every chosen Project.`;
  }
  return `No ${experiments} can be used in all Projects.${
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
  // Without a fact table or an assignment query, nothing can define one.
  const hasSources =
    factTables.length > 0 ||
    datasources.some((d) => !!d.settings?.queries?.exposure?.length);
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
  const isExperiment = values.sourceType === "experimentExposure";
  const [showDescription, setShowDescription] = useState(!!values.description);
  const [showThreshold, setShowThreshold] = useState(!!values.aggregateFilter);

  const { factTable } = useFullFactTable(values.factTableId || null);
  const factTablesInDatasource = dependencyOptions.factTables.filter(
    (ft) => ft.datasource === values.datasource,
  );
  // The definitions list leaves out archived fact tables, and changing
  // Projects can leave the selected sources out.
  const datasourceOptions = withSelected(
    dependencyOptions.datasources,
    getDatasourceById(values.datasource),
  );
  const selectedFactTable = getFactTableById(values.factTableId);
  const factTableOptions = withSelected(
    factTablesInDatasource,
    selectedFactTable,
  );

  const { experimentId } = values.experimentStep.source;
  const {
    experiments: loadedExperiments,
    loading: experimentsLoading,
    error: experimentsError,
    retry: retryExperiments,
  } = usePopulationExperiments({
    selectedExperimentId: experimentId,
    enabled: isExperiment,
  });
  const experimentOptions = useMemo(
    () =>
      getPopulationExperimentOptions({
        datasources,
        experiments: loadedExperiments,
        projects,
      }),
    [datasources, loadedExperiments, projects],
  );
  const selectedExperiment =
    loadedExperiments.find((e) => e.id === experimentId) ?? null;
  // A new Population reads from its experiment's Data Source. A saved one
  // keeps its own, so only that Data Source's experiments can define it.
  const datasourceId =
    isNew && isExperiment
      ? (selectedExperiment?.datasource ?? "")
      : values.datasource;
  const selectedDatasource = getDatasourceById(datasourceId);
  const canReadFrom = (experiment: { datasource: string }) =>
    isNew || experiment.datasource === values.datasource;
  const experimentChoices = withSelected(
    experimentOptions.experiments.filter(canReadFrom),
    selectedExperiment,
  );
  // A failed request isn't a missing experiment: it can be retried.
  const experimentIsMissing =
    isExperiment &&
    !!experimentId &&
    !experimentsLoading &&
    !experimentsError &&
    !selectedExperiment;
  const noExperimentsMessage =
    experimentsLoading || experimentsError || experimentChoices.length
      ? null
      : getNoExperimentsMessage({
          someAreInOtherProjects:
            experimentOptions.unavailableExperiments.some(canReadFrom),
          hasProjects: projects.length > 0,
          isNew,
        });

  // Listed with the rule problems, but only block saving: the preview runs
  // the same query whatever the Projects.
  const projectProblems = getPopulationProjectViolations({
    population: { projects, steps: [toStep(values)] },
    previous: existing,
    datasource: selectedDatasource,
    factTables: !isExperiment && selectedFactTable ? [selectedFactTable] : [],
    experiments:
      isExperiment && selectedExperiment
        ? [
            {
              name: selectedExperiment.name,
              projects: getExperimentProjects(selectedExperiment),
            },
          ]
        : [],
  });
  // Keep saved identifier types the fact table or experiment no longer
  // supports, so they show up and can be removed.
  const idTypeOptions = factTable
    ? [...new Set([...factTable.userIdTypes, ...values.userIdTypes])]
    : [];
  const experimentIdTypeOptions = selectedExperiment
    ? [
        ...new Set([
          ...getExperimentIdentifierTypes(
            selectedExperiment,
            selectedDatasource,
          ),
          ...values.experimentUserIdTypes,
        ]),
      ]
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
    factTable: !isExperiment && !values.factTableId,
    experiment: isExperiment && !experimentId,
    // Only asked for once a fact table or experiment is chosen, since choosing
    // one fills it in.
    identifierType: isExperiment
      ? !!selectedExperiment && values.experimentUserIdTypes.length === 0
      : !!values.factTableId && values.userIdTypes.length === 0,
    // An unfinished filter adds no SQL, so the query would ignore it.
    rowFilters: !isExperiment && !values.rowFilters.every(isFilterComplete),
    // toStep drops a threshold with no comparison.
    comparison:
      !isExperiment && showThreshold && !values.aggregateFilter.trim(),
    // Every listed Project allows it, so only an empty list can fail.
    projects: isNew && !permissionsUtil.canCreatePopulation({ projects }),
  };

  // The same rules the server enforces on save. They need a fact table and
  // identifier types, or a loaded experiment, to check against.
  function getRuleProblems(): string[] {
    if (isExperiment) {
      if (!selectedExperiment || !selectedDatasource) return [];
      const parsed = parseExperimentExposureStep({
        step: values.experimentStep,
        experiment: selectedExperiment,
        datasource: selectedDatasource,
        userIdTypes: values.experimentUserIdTypes,
        sharesDataSourceWith: "Population",
      });
      return parsed.ok ? [] : parsed.violations;
    }
    if (missing.factTable || missing.identifierType) return [];
    return getPopulationRuleViolations({
      datasource: values.datasource,
      userIdTypes: values.userIdTypes,
      // Unfinished filters already block Save through missing.rowFilters
      // and get their own cue, so the rules only see finished ones.
      steps: [
        toStep({
          ...values,
          rowFilters: values.rowFilters.filter(isFilterComplete),
        }),
      ],
      factTables: factTable ? [factTable] : [],
    });
  }
  const problems = getRuleProblems();

  // The preview runs without a name; saving needs one.
  const isDefinitionComplete =
    !missing.factTable &&
    !missing.experiment &&
    !experimentIsMissing &&
    !missing.identifierType &&
    !missing.rowFilters &&
    !missing.comparison &&
    problems.length === 0;
  const canSave =
    isDefinitionComplete &&
    !missing.name &&
    !missing.projects &&
    projectProblems.length === 0;

  // Explains a disabled Save. Rule and Project problems, and an experiment
  // that can't be found, are already called out under Definition.
  const missingFields: string[] = [];
  if (missing.name) missingFields.push("enter a name");
  if (missing.projects) missingFields.push("choose at least one Project");
  if (!isExperiment && !values.datasource) {
    missingFields.push("select a Data Source");
  } else if (missing.factTable) missingFields.push("select a fact table");
  else if (missing.experiment) missingFields.push("select an experiment");
  if (missing.identifierType) missingFields.push("select an identifier type");
  if (missing.rowFilters) {
    missingFields.push("finish or remove unfinished row filters");
  }
  if (missing.comparison) missingFields.push("enter a threshold amount");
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
    userIdTypes: getFormUserIdTypes(values),
    // The preview says an experiment's members can't be previewed, whether or
    // not its definition is complete.
    steps: isDefinitionComplete || isExperiment ? [toStep(values)] : [],
  };
  const debouncedDraft = useDebouncedValue(
    JSON.stringify(liveDraft),
    liveDraft,
  );
  // Like the metric editor, an invalid draft disables the preview at once
  // instead of after the delay.
  const draft = isDefinitionComplete ? debouncedDraft : liveDraft;

  function changeDatasource(datasource: string) {
    form.reset({
      ...toFormValues(null, { datasource, sourceType: "factTable" }),
      name: values.name,
      description: values.description,
      experimentStep: values.experimentStep,
      experimentUserIdTypes: values.experimentUserIdTypes,
    });
    setShowThreshold(false);
  }

  function removeThreshold() {
    form.setValue("aggregateFilterColumn", "");
    form.setValue("aggregateFilter", "");
    setShowThreshold(false);
  }

  function changeFactTable(factTableId: string) {
    form.setValue("factTableId", factTableId);
    form.setValue(
      "userIdTypes",
      keepSupportedIdTypes(
        values.userIdTypes,
        getFactTableById(factTableId)?.userIdTypes ?? [],
      ),
    );
    form.setValue("rowFilters", []);
    // The threshold's column belongs to the old fact table, and keeping only
    // its comparison would quietly turn it into a row count.
    removeThreshold();
  }

  function changeExperiment(experimentId: string) {
    const experiment = loadedExperiments.find((e) => e.id === experimentId);
    // The phase and variations belong to the old experiment.
    form.setValue("experimentStep", {
      source: { type: "experimentExposure", experimentId },
    });
    form.setValue(
      "experimentUserIdTypes",
      keepSupportedIdTypes(
        values.experimentUserIdTypes,
        experiment
          ? getExperimentIdentifierTypes(
              experiment,
              getDatasourceById(experiment.datasource),
            )
          : [],
      ),
    );
  }

  async function save() {
    const body = {
      name: values.name.trim(),
      description: values.description,
      userIdTypes: getFormUserIdTypes(values),
      steps: [toStep(values)],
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
                <Flex direction="column" align="start" gap="1">
                  <Text weight="semibold">Defined by</Text>
                  <SegmentedControl
                    aria-label="Defined by"
                    value={values.sourceType}
                    setValue={(sourceType) =>
                      form.setValue("sourceType", sourceType)
                    }
                    options={[
                      { value: "factTable", label: "Fact table" },
                      { value: "experimentExposure", label: "Experiment" },
                    ]}
                  />
                  <Text color="text-mid">
                    {isExperiment
                      ? "Include every unit exposed to an experiment during one phase."
                      : "Include every unit with matching rows in a fact table."}
                  </Text>
                </Flex>
                {isNew && !isExperiment && (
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
                {isExperiment && (
                  <>
                    <ExperimentStepFields
                      step={values.experimentStep}
                      experiments={experimentChoices}
                      loading={experimentsLoading}
                      error={experimentsError}
                      onRetry={retryExperiments}
                      onExperimentChange={changeExperiment}
                      onChange={(step) => form.setValue("experimentStep", step)}
                    >
                      {noExperimentsMessage && (
                        <HelperText status="info">
                          {noExperimentsMessage}
                        </HelperText>
                      )}
                      {experimentIsMissing && (
                        <Callout status="warning">
                          This experiment was deleted or you don&apos;t have
                          access to it. Choose another experiment.
                        </Callout>
                      )}
                      {isNew && selectedDatasource && (
                        <Text color="text-mid">
                          Data Source: {selectedDatasource.name}
                        </Text>
                      )}
                    </ExperimentStepFields>
                    {selectedExperiment && (
                      <MultiSelectField
                        label="Identifier types"
                        value={values.experimentUserIdTypes}
                        options={experimentIdTypeOptions.map((t) => ({
                          label: t,
                          value: t,
                        }))}
                        onChange={(userIdTypes) =>
                          form.setValue("experimentUserIdTypes", userIdTypes)
                        }
                      />
                    )}
                  </>
                )}
                {!isExperiment && (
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
                )}
                {!isExperiment &&
                  !!values.datasource &&
                  !factTableOptions.length && (
                    <HelperText status="info">
                      {projects.length
                        ? "No fact tables on this Data Source are in every chosen Project."
                        : "No fact tables on this Data Source are in all Projects."}
                    </HelperText>
                  )}
                {!isExperiment && factTable && (
                  <>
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

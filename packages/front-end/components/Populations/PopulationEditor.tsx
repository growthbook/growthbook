import { useState } from "react";
import { useForm } from "react-hook-form";
import { Flex, Grid } from "@radix-ui/themes";
import { upperFirst } from "lodash";
import { populationEndpoints } from "shared/api-endpoints";
import {
  getPopulationProjectViolations,
  getPopulationRuleViolations,
} from "shared/populations";
import type { ApiPopulation } from "shared/validators";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import MultiSelectField from "@/ui/MultiSelectField";
import RadioGroup from "@/ui/RadioGroup";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import Field from "@/components/Forms/Field";
import PopulationPreview from "@/components/Populations/PopulationPreview";
import {
  POPULATION_SOURCE_LABELS,
  type PopulationFormValues,
  type PopulationSourceType,
  getSavedPopulationExperiment,
  keepSupportedIdTypes,
  toFormValues,
} from "@/components/Populations/populationUtils";
import {
  hasUnavailableAssignmentQuery,
  type CompletePopulationStep,
  type PopulationSourceContext,
  type PopulationSourceEditor,
} from "@/components/Populations/sources/populationSource";
import { useExperimentSource } from "@/components/Populations/sources/useExperimentSource";
import {
  useDefaultFactTableDatasourceId,
  useFactTableSource,
} from "@/components/Populations/sources/useFactTableSource";
import useDebouncedValue from "@/hooks/useDebouncedValue";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import useProjectOptions from "@/hooks/useProjectOptions";
import { hasAssignmentQueries } from "@/services/datasources";
import { useDefinitions } from "@/services/DefinitionsContext";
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

/** A definition the preview can run and Save can send. */
type RunnableDefinition = {
  datasource: string;
  userIdTypes: string[];
  steps: CompletePopulationStep[];
};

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
  } = useDefinitions();
  const restApiCall = useRestApiCall();
  const permissionsUtil = usePermissionsUtil();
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
    factTables.length > 0 || datasources.some(hasAssignmentQueries);

  const defaultDatasource = useDefaultFactTableDatasourceId(projects);
  const form = useForm<PopulationFormValues>({
    defaultValues: toFormValues(existing, {
      datasource: defaultDatasource,
      sourceType: defaultDatasource ? "factTable" : "experimentExposure",
    }),
  });
  const values = form.watch();
  const [showDescription, setShowDescription] = useState(!!values.description);

  const savedExperiment = getSavedPopulationExperiment(existing);
  const getSourceContext = (
    sourceType: PopulationSourceType,
  ): PopulationSourceContext => ({
    savedDatasourceId: existing?.datasource ?? null,
    projects,
    onSupportedIdTypesChange: (supportedIdTypes) =>
      form.setValue(
        `userIdTypes.${sourceType}`,
        keepSupportedIdTypes(values.userIdTypes[sourceType], supportedIdTypes),
      ),
  });
  const sourceEditors: Record<PopulationSourceType, PopulationSourceEditor> = {
    factTable: useFactTableSource({
      ...getSourceContext("factTable"),
      draft: values.sources.factTable,
      onChange: (draft) => form.setValue("sources.factTable", draft),
    }),
    experimentExposure: useExperimentSource({
      ...getSourceContext("experimentExposure"),
      step: values.sources.experimentExposure,
      onChange: (step) => form.setValue("sources.experimentExposure", step),
      userIdTypes: values.userIdTypes.experimentExposure,
      savedExperiment,
      enabled: values.sourceType === "experimentExposure",
    }),
  };
  const source = sourceEditors[values.sourceType];
  const { datasourceId, chosen: chosenSource } = source.state;
  const datasource = datasourceId ? getDatasourceById(datasourceId) : null;
  const supportedIdTypes = chosenSource?.supportedIdTypes ?? null;
  const assignmentQueryUnavailable =
    hasUnavailableAssignmentQuery(chosenSource);
  const userIdTypes =
    assignmentQueryUnavailable && savedExperiment
      ? savedExperiment.userIdTypes
      : values.userIdTypes[values.sourceType];

  // Keep saved identifier types the source no longer supports, so they show
  // up and can be removed.
  const idTypeOptions = [
    ...new Set([...(supportedIdTypes ?? []), ...userIdTypes]),
  ];
  // Only asked for once a source is chosen, since choosing one fills it in.
  const needsIdentifierType =
    supportedIdTypes !== null && userIdTypes.length === 0;
  const needsName = !values.name.trim();
  // Every listed Project allows it, so only an empty list can fail.
  const needsProjects =
    isNew && !permissionsUtil.canCreatePopulation({ projects });

  // Listed with the rule problems, but only block saving: the preview runs
  // the same query whatever the Projects.
  const projectProblems = getPopulationProjectViolations({
    population: {
      projects,
      steps: chosenSource ? [chosenSource.stepWithSource.step] : [],
    },
    previous: existing,
    datasource,
    factTables: chosenSource?.projectDependencies.factTables ?? [],
    experiments: chosenSource?.projectDependencies.experiments ?? [],
  });
  // The same rules the server enforces on save. They need a source and
  // identifier types to check against.
  const problems =
    chosenSource && datasource && !needsIdentifierType
      ? getPopulationRuleViolations(
          {
            userIdTypes,
            steps: [chosenSource.stepWithSource],
          },
          datasource,
        )
      : [];

  // The preview runs without a name; saving needs one.
  const runnableDefinition: RunnableDefinition | null =
    datasourceId &&
    chosenSource?.step &&
    !needsIdentifierType &&
    problems.length === 0
      ? {
          datasource: datasourceId,
          userIdTypes,
          steps: [chosenSource.step],
        }
      : null;
  const saveableDefinition =
    !needsName && !needsProjects && projectProblems.length === 0
      ? runnableDefinition
      : null;

  // Explains a disabled Save. Rule and Project problems are already listed
  // under Definition.
  const todo = [
    ...(needsName ? ["enter a name"] : []),
    ...(needsProjects ? ["choose at least one Project"] : []),
    ...source.state.todo,
    ...(needsIdentifierType ? ["select an identifier type"] : []),
  ];
  const todoMessage = todo.length
    ? upperFirst(
        new Intl.ListFormat("en", { type: "conjunction" }).format(todo),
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

  const liveDraft = runnableDefinition ?? {
    datasource: datasourceId ?? "",
    userIdTypes,
    steps: [],
  };
  const debouncedDraft = useDebouncedValue(
    JSON.stringify(liveDraft),
    liveDraft,
  );
  // Like the metric editor, an invalid draft disables the preview at once
  // instead of after the delay.
  const draft = runnableDefinition ? debouncedDraft : liveDraft;

  async function save(definition: RunnableDefinition) {
    const body = {
      name: values.name.trim(),
      description: values.description,
      userIdTypes: definition.userIdTypes,
      steps: definition.steps,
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
        { body: { ...body, datasource: definition.datasource, projects } },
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
          <Tooltip content={todoMessage} enabled={!!todoMessage}>
            {/* A disabled button gets no hover events, so the span triggers the tooltip. */}
            <span tabIndex={todoMessage ? 0 : undefined}>
              <Button
                onClick={
                  saveableDefinition
                    ? () => save(saveableDefinition)
                    : undefined
                }
                setError={setError}
                disabled={!saveableDefinition}
              >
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
                      needsProjects ? "Choose at least one Project." : undefined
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
                <RadioGroup
                  label="Source"
                  value={values.sourceType}
                  setValue={(value) => {
                    if (isPopulationSourceType(value)) {
                      form.setValue("sourceType", value);
                    }
                  }}
                  options={SOURCE_OPTIONS}
                />
                {source.sourceFields}
                {supportedIdTypes !== null && (
                  <MultiSelectField
                    label="Identifier types"
                    value={userIdTypes}
                    disabled={assignmentQueryUnavailable}
                    options={idTypeOptions.map((t) => ({
                      label: t,
                      value: t,
                    }))}
                    onChange={(selected) =>
                      form.setValue(
                        `userIdTypes.${values.sourceType}`,
                        selected,
                      )
                    }
                  />
                )}
                {source.conditionFields}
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
            <PopulationPreview
              population={draft}
              assignmentQueryUnavailable={assignmentQueryUnavailable}
            />
          </Frame>
        </Grid>
      )}
    </Flex>
  );
}

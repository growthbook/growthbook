import { useState } from "react";
import { Flex } from "@radix-ui/themes";
import { PiPlus } from "react-icons/pi";
import {
  getPopulationDependencyOptions,
  getRowFilterViolation,
} from "shared/populations";
import type { RowFilter } from "shared/types/fact-table";
import Button from "@/ui/Button";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import { Select, SelectItem } from "@/ui/Select";
import Text from "@/ui/Text";
import DataSourcePicker from "@/components/DataSourcePicker";
import { RowFilterInput } from "@/components/FactTables/RowFilterInput";
import ThresholdBasisRow from "@/components/FactTables/MetricEditor/typeFields/ThresholdBasisRow";
import {
  type FactTableSourceDraft,
  getEmptyFactTableSourceDraft,
  toFactTableStep,
  withSelected,
} from "@/components/Populations/populationUtils";
import type {
  PopulationSourceContext,
  PopulationSourceEditor,
  PopulationSourceState,
} from "@/components/Populations/sources/populationSource";
import useFullFactTable from "@/hooks/useFullFactTable";
import useOrgSettings from "@/hooks/useOrgSettings";
import { getNewExperimentDatasourceDefaults } from "@/services/datasources";
import { useDefinitions } from "@/services/DefinitionsContext";

function useFactTableDependencyOptions(projects: string[]) {
  const { datasources, factTables } = useDefinitions();
  return getPopulationDependencyOptions({ datasources, factTables, projects });
}

/**
 * The Data Source a new fact table Population starts on: the same default as
 * a new metric, else any with a usable fact table. Empty when there is none.
 */
export function useDefaultFactTableDatasourceId(projects: string[]): string {
  const { project } = useDefinitions();
  const settings = useOrgSettings();
  const { datasources } = useFactTableDependencyOptions(projects);
  return (
    getNewExperimentDatasourceDefaults({ datasources, settings, project })
      .datasource ||
    datasources[0]?.id ||
    ""
  );
}

export function useFactTableSource({
  draft,
  onChange,
  savedDatasourceId,
  projects,
  onSupportedIdTypesChange,
}: PopulationSourceContext & {
  draft: FactTableSourceDraft;
  onChange: (draft: FactTableSourceDraft) => void;
}): PopulationSourceEditor {
  const { getDatasourceById, getFactTableById } = useDefinitions();
  const dependencyOptions = useFactTableDependencyOptions(projects);
  const [showThreshold, setShowThreshold] = useState(!!draft.aggregateFilter);
  const { factTable } = useFullFactTable(draft.factTableId || null);

  // The definitions list leaves out archived fact tables, and changing
  // Projects can leave the selected sources out.
  const datasourceOptions = withSelected(
    dependencyOptions.datasources,
    getDatasourceById(draft.datasource),
  );
  const listedFactTable = getFactTableById(draft.factTableId);
  const factTableOptions = withSelected(
    dependencyOptions.factTables.filter(
      (ft) => ft.datasource === draft.datasource,
    ),
    listedFactTable,
  );

  const isFilterComplete = (filter: RowFilter) =>
    getRowFilterViolation(filter, factTable ?? undefined) === null;
  // An unfinished filter adds no SQL, so the query would ignore it.
  const hasUnfinishedFilters = !draft.rowFilters.every(isFilterComplete);
  // A saved filter deleted from the fact table still looks filled in, so the
  // cue says where to look.
  const hasUnfinishedSavedFilter = draft.rowFilters.some(
    (filter) => filter.operator === "saved_filter" && !isFilterComplete(filter),
  );
  // toFactTableStep drops a threshold with no comparison.
  const thresholdNeedsAmount = showThreshold && !draft.aggregateFilter.trim();

  function getState(): PopulationSourceState {
    if (!draft.datasource) {
      return {
        status: "unchosen",
        datasourceId: null,
        todo: ["select a Data Source"],
      };
    }
    if (!draft.factTableId) {
      return {
        status: "unchosen",
        datasourceId: draft.datasource,
        todo: ["select a fact table"],
      };
    }
    const step = toFactTableStep(draft);
    const chosen = {
      datasourceId: draft.datasource,
      stepWithSource: {
        type: "factTable" as const,
        step: { ...step, rowFilters: step.rowFilters.filter(isFilterComplete) },
        factTable,
      },
      projectDependencies: {
        factTables: listedFactTable ? [listedFactTable] : [],
        experiments: [],
      },
    };
    if (!factTable) {
      return {
        status: "unreadable",
        ...chosen,
        todo: ["select another fact table"],
      };
    }
    const readable = { ...chosen, supportedIdTypes: factTable.userIdTypes };
    const todo = [
      ...(hasUnfinishedFilters
        ? ["finish or remove unfinished row filters"]
        : []),
      ...(thresholdNeedsAmount ? ["enter a threshold amount"] : []),
    ];
    return todo.length
      ? { status: "unfinished", ...readable, todo }
      : { status: "complete", ...readable, step };
  }

  function changeDatasource(datasource: string) {
    onChange(getEmptyFactTableSourceDraft(datasource));
    setShowThreshold(false);
    onSupportedIdTypesChange([]);
  }

  function changeFactTable(factTableId: string) {
    // The filters and the threshold's column belong to the old fact table.
    onChange({
      ...getEmptyFactTableSourceDraft(draft.datasource),
      factTableId,
    });
    setShowThreshold(false);
    onSupportedIdTypesChange(getFactTableById(factTableId)?.userIdTypes ?? []);
  }

  function removeThreshold() {
    onChange({ ...draft, aggregateFilterColumn: "", aggregateFilter: "" });
    setShowThreshold(false);
  }

  const sourceFields = (
    <>
      {savedDatasourceId === null && (
        <Flex direction="column" align="start" gap="1">
          <Text weight="semibold">Data Source</Text>
          <DataSourcePicker
            value={draft.datasource}
            options={datasourceOptions}
            onChange={changeDatasource}
            confirmMessage={
              draft.factTableId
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
      <Select
        label="Fact table"
        placeholder="Select a fact table"
        value={draft.factTableId}
        setValue={changeFactTable}
      >
        {factTableOptions.map((ft) => (
          <SelectItem key={ft.id} value={ft.id}>
            {ft.archived ? `${ft.name} (archived)` : ft.name}
          </SelectItem>
        ))}
      </Select>
      {!!draft.datasource && !factTableOptions.length && (
        <HelperText status="info">
          {projects.length
            ? "No fact tables on this Data Source are in every chosen Project."
            : "No fact tables on this Data Source are in all Projects."}
        </HelperText>
      )}
    </>
  );

  const conditionFields = factTable && (
    <>
      <RowFilterInput
        factTable={factTable}
        value={draft.rowFilters}
        setValue={(rowFilters) => onChange({ ...draft, rowFilters })}
      />
      {hasUnfinishedFilters && (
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
                aggregateFilterColumn: draft.aggregateFilterColumn,
                aggregateFilter: draft.aggregateFilter,
              }}
              onChange={(threshold) =>
                onChange({
                  ...draft,
                  aggregateFilterColumn: threshold.aggregateFilterColumn ?? "",
                  aggregateFilter: threshold.aggregateFilter ?? "",
                })
              }
              factTable={factTable}
            />
            <Link size="sm" mb="2" onClick={removeThreshold}>
              Remove
            </Link>
          </Flex>
          {thresholdNeedsAmount && (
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
  );

  return { state: getState(), sourceFields, conditionFields };
}

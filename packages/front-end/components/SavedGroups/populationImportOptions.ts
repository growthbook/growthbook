import { MAX_FACT_TABLE_IDS } from "shared/constants";
import {
  getPopulationFactTableIds,
  PopulationRuleExperiment,
  PopulationRuleFactTable,
} from "shared/populations";
import {
  getWarehouseImportMemberLimit,
  isWarehouseImportSupported,
  checkWarehouseImportPopulation,
  getDefaultImportDateRange,
} from "shared/saved-group-warehouse-imports";
import {
  getDataSourceUserIdTypesForAttribute,
  isDefined,
  isResourceAvailableTo,
} from "shared/util";
import type { DataSourceInterfaceWithParams } from "shared/types/datasource";
import type {
  ExplorationDateRange,
  PopulationInterface,
} from "shared/validators";

type ImportPopulation = Pick<
  PopulationInterface,
  "id" | "name" | "datasource" | "userIdTypes" | "steps" | "projects"
>;
type ImportDatasource = Pick<
  DataSourceInterfaceWithParams,
  "id" | "type" | "settings" | "properties" | "projects"
>;
type GetFactTable = (id: string) => PopulationRuleFactTable | null;

/** A Population that may fill the group, with its Data Source. */
export type PopulationImportCandidate = {
  population: ImportPopulation;
  datasource: ImportDatasource;
};

export type PopulationImportOption = {
  population: ImportPopulation;
  /** The identifier types it can be imported by, in its own order. */
  units: string[];
  defaultDateRange: ExplorationDateRange;
  memberLimit: number;
};

/**
 * The Populations worth checking in full: in every Project the group is in,
 * on a Data Source the user can query and import from, with an identifier
 * type linked to the attribute. These checks need no Fact Tables.
 */
export function getPopulationImportCandidates({
  populations,
  groupProjects,
  getDatasourceById,
  canQuery,
  attributeKey,
}: {
  populations: ImportPopulation[];
  groupProjects: string[];
  getDatasourceById: (id: string) => ImportDatasource | null;
  canQuery: (datasource: ImportDatasource) => boolean;
  attributeKey: string;
}): PopulationImportCandidate[] {
  const candidates: PopulationImportCandidate[] = [];
  for (const population of populations) {
    if (!isResourceAvailableTo(population, { projects: groupProjects })) {
      continue;
    }
    const datasource = getDatasourceById(population.datasource);
    // Deleted, or in a project the user can't see
    if (!datasource || !canQuery(datasource)) continue;
    if (!isWarehouseImportSupported(datasource.type, datasource.properties)) {
      continue;
    }
    const linked = getDataSourceUserIdTypesForAttribute(
      datasource,
      attributeKey,
    );
    if (!population.userIdTypes.some((unit) => linked.includes(unit))) {
      continue;
    }
    candidates.push({ population, datasource });
  }
  return candidates;
}

/**
 * The Fact Tables to fetch in full for these candidates. The definitions
 * leave out JSON sub-fields' types, so a filter on one looks invalid there.
 * Only candidates the definitions reject can gain from a full table, so the
 * endpoint's limit goes to them. Tables missing from the definitions were
 * deleted or can't be read, so fetching them can't help.
 */
export function getFactTableIdsToFetch({
  candidates,
  attributeKey,
  getFactTableById,
  experiments,
}: {
  candidates: PopulationImportCandidate[];
  attributeKey: string;
  getFactTableById: GetFactTable;
  experiments: PopulationRuleExperiment[];
}): string[] {
  const rejected = candidates.filter(
    ({ population, datasource }) =>
      !getPopulationImportUnits({
        population,
        datasource,
        attributeKey,
        getFactTableById,
        experiments,
      }).length,
  );
  const ids = new Set(
    rejected.flatMap((c) => getPopulationFactTableIds(c.population.steps)),
  );
  return [...ids]
    .filter((id) => getFactTableById(id))
    .slice(0, MAX_FACT_TABLE_IDS);
}

/** The identifier types a Population can be imported by, as the server decides. */
function getPopulationImportUnits({
  population,
  datasource,
  attributeKey,
  getFactTableById,
  experiments,
}: {
  population: Pick<
    ImportPopulation,
    "id" | "datasource" | "userIdTypes" | "steps"
  >;
  datasource: Pick<ImportDatasource, "id" | "type" | "settings" | "properties">;
  attributeKey: string;
  getFactTableById: GetFactTable;
  /** Those the user can read. */
  experiments: PopulationRuleExperiment[];
}): string[] {
  const factTables = getPopulationFactTableIds(population.steps)
    .map(getFactTableById)
    .filter(isDefined);
  return population.userIdTypes.filter(
    (unit) =>
      checkWarehouseImportPopulation({
        population,
        unit,
        datasource,
        attributeKey,
        factTables,
        experiments,
      }).ok,
  );
}

/** The candidates the server would import into the group. */
export function getPopulationImportOptions({
  candidates,
  attributeKey,
  getFactTableById,
  experiments,
  now,
}: {
  candidates: PopulationImportCandidate[];
  attributeKey: string;
  getFactTableById: GetFactTable;
  experiments: PopulationRuleExperiment[];
  /** Where a still-running experiment's default date range ends. */
  now: Date;
}): PopulationImportOption[] {
  const options: PopulationImportOption[] = [];
  for (const { population, datasource } of candidates) {
    const units = getPopulationImportUnits({
      population,
      datasource,
      attributeKey,
      getFactTableById,
      experiments,
    });
    if (!units.length) continue;
    options.push({
      population,
      units,
      defaultDateRange: getDefaultImportDateRange(
        { userIdTypes: units, steps: population.steps },
        { datasource, experiments },
        now,
      ),
      memberLimit: getWarehouseImportMemberLimit(datasource.properties),
    });
  }
  return options;
}

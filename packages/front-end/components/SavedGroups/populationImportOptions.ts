import { MAX_FACT_TABLE_IDS } from "shared/constants";
import {
  getPopulationFactTableIds,
  PopulationRuleFactTable,
} from "shared/populations";
import {
  getWarehouseImportMemberLimit,
  resolveWarehouseImportPopulation,
} from "shared/saved-group-warehouse-imports";
import { isDefined } from "shared/util";
import type { DataSourceInterfaceWithParams } from "shared/types/datasource";
import type { PopulationInterface } from "shared/validators";

type ImportPopulation = Pick<
  PopulationInterface,
  "id" | "name" | "datasource" | "userIdTypes" | "steps"
>;
type ImportDatasource = Pick<
  DataSourceInterfaceWithParams,
  "id" | "type" | "settings" | "properties" | "projects"
>;
type GetFactTable = (id: string) => PopulationRuleFactTable | null;

export type PopulationImportOption = {
  population: ImportPopulation;
  /** The identifier types it can be imported by, in its own order. */
  units: string[];
  memberLimit: number;
};

/**
 * The identifier types a Population can be imported by, as the server
 * decides. Broken says its definition no longer holds for a unit that's
 * otherwise importable (a Saved Filter or Fact Table it uses can be deleted
 * after it's saved).
 */
export function getPopulationImportUnits({
  population,
  datasource,
  attributeKey,
  getFactTableById,
}: {
  population: Pick<
    ImportPopulation,
    "id" | "datasource" | "userIdTypes" | "steps"
  >;
  datasource: Pick<ImportDatasource, "id" | "type" | "settings" | "properties">;
  attributeKey: string;
  getFactTableById: GetFactTable;
}): { units: string[]; broken: boolean } {
  const factTables = getPopulationFactTableIds(population.steps)
    .map(getFactTableById)
    .filter(isDefined);
  const results = population.userIdTypes.map((unit) => ({
    unit,
    resolved: resolveWarehouseImportPopulation({
      population,
      unit,
      datasource,
      attributeKey,
      factTables,
    }),
  }));
  const units = results.filter((r) => r.resolved.ok).map((r) => r.unit);
  const broken =
    !units.length &&
    results.some((r) => !r.resolved.ok && r.resolved.reason === "definition");
  return { units, broken };
}

/**
 * The Populations the server would import into the group. Also returns the
 * Populations whose definitions no longer hold, so they can be checked again
 * with fuller Fact Tables.
 */
export function getPopulationImportOptions({
  populations,
  getDatasourceById,
  canQuery,
  attributeKey,
  getFactTableById,
}: {
  populations: ImportPopulation[];
  getDatasourceById: (id: string) => ImportDatasource | null;
  canQuery: (datasource: ImportDatasource) => boolean;
  attributeKey: string;
  getFactTableById: GetFactTable;
}): { options: PopulationImportOption[]; broken: ImportPopulation[] } {
  const broken: ImportPopulation[] = [];
  const options: PopulationImportOption[] = [];

  for (const population of populations) {
    const datasource = getDatasourceById(population.datasource);
    // Deleted, or in a project the user can't see
    if (!datasource || !canQuery(datasource)) continue;
    const { units, broken: isBroken } = getPopulationImportUnits({
      population,
      datasource,
      attributeKey,
      getFactTableById,
    });
    if (isBroken) broken.push(population);
    if (!units.length) continue;
    options.push({
      population,
      units,
      memberLimit: getWarehouseImportMemberLimit(datasource.properties),
    });
  }

  return { options, broken };
}

/**
 * The Fact Tables to check broken Populations against again, in full. The
 * definitions leave out JSON sub-fields' types, so a filter on one looks
 * invalid there. Tables missing from the definitions were deleted or can't be
 * read, so fetching them can't help.
 */
export function getFactTableIdsToRecheck(
  broken: ImportPopulation[],
  getFactTableById: GetFactTable,
): string[] {
  const ids = new Set(
    broken.flatMap((p) => p.steps.map((step) => step.source.factTableId)),
  );
  return [...ids]
    .filter((id) => getFactTableById(id))
    .slice(0, MAX_FACT_TABLE_IDS);
}

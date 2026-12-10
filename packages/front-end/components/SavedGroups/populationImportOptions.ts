import { MAX_FACT_TABLE_IDS } from "shared/constants";
import { resolveSavedPopulation } from "shared/enterprise";
import {
  getPopulationRuleViolations,
  PopulationRuleFactTable,
} from "shared/populations";
import {
  getDataSourceUserIdTypesForAttribute,
  getWarehouseImportMemberLimit,
  isWarehouseImportSupported,
} from "shared/util";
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

/**
 * Why a Population can't fill the group. These are the checks
 * startWarehouseImport runs, in the order the picker applies them.
 */
export type PopulationImportExclusion =
  | "unsupported"
  | "permission"
  | "link"
  | "broken";

/** The Populations left out of the picker, counted by why. */
export type HiddenPopulations = {
  counts: Record<Exclude<PopulationImportExclusion, "broken">, number>;
  /** Their definitions no longer hold. Named, so each can be fixed. */
  broken: ImportPopulation[];
};

export type PopulationImportOption = {
  population: ImportPopulation;
  /** The identifier types it can be imported by, in its own order. */
  units: string[];
  memberLimit: number;
};

/**
 * The identifier types a Population can be imported by: those linked to the
 * group's attribute on its Data Source, for which its definition still holds
 * (a Saved Filter or Fact Table it uses can be deleted after it's saved).
 * When none fit, says which check left them all out.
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
  datasource: Pick<ImportDatasource, "id" | "type" | "settings">;
  attributeKey: string;
  getFactTableById: GetFactTable;
}): { units: string[]; excluded: "link" | "broken" | null } {
  const linked = getDataSourceUserIdTypesForAttribute(datasource, attributeKey);
  const linkedUnits = population.userIdTypes.filter((u) => linked.includes(u));
  if (!linkedUnits.length) return { units: [], excluded: "link" };

  const units = linkedUnits.filter((unit) => {
    const resolved = resolveSavedPopulation({
      population: { populationId: population.id, unit },
      savedPopulation: population,
      datasource: population.datasource,
    });
    if (!resolved.ok) return false;
    const factTable = getFactTableById(resolved.population.source.factTableId);
    return !getPopulationRuleViolations({
      datasource: datasource.id,
      userIdTypes: [unit],
      steps: [resolved.population],
      factTables: factTable ? [factTable] : [],
    }).length;
  });
  return { units, excluded: units.length ? null : "broken" };
}

/** The Populations the server would import into the group, and why the rest are left out. */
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
}): { options: PopulationImportOption[]; hidden: HiddenPopulations } {
  const hidden: HiddenPopulations = {
    counts: { unsupported: 0, permission: 0, link: 0 },
    broken: [],
  };
  const options: PopulationImportOption[] = [];

  for (const population of populations) {
    const datasource = getDatasourceById(population.datasource);
    // Deleted, or in a project the user can't see
    if (!datasource) continue;
    if (!isWarehouseImportSupported(datasource.type, datasource.properties)) {
      hidden.counts.unsupported++;
      continue;
    }
    if (!canQuery(datasource)) {
      hidden.counts.permission++;
      continue;
    }
    const { units, excluded } = getPopulationImportUnits({
      population,
      datasource,
      attributeKey,
      getFactTableById,
    });
    if (excluded === "link") hidden.counts.link++;
    else if (excluded === "broken") hidden.broken.push(population);
    else {
      options.push({
        population,
        units,
        memberLimit: getWarehouseImportMemberLimit(datasource.properties),
      });
    }
  }

  return { options, hidden };
}

export function countHiddenPopulations({
  counts,
  broken,
}: HiddenPopulations): number {
  return counts.unsupported + counts.permission + counts.link + broken.length;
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

import { resolveSavedPopulation } from "shared/enterprise";
import {
  getPopulationRuleViolations,
  PopulationRuleFactTable,
} from "shared/populations";
import { getDataSourceUserIdTypesForAttribute } from "shared/util";
import type { DataSourceInterface } from "shared/types/datasource";
import type { PopulationInterface } from "shared/validators";

/**
 * The identifier types a Population can be imported into a remote Saved Group
 * by, with the checks startWarehouseImport runs: the type is linked to the
 * group's attribute, and the Population's definition still holds for it (a
 * Saved Filter or Fact Table it uses can be deleted after it's saved). When
 * none fit, says which check left them all out.
 */
export function getPopulationImportUnits({
  population,
  datasource,
  attributeKey,
  getFactTableById,
}: {
  population: Pick<
    PopulationInterface,
    "id" | "datasource" | "userIdTypes" | "steps"
  >;
  datasource: Pick<DataSourceInterface, "id" | "type" | "settings">;
  attributeKey: string;
  getFactTableById: (id: string) => PopulationRuleFactTable | null;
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

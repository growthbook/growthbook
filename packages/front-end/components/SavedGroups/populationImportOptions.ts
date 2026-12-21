import {
  getWarehouseImportMemberLimit,
  isWarehouseImportSupported,
  checkWarehouseImportPopulation,
} from "shared/saved-group-warehouse-imports";
import {
  getDataSourceUserIdTypesForAttribute,
  isResourceAvailableTo,
} from "shared/util";
import type { DataSourceInterfaceWithParams } from "shared/types/datasource";
import type { PopulationInterface, PopulationStep } from "shared/validators";
import type { AttachPopulationStepSources } from "@/hooks/usePopulationStepSources";

type ImportPopulation = Pick<
  PopulationInterface,
  "id" | "name" | "datasource" | "userIdTypes" | "steps" | "projects"
>;
type ImportDatasource = Pick<
  DataSourceInterfaceWithParams,
  "id" | "type" | "settings" | "properties" | "projects"
>;

/** A Population that may fill the group, with its Data Source. */
export type PopulationImportCandidate = {
  population: ImportPopulation;
  datasource: ImportDatasource;
};

export type PopulationImportOption = {
  population: ImportPopulation;
  /** The identifier types it can be imported by, in its own order. */
  units: string[];
  memberLimit: number;
};

/**
 * The Populations worth checking in full: in every Project the group is in,
 * on a Data Source the user can query and import from, with an identifier
 * type linked to the attribute. These checks need none of their dependencies.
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
 * The steps of the candidates rejected with these sources. Only they can gain
 * from sources loaded in full.
 */
export function getRejectedCandidateSteps({
  candidates,
  attributeKey,
  attachSources,
}: {
  candidates: PopulationImportCandidate[];
  attributeKey: string;
  attachSources: AttachPopulationStepSources;
}): PopulationStep[] {
  return candidates
    .filter(
      (candidate) =>
        !getImportableUnits({ candidate, attributeKey, attachSources }).length,
    )
    .flatMap(({ population }) => population.steps);
}

/** The identifier types a Population can be imported by, as the server decides. */
function getImportableUnits({
  candidate: { population, datasource },
  attributeKey,
  attachSources,
}: {
  candidate: PopulationImportCandidate;
  attributeKey: string;
  attachSources: AttachPopulationStepSources;
}): string[] {
  const steps = attachSources(population.steps);
  return population.userIdTypes.filter(
    (unit) =>
      checkWarehouseImportPopulation({
        population: { ...population, steps },
        unit,
        datasource,
        attributeKey,
      }).ok,
  );
}

/** The candidates the server would import into the group. */
export function getPopulationImportOptions({
  candidates,
  attributeKey,
  attachSources,
}: {
  candidates: PopulationImportCandidate[];
  attributeKey: string;
  attachSources: AttachPopulationStepSources;
}): PopulationImportOption[] {
  const options: PopulationImportOption[] = [];
  for (const candidate of candidates) {
    const units = getImportableUnits({
      candidate,
      attributeKey,
      attachSources,
    });
    if (!units.length) continue;
    options.push({
      population: candidate.population,
      units,
      memberLimit: getWarehouseImportMemberLimit(
        candidate.datasource.properties,
      ),
    });
  }
  return options;
}

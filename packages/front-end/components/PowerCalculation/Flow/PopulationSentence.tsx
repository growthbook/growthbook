import { PowerCalculationPopulation } from "shared/types/power-calculation";
import {
  getSinglePopulationStep,
  hasPopulationSourceType,
} from "shared/populations";
import { getRowFilterDescription } from "@/components/FactTables/rowFilterUtils";
import { usePopulations } from "@/hooks/usePopulations";
import { useDefinitions } from "@/services/DefinitionsContext";
import Text from "@/ui/Text";

export type PopulationInfo = {
  name: string;
  filterCount: number;
  description: string;
};

export function usePopulationInfo(
  population: PowerCalculationPopulation,
  datasourceId: string | undefined,
): PopulationInfo {
  const { getFactTableById, getDatasourceById } = useDefinitions();
  // Only fetched when the calculation uses a saved Population.
  const { populations } = usePopulations(undefined, {
    enabled: population.type === "population",
  });

  switch (population.type) {
    case "manual":
      return {
        name: "Manual entry",
        filterCount: 0,
        description: "Values entered by hand",
      };
    case "factTable": {
      const factTable = getFactTableById(population.factTableId);
      const filters = population.rowFilters
        .map((rf) => getRowFilterDescription(rf, factTable))
        .join(" and ");
      return {
        name: factTable?.name ?? population.factTableId,
        filterCount: population.rowFilters.length,
        description: `Users in ${factTable?.name ?? population.factTableId}${
          filters ? ` where ${filters}` : ""
        }`,
      };
    }
    case "exposureQuery": {
      const query = getDatasourceById(
        datasourceId ?? "",
      )?.settings?.queries?.exposure?.find(
        (q) => q.id === population.exposureQueryId,
      );
      const queryName = query?.name ?? population.exposureQueryId;
      return {
        name: population.trackingKey ?? query?.name ?? "Assignment query",
        filterCount: 0,
        description: population.trackingKey
          ? `Users assigned to experiment ${population.trackingKey} through ${queryName}`
          : `Users assigned to any experiment through ${queryName}`,
      };
    }
    case "population": {
      const saved = populations.find((p) => p.id === population.populationId);
      // Only a Fact Table step can be a calculation's population; one from
      // an experiment's exposures is described by the Population's name alone.
      const single = saved ? getSinglePopulationStep(saved) : null;
      const step =
        single && hasPopulationSourceType(single, "factTable") ? single : null;
      const factTable = step ? getFactTableById(step.source.factTableId) : null;
      const filters = (step?.rowFilters ?? [])
        .map((rf) => getRowFilterDescription(rf, factTable))
        .join(" and ");
      return {
        name: saved?.name ?? "Population",
        filterCount: step?.rowFilters.length ?? 0,
        description: saved
          ? `Users in the ${saved.name} Population${
              factTable
                ? ` (${factTable.name}${filters ? ` where ${filters}` : ""})`
                : ""
            }`
          : "Users in a saved Population",
      };
    }
  }
}

export default function PopulationSentence({
  population,
  datasourceId,
}: {
  population: PowerCalculationPopulation;
  datasourceId: string | undefined;
}) {
  const { description } = usePopulationInfo(population, datasourceId);
  return (
    <Text color="text-high">
      {description}, by{" "}
      {"userIdType" in population ? population.userIdType : "user"}
    </Text>
  );
}

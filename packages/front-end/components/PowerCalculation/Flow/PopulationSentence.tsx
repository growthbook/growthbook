import { PowerCalculationPopulation } from "shared/types/power-calculation";
import { getSinglePopulationStep } from "shared/populations";
import { getRowFilterDescription } from "@/components/FactTables/rowFilterUtils";
import { usePopulations } from "@/hooks/usePopulations";
import { useDefinitions } from "@/services/DefinitionsContext";
import Text from "@/ui/Text";

// One sentence saying whose traffic a calculation is measured on.
export function usePopulationDescription(
  population: PowerCalculationPopulation,
  datasourceId: string | undefined,
): string {
  const { getFactTableById, getDatasourceById } = useDefinitions();
  // Only fetched when the calculation uses a saved Population.
  const { populations } = usePopulations(undefined, {
    enabled: population.type === "population",
  });

  switch (population.type) {
    case "manual":
      return "Values entered by hand";
    case "factTable": {
      const factTable = getFactTableById(population.factTableId);
      const filters = population.rowFilters
        .map((rf) => getRowFilterDescription(rf, factTable))
        .join(" and ");
      return `Users in ${factTable?.name ?? population.factTableId}${
        filters ? ` where ${filters}` : ""
      }`;
    }
    case "exposureQuery": {
      const query = getDatasourceById(
        datasourceId ?? "",
      )?.settings?.queries?.exposure?.find(
        (q) => q.id === population.exposureQueryId,
      );
      const name = query?.name ?? population.exposureQueryId;
      return population.trackingKey
        ? `Users assigned to experiment ${population.trackingKey} through ${name}`
        : `Users assigned to any experiment through ${name}`;
    }
    case "population": {
      const saved = populations.find((p) => p.id === population.populationId);
      if (!saved) return "Users in a saved Population";
      const step = getSinglePopulationStep(saved);
      const factTable = step ? getFactTableById(step.source.factTableId) : null;
      const filters = (step?.rowFilters ?? [])
        .map((rf) => getRowFilterDescription(rf, factTable))
        .join(" and ");
      return `Users in the ${saved.name} Population${
        factTable
          ? ` (${factTable.name}${filters ? ` where ${filters}` : ""})`
          : ""
      }`;
    }
  }
}

// A short name for where the users come from, and how many row filters
// narrow it.
export function usePopulationSource(
  population: PowerCalculationPopulation,
  datasourceId: string | undefined,
): { name: string; filterCount: number } {
  const { getFactTableById, getDatasourceById } = useDefinitions();
  const { populations } = usePopulations(undefined, {
    enabled: population.type === "population",
  });

  switch (population.type) {
    case "manual":
      return { name: "Manual entry", filterCount: 0 };
    case "factTable":
      return {
        name:
          getFactTableById(population.factTableId)?.name ??
          population.factTableId,
        filterCount: population.rowFilters.length,
      };
    case "exposureQuery": {
      const query = getDatasourceById(
        datasourceId ?? "",
      )?.settings?.queries?.exposure?.find(
        (q) => q.id === population.exposureQueryId,
      );
      return {
        name: population.trackingKey ?? query?.name ?? "Assignment query",
        filterCount: 0,
      };
    }
    case "population": {
      const saved = populations.find((p) => p.id === population.populationId);
      const step = saved ? getSinglePopulationStep(saved) : null;
      return {
        name: saved?.name ?? "Population",
        filterCount: step?.rowFilters.length ?? 0,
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
  const description = usePopulationDescription(population, datasourceId);
  return (
    <Text color="text-high">
      {description}, by{" "}
      {"userIdType" in population ? population.userIdType : "user"}
    </Text>
  );
}

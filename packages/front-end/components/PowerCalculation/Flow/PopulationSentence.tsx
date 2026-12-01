import { PowerCalculationPopulation } from "shared/types/power-calculation";
import { getRowFilterDescription } from "@/components/FactTables/rowFilterUtils";
import { useDefinitions } from "@/services/DefinitionsContext";
import Text from "@/ui/Text";

// One sentence saying whose traffic a calculation is measured on.
export function usePopulationDescription(
  population: PowerCalculationPopulation,
  datasourceId: string | undefined,
): string {
  const { getFactTableById, getDatasourceById } = useDefinitions();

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
    case "population":
      return "Users in a saved Population";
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

import { Box } from "@radix-ui/themes";
import { PiMagnifyingGlass } from "react-icons/pi";
import { DimensionInterface } from "shared/types/dimension";
import EmptyStateMessage from "@/components/EmptyStateMessage";
import { getDimensionDisplayName } from "@/components/Dimensions/DimensionChooser";
import resultsTableStyles from "@/components/Experiment/ResultsTable.module.scss";

export default function FindingsEmptyState({
  dimensionIds,
  dimensions,
}: {
  dimensionIds: string[];
  dimensions: DimensionInterface[];
}) {
  const resolve = (id: string) => dimensions.find((d) => d.id === id)?.name;
  const names = dimensionIds
    .map((id) => getDimensionDisplayName(id, resolve))
    .filter((name) => name && name !== "None");

  // Carded like the tables it stands in for, so the view keeps its shape
  // whether or not the run found anything.
  return (
    <Box className={resultsTableStyles.sectionCard} py="7" px="4">
      <EmptyStateMessage
        icon={<PiMagnifyingGlass />}
        title="No findings"
        description={
          <>
            No dimension value differs enough from the overall result on any
            metric.
            {names.length > 0 ? (
              <>
                <br />
                Dimensions checked: {names.join(", ")}
              </>
            ) : null}
          </>
        }
      />
    </Box>
  );
}

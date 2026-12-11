import { Box } from "@radix-ui/themes";
import { PiMagnifyingGlass } from "react-icons/pi";
import { DimensionInterface } from "shared/types/dimension";
import EmptyStateMessage from "@/components/EmptyStateMessage";
import { getDimensionDisplayName } from "@/components/Dimensions/DimensionChooser";
import resultsTableStyles from "@/components/Experiment/ResultsTable.module.scss";

export default function FindingsEmptyState({
  ran,
  dimensionIds,
  dimensions,
}: {
  ran: boolean;
  dimensionIds: string[];
  dimensions: DimensionInterface[];
}) {
  const resolve = (id: string) => dimensions.find((d) => d.id === id)?.name;
  const names = dimensionIds
    .map((id) => getDimensionDisplayName(id, resolve))
    .filter((name) => name && name !== "None");

  const notChecked = !ran || names.length === 0;

  // Carded like the tables it stands in for, so the view keeps its shape
  // whether or not the run found anything.
  return (
    <Box className={resultsTableStyles.sectionCard} py="7" px="4">
      <EmptyStateMessage
        icon={<PiMagnifyingGlass />}
        title={notChecked ? "No dimensions checked yet" : "No findings"}
        description={
          notChecked ? (
            "Findings appear once an update checks this experiment's pre-computed dimensions."
          ) : (
            <>
              No dimension value differs enough from the overall result on any
              metric.
              <br />
              Dimensions checked: {names.join(", ")}
            </>
          )
        }
      />
    </Box>
  );
}

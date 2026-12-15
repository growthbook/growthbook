import { Box } from "@radix-ui/themes";
import { PiMagnifyingGlass } from "react-icons/pi";
import EmptyStateMessage from "@/components/EmptyStateMessage";
import resultsTableStyles from "@/components/Experiment/ResultsTable.module.scss";

export default function FindingsEmptyState({ ran }: { ran: boolean }) {
  // Carded like the tables it stands in for, so the view keeps its shape
  // whether or not the run found anything.
  return (
    <Box className={resultsTableStyles.sectionCard} py="7" px="4">
      <EmptyStateMessage
        icon={<PiMagnifyingGlass />}
        title={ran ? "No findings" : "No dimensions checked yet"}
        description={
          ran
            ? "Findings show dimension values whose results differ meaningfully from the overall result."
            : "Findings appear once an update checks this experiment's pre-computed dimensions."
        }
      />
    </Box>
  );
}

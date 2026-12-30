import { Box } from "@radix-ui/themes";
import Checkbox from "@/ui/Checkbox";
import Heading from "@/ui/Heading";
import track from "@/services/track";

export default function FindingsViewOptions({
  showAllValues,
  setShowAllValues,
}: {
  showAllValues: boolean;
  setShowAllValues?: (show: boolean) => void;
}) {
  if (!setShowAllValues) return null;

  return (
    <Box mb="4">
      <Heading as="h4" size="xs" mb="2">
        Display
      </Heading>
      <Checkbox
        label="Show all values"
        description="Lists every value checked, not only the findings."
        value={showAllValues}
        setValue={(show) => {
          track("Experiment Results: toggle findings show all values", {
            showAllValues: show,
          });
          setShowAllValues(show);
        }}
      />
    </Box>
  );
}

import { useCallback } from "react";
import { useExperimentEdits } from "@/components/Experiment/TabbedPage/ExperimentEdits";

// The analysis reads the saved experiment, so staged edits are saved before it runs.
export default function useSaveEditsThen() {
  const edits = useExperimentEdits();
  return useCallback(
    async <T>(action: () => Promise<T>): Promise<T> => {
      if (edits?.dirty) {
        const refusal = await edits.saveAll();
        if (refusal) throw new Error(refusal.message);
      }
      return action();
    },
    [edits],
  );
}

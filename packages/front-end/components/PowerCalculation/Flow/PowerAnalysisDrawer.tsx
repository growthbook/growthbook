import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import Drawer from "@/ui/Drawer";
import PowerAnalysisFlow from "./PowerAnalysisFlow";

export default function PowerAnalysisDrawer({
  experiment,
  editable,
  mutateExperiment,
  close,
}: {
  experiment: ExperimentInterfaceStringDates;
  editable: boolean;
  mutateExperiment: () => void;
  close: () => void;
}) {
  return (
    <Drawer.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      side="right"
      size="xl"
      trackingEventModalType="power-analysis"
      trackingEventModalSource="experiment-analysis-plan"
    >
      <PowerAnalysisFlow
        experiment={experiment}
        editable={editable}
        mutateExperiment={mutateExperiment}
        close={close}
      />
    </Drawer.Root>
  );
}

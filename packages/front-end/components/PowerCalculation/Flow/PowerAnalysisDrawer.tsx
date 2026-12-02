import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import Drawer from "@/ui/Drawer";
import PowerAnalysisFlow from "./PowerAnalysisFlow";

// The flow's container on the experiment page: a wide drawer from the right,
// so the experiment stays in view behind it.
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
      // A stray click on the page must not close a calculation in progress.
      dismissible={false}
      trackingEventModalType="power-analysis"
      trackingEventModalSource="experiment-analysis-plan"
    >
      <Drawer.Header>
        <Drawer.Title>Power Analysis</Drawer.Title>
      </Drawer.Header>
      <Drawer.Description>for {experiment.name}</Drawer.Description>
      <PowerAnalysisFlow
        experiment={experiment}
        editable={editable}
        mutateExperiment={mutateExperiment}
        close={close}
      />
    </Drawer.Root>
  );
}

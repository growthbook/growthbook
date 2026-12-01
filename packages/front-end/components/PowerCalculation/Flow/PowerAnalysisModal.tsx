import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import Modal from "@/ui/Modal";
import PowerAnalysisFlow from "./PowerAnalysisFlow";

// The flow's container on the experiment page.
export default function PowerAnalysisModal({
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
    <Modal.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      size="max"
      trackingEventModalType="power-analysis"
      trackingEventModalSource="experiment-analysis-plan"
    >
      <Modal.Header>
        <Modal.Title>Power Analysis</Modal.Title>
      </Modal.Header>
      <Modal.Description>for {experiment.name}</Modal.Description>
      <PowerAnalysisFlow
        experiment={experiment}
        editable={editable}
        mutateExperiment={mutateExperiment}
        close={close}
      />
    </Modal.Root>
  );
}

import { useState } from "react";
import { Flex } from "@radix-ui/themes";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import LoadingSpinner from "@/components/LoadingSpinner";
import usePowerCalculation from "@/hooks/usePowerCalculation";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Drawer from "@/ui/Drawer";
import PowerInputs from "./PowerInputs";
import PowerPopulationSetup from "./PowerPopulationSetup";
import PowerResult from "./PowerResult";
import PowerRunning from "./PowerRunning";

type View = "result" | "setup" | "inputs";

/**
 * The steps of a Power Calculation for one experiment: set up the population,
 * wait for the queries, then read and tune the result. Which step shows
 * follows from the stored calculation; the only local state is a detour the
 * user asked for. Renders drawer sections, so it must sit inside a Drawer.Root.
 */
export default function PowerAnalysisFlow({
  experiment,
  editable,
  mutateExperiment,
  close,
}: {
  experiment: ExperimentInterfaceStringDates;
  // False once the experiment has started, or without permission to edit it.
  editable: boolean;
  mutateExperiment: () => void;
  close: () => void;
}) {
  const {
    loading,
    error,
    powerCalculation: calc,
    syncStatus,
    mutate,
    create,
    update,
    refresh,
    cancel,
  } = usePowerCalculation(experiment.id);
  const [view, setView] = useState<View>("result");
  const [actionError, setActionError] = useState<string | null>(null);

  if (loading) {
    return (
      <Drawer.Body>
        <Flex justify="center" py="9">
          <LoadingSpinner />
        </Flex>
      </Drawer.Body>
    );
  }

  if (error) {
    return (
      <>
        <Drawer.Body>
          <Callout status="error">{error.message}</Callout>
        </Drawer.Body>
        <Drawer.Footer>
          <Button variant="ghost" onClick={close}>
            Close
          </Button>
        </Drawer.Footer>
      </>
    );
  }

  if (editable && (!calc || view === "setup")) {
    return (
      <PowerPopulationSetup
        experiment={experiment}
        initialPopulation={calc?.population}
        run={async (population) => {
          await create({ population });
          setView("result");
        }}
        close={calc ? () => setView("result") : close}
      />
    );
  }

  if (!calc) {
    return (
      <>
        <Drawer.Body>
          <Callout status="info">
            This experiment has no Power Calculation.
          </Callout>
        </Drawer.Body>
        <Drawer.Footer>
          <Button variant="ghost" onClick={close}>
            Close
          </Button>
        </Drawer.Footer>
      </>
    );
  }

  if (calc.status === "running") {
    return (
      <>
        <Drawer.Body>
          <PowerRunning cancel={cancel} />
        </Drawer.Body>
        <Drawer.Footer>
          <Button variant="ghost" onClick={close}>
            Close
          </Button>
        </Drawer.Footer>
      </>
    );
  }

  if (calc.status === "error") {
    return (
      <>
        <Drawer.Body>
          <Flex direction="column" gap="3">
            <Callout status="error">
              {calc.error || "The queries for this calculation failed."}
            </Callout>
            {actionError ? (
              <Callout status="error">{actionError}</Callout>
            ) : null}
          </Flex>
        </Drawer.Body>
        <Drawer.Footer>
          <Button variant="ghost" onClick={close}>
            Close
          </Button>
          {editable ? (
            <>
              <Button variant="outline" onClick={() => setView("setup")}>
                Change population
              </Button>
              <Button
                setError={setActionError}
                onClick={async () => {
                  await refresh();
                }}
              >
                Run again
              </Button>
            </>
          ) : null}
        </Drawer.Footer>
      </>
    );
  }

  if (editable && view === "inputs") {
    return (
      <PowerInputs
        calc={calc}
        update={async (body) => {
          await update(body);
        }}
        back={() => setView("result")}
      />
    );
  }

  return (
    <PowerResult
      experiment={experiment}
      calc={calc}
      syncStatus={syncStatus}
      editable={editable}
      update={async (body) => {
        await update(body);
      }}
      refresh={refresh}
      mutate={mutate}
      mutateExperiment={mutateExperiment}
      openSetup={() => setView("setup")}
      openInputs={() => setView("inputs")}
      close={close}
    />
  );
}

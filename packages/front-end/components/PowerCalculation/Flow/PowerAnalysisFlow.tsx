import { ReactNode, useState } from "react";
import { Flex } from "@radix-ui/themes";
import { PiArrowLeft } from "react-icons/pi";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { PopulationDataInterface } from "shared/types/population-data";
import LoadingSpinner from "@/components/LoadingSpinner";
import AsyncQueriesModal from "@/components/Queries/AsyncQueriesModal";
import useApi from "@/hooks/useApi";
import usePowerCalculation from "@/hooks/usePowerCalculation";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Drawer from "@/ui/Drawer";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import {
  DropdownMenu,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import PowerInputs from "./PowerInputs";
import PowerPopulationSetup from "./PowerPopulationSetup";
import PowerResult from "./PowerResult";
import PowerRunning from "./PowerRunning";

type View = "result" | "setup" | "inputs" | "queries";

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

  // The queries behind the current result, for "View queries".
  const { data: populationData } = useApi<{
    populationData: PopulationDataInterface | null;
  }>(`/population-data/${calc?.populationDataId}`, {
    shouldRun: () => !!calc?.populationDataId,
  });
  const queryIds =
    populationData?.populationData?.queries?.map((q) => q.query) ?? [];

  // Every screen sits under the same header; the result and inputs screens
  // add a menu to it. The footer always has the way out, so there is no
  // corner close.
  const header = (menu?: ReactNode) => (
    <Drawer.Header
      description={`for ${experiment.name}`}
      showCloseButton={false}
    >
      <Drawer.Title>Power Analysis</Drawer.Title>
      {menu}
    </Drawer.Header>
  );
  const menu = (
    <DropdownMenu
      trigger={<MoreMenuTrigger label="More actions" />}
      menuPlacement="end"
    >
      {editable ? (
        <DropdownMenuItem onClick={() => setView("setup")}>
          New calculation
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem
        disabled={!queryIds.length}
        onClick={() => setView("queries")}
      >
        View queries
      </DropdownMenuItem>
    </DropdownMenu>
  );

  if (loading) {
    return (
      <>
        {header()}
        <Drawer.Body>
          <Flex justify="center" py="9">
            <LoadingSpinner />
          </Flex>
        </Drawer.Body>
      </>
    );
  }

  if (error) {
    return (
      <>
        {header()}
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
      <>
        {header()}
        <PowerPopulationSetup
          experiment={experiment}
          initialPopulation={calc?.population}
          run={async (population) => {
            await create({ population });
            setView("result");
          }}
          close={calc ? () => setView("result") : close}
        />
      </>
    );
  }

  if (!calc) {
    return (
      <>
        {header()}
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
        {header()}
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
        {header()}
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

  // Shown inside the drawer. A separate modal would open behind it: legacy
  // modals render under anything portaled to the page body.
  if (view === "queries") {
    return (
      <>
        {header()}
        <Drawer.Body>
          <Flex direction="column" gap="3">
            <Heading as="h3" size="md" mb="0">
              Queries
            </Heading>
            <AsyncQueriesModal
              inline
              queries={queryIds}
              savedQueries={[]}
              error={populationData?.populationData?.error}
              close={() => setView("result")}
            />
          </Flex>
        </Drawer.Body>
        <Drawer.Footer justify="between">
          <Link onClick={() => setView("result")}>
            <Flex align="center" gap="1">
              <PiArrowLeft />
              Back
            </Flex>
          </Link>
          <Button onClick={() => setView("result")}>Done</Button>
        </Drawer.Footer>
      </>
    );
  }

  if (editable && view === "inputs") {
    return (
      <>
        {header(menu)}
        <PowerInputs
          calc={calc}
          update={async (body) => {
            await update(body);
          }}
          refresh={refresh}
          back={() => setView("result")}
        />
      </>
    );
  }

  return (
    <>
      {header(menu)}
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
        openInputs={() => setView("inputs")}
        close={close}
      />
    </>
  );
}

import { ReactNode, useState } from "react";
import { Flex } from "@radix-ui/themes";
import { PiArrowLeft } from "react-icons/pi";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { PopulationDataInterface } from "shared/types/population-data";
import { useExperimentEdits } from "@/components/Experiment/TabbedPage/ExperimentEdits";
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
import FlowMessage from "./FlowMessage";
import PowerInputs from "./PowerInputs";
import PowerPopulationSetup from "./PowerPopulationSetup";
import PowerResult from "./PowerResult";
import PowerRunning from "./PowerRunning";

type View = "result" | "setup" | "inputs" | "queries";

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
    create,
    update,
    refresh,
    cancel,
    attach,
  } = usePowerCalculation(experiment.id);
  const [view, setView] = useState<View>("result");
  const [actionError, setActionError] = useState<string | null>(null);
  // The queries read the saved experiment, so staged edits are saved first.
  const edits = useExperimentEdits();

  const unsavedCount = edits?.staged.length ?? 0;
  const rerun = async () => {
    if (edits?.dirty) {
      const refusal = await edits.saveAll();
      if (refusal) throw new Error(refusal.message);
    }
    return refresh();
  };
  const rerunLabel = unsavedCount
    ? `Save ${unsavedCount} unsaved ${
        unsavedCount === 1 ? "change" : "changes"
      } to the experiment and run the queries again`
    : "Run the queries again";

  const { data: populationData } = useApi<{
    populationData: PopulationDataInterface | null;
  }>(`/population-data/${calc?.populationDataId}`, {
    shouldRun: () => !!calc?.populationDataId,
  });
  const queryIds =
    populationData?.populationData?.queries?.map((q) => q.query) ?? [];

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
      <FlowMessage header={header()}>
        <Flex justify="center" py="9">
          <LoadingSpinner />
        </Flex>
      </FlowMessage>
    );
  }

  if (error) {
    return (
      <FlowMessage header={header()} close={close}>
        <Callout status="error">{error.message}</Callout>
      </FlowMessage>
    );
  }

  if (editable && (!calc || view === "setup")) {
    return (
      <>
        {header()}
        <PowerPopulationSetup
          experiment={experiment}
          initialPopulation={calc?.population}
          unsavedCount={unsavedCount}
          run={async (population) => {
            if (edits?.dirty) {
              const refusal = await edits.saveAll();
              if (refusal) throw new Error(refusal.message);
            }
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
      <FlowMessage header={header()} close={close}>
        <Callout status="info">This experiment has no power analysis.</Callout>
      </FlowMessage>
    );
  }

  if (calc.status === "running") {
    return (
      <FlowMessage header={header()} close={close}>
        <PowerRunning cancel={cancel} />
      </FlowMessage>
    );
  }

  if (calc.status === "error") {
    return (
      <FlowMessage
        header={header()}
        close={close}
        actions={
          editable ? (
            <>
              <Button variant="outline" onClick={() => setView("setup")}>
                Change population
              </Button>
              <Button
                setError={setActionError}
                onClick={async () => {
                  await rerun();
                }}
              >
                {unsavedCount ? "Save and run again" : "Run again"}
              </Button>
            </>
          ) : null
        }
      >
        <Flex direction="column" gap="3">
          <Callout status="error">
            {calc.error || "The queries for this calculation failed."}
          </Callout>
          {actionError ? <Callout status="error">{actionError}</Callout> : null}
        </Flex>
      </FlowMessage>
    );
  }

  // Inline: a legacy modal would open behind the drawer.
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
          refresh={rerun}
          refreshLabel={rerunLabel}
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
        refresh={rerun}
        refreshLabel={rerunLabel}
        attach={async () => {
          await attach();
        }}
        mutateExperiment={mutateExperiment}
        openInputs={() => setView("inputs")}
        close={close}
      />
    </>
  );
}

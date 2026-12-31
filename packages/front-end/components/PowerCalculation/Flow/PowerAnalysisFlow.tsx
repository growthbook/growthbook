import { ReactNode, useState } from "react";
import { Flex } from "@radix-ui/themes";
import { pluralize } from "shared/util";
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
import {
  DropdownMenu,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import { BackLink } from "./FlowLinks";
import FlowMessage from "./FlowMessage";
import PowerInputs from "./PowerInputs";
import PowerPopulationSetup from "./PowerPopulationSetup";
import PowerResult from "./PowerResult";
import PowerRunning from "./PowerRunning";
import useSaveEditsThen from "./useSaveEditsThen";
import { getPowerActionBlocks, usePowerAccess } from "./usePowerAnalysisEntry";

type View = "result" | "setup" | "inputs" | "queries";

export default function PowerAnalysisFlow({
  experiment,
  mutateExperiment,
  close,
}: {
  experiment: ExperimentInterfaceStringDates;
  mutateExperiment: () => void;
  close: () => void;
}) {
  const {
    loading,
    error,
    powerCalculation: calc,
    syncStatus,
    access,
    create,
    update,
    refresh,
    cancel,
    attach,
  } = usePowerCalculation(experiment.id);
  const [view, setView] = useState<View>("result");
  const [actionError, setActionError] = useState<string | null>(null);
  const edits = useExperimentEdits();
  const saveEditsThen = useSaveEditsThen();
  const effectiveAccess = usePowerAccess(experiment, access);
  const { queriesBlockedReason } = effectiveAccess;
  const { changeBlockedReason, runBlockedReason } =
    getPowerActionBlocks(effectiveAccess);
  const editable = !changeBlockedReason;

  const unsavedCount = edits?.staged.length ?? 0;
  const rerun = () => saveEditsThen(refresh);
  const rerunLabel = unsavedCount
    ? `Save ${pluralize(unsavedCount, "unsaved change")} to the experiment and run the queries again`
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
          queriesBlockedReason={queriesBlockedReason}
          run={async (population) => {
            await saveEditsThen(() => create({ population }));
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
        <PowerRunning cancel={cancel} blockedReason={queriesBlockedReason} />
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
        <Drawer.Footer justify="start">
          <BackLink onClick={() => setView("result")} />
        </Drawer.Footer>
      </>
    );
  }

  if (calc.status === "error") {
    return (
      <FlowMessage
        header={header(menu)}
        close={close}
        actions={
          editable ? (
            <>
              <Button variant="outline" onClick={() => setView("setup")}>
                Change population
              </Button>
              <Button
                disabled={!!runBlockedReason}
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
          {runBlockedReason ? (
            <Callout status="info">{runBlockedReason}</Callout>
          ) : null}
          {actionError ? <Callout status="error">{actionError}</Callout> : null}
        </Flex>
      </FlowMessage>
    );
  }

  if (editable && view === "inputs") {
    return (
      <>
        {header(menu)}
        <PowerInputs
          calc={calc}
          update={update}
          refresh={rerun}
          refreshLabel={rerunLabel}
          queriesBlockedReason={queriesBlockedReason}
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
        editBlockedReason={changeBlockedReason}
        update={update}
        refresh={rerun}
        refreshLabel={rerunLabel}
        queriesBlockedReason={queriesBlockedReason}
        attach={attach}
        mutateExperiment={mutateExperiment}
        openInputs={() => setView("inputs")}
        close={close}
      />
    </>
  );
}

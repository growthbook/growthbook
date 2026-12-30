import { useState } from "react";
import { upperFirst } from "lodash";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { PiArrowClockwise, PiChartBar } from "react-icons/pi";
import { ago, datetime } from "shared/dates";
import { PowerSyncStatus } from "shared/power";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import {
  PowerCalculationInterface,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";
import { useExperimentEdits } from "@/components/Experiment/TabbedPage/ExperimentEdits";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Drawer from "@/ui/Drawer";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import PopulationSummary from "./PopulationSummary";
import PowerResultTable from "./PowerResultTable";
import PowerSettingsRail, { RAIL_WIDTH } from "./PowerSettingsRail";
import {
  describeOutOfSync,
  formatPercent,
  formatSplit,
  getOutOfSyncRows,
  weeksToDays,
} from "./powerFlowUtils";
import useRailDraft from "./useRailDraft";
import styles from "./PowerFlow.module.scss";

export default function PowerResult({
  experiment,
  calc,
  syncStatus,
  editable,
  update,
  refresh,
  refreshLabel,
  attach: attachToExperiment,
  mutateExperiment,
  openInputs,
  close,
}: {
  experiment: ExperimentInterfaceStringDates;
  calc: PowerCalculationInterface;
  syncStatus: PowerSyncStatus | null;
  editable: boolean;
  update: (body: UpdatePowerCalculationBody) => Promise<unknown>;
  refresh: () => Promise<unknown>;
  // Says when re-running first saves the page's unsaved edits.
  refreshLabel: string;
  attach: () => Promise<unknown>;
  mutateExperiment: () => void;
  openInputs: () => void;
  close: () => void;
}) {
  const edits = useExperimentEdits();
  const [error, setError] = useState<string | null>(null);
  const {
    draft,
    setDraft,
    commit,
    invalidEffectSizes,
    coverageError,
    weightsError,
    invalidWeights,
    pendingChanges,
    invalidEdits,
    results,
    days,
    effectSizeEdited,
  } = useRailDraft(calc, update, setError);

  const outOfSync = getOutOfSyncRows(syncStatus, calc, experiment);
  const { needsRerun, needsExperiment, needsInputs } =
    describeOutOfSync(outOfSync);
  // An invalid setting is never applied, so the result is still the one for
  // the stored value. Named here, as the rail shows what was typed.
  const storedSettings = [
    weightsError ? `a ${formatSplit(calc.variationWeights)} split` : "",
    coverageError ? `${formatPercent(calc.coverage)} of traffic` : "",
  ].filter(Boolean);
  const changes = syncStatus?.targetMDEChanges ?? [];
  const nothingToAttach = changes.length === 0;
  const attachVerb = changes.every((c) => c.current === undefined)
    ? "sets"
    : "updates";
  const attachBlockedReason = !editable
    ? null
    : invalidEdits
      ? "Fix the highlighted settings first."
      : pendingChanges
        ? "Finish editing the settings first."
        : null;

  const attach = async () => {
    // The server reads the saved experiment, so the page's edits go first.
    const refusal = await edits?.saveAll();
    if (refusal) throw new Error(refusal.message);
    await attachToExperiment();
    mutateExperiment();
    close();
  };

  const phase = experiment.phases[experiment.phases.length - 1];
  const resetAll =
    phase && (syncStatus?.weightsDiffer || syncStatus?.coverageDiffers)
      ? () => {
          setError(null);
          update({
            variationWeights: phase.variationWeights,
            coverage: phase.coverage,
          }).catch((e) => setError(e.message));
        }
      : null;

  const [refreshing, setRefreshing] = useState(false);
  const runAgain = () => {
    setError(null);
    setRefreshing(true);
    refresh()
      .catch((e) => setError(e.message))
      .finally(() => setRefreshing(false));
  };

  return (
    <>
      {/* Two columns that scroll on their own, in place of a Drawer.Body.
          Below md they stack and the whole thing scrolls, so the rail
          cannot push the result out of a narrow viewport. */}
      <Flex
        flexGrow="1"
        minHeight="0"
        direction={{ initial: "column", md: "row" }}
        overflowX="hidden"
        overflowY={{ initial: "auto", md: "hidden" }}
      >
        <Box
          flexShrink="0"
          py="5"
          pl="6"
          pr="5"
          overflowY={{ initial: "visible", md: "auto" }}
          width={{ initial: "100%", md: RAIL_WIDTH }}
          className={styles.rail}
        >
          <PowerSettingsRail
            calc={calc}
            draft={draft}
            setDraft={setDraft}
            commit={commit}
            disabled={!editable}
            invalidEffectSizes={invalidEffectSizes}
            coverageError={coverageError}
            weightsError={weightsError}
            invalidWeights={invalidWeights}
            resetAll={resetAll}
          />
        </Box>

        <Flex
          direction="column"
          gap="4"
          flexGrow="1"
          minWidth="0"
          py="5"
          pl="5"
          pr="6"
          overflowY={{ initial: "visible", md: "auto" }}
        >
          <Flex align="center" justify="between" gap="3">
            <Flex align="center" gap="2" minWidth="0">
              <Flex flexShrink="0" style={{ color: "var(--color-text-high)" }}>
                <PiChartBar size={18} />
              </Flex>
              <Heading as="h3" size="lg" mb="0">
                {results?.type !== "success"
                  ? "Power Could Not Be Calculated"
                  : days !== null
                    ? `Run for ${days} Days to Power Every Metric`
                    : `More Than ${weeksToDays(results.weeks.length)} Days Needed to Power Every Metric`}
              </Heading>
            </Flex>
            <Flex align="center" gap="3" flexShrink="0">
              <Tooltip content={datetime(calc.dateUpdated)}>
                <span tabIndex={0}>
                  <Text size="sm" color="text-low">
                    {upperFirst(ago(calc.dateUpdated))}
                  </Text>
                </span>
              </Tooltip>
              {editable ? (
                <Tooltip content={refreshLabel}>
                  <IconButton
                    variant="outline"
                    color="gray"
                    size="2"
                    aria-label={refreshLabel}
                    loading={refreshing}
                    onClick={runAgain}
                  >
                    <PiArrowClockwise />
                  </IconButton>
                </Tooltip>
              ) : null}
            </Flex>
          </Flex>

          <PopulationSummary
            calc={calc}
            action={
              editable ? (
                <Link size="sm" onClick={openInputs}>
                  Edit inputs
                </Link>
              ) : null
            }
          />

          {!editable ? (
            <Callout status="info">
              This is the power analysis the experiment was planned with. It can
              no longer be changed.
            </Callout>
          ) : null}

          {outOfSync.length ? (
            <Callout status="warning">
              This differs from the experiment:{" "}
              {outOfSync
                .map(
                  (r) =>
                    `${r.setting} (${r.analysis} here, ${r.experiment} on the experiment)`,
                )
                .join("; ")}
              .
              {needsRerun && editable
                ? " Run the queries again to include the experiment's goal metrics."
                : ""}
              {needsExperiment
                ? " Attaching does not change traffic or variations; edit the experiment to match, or reset them here."
                : ""}
              {needsInputs
                ? " The analysis counts a different unit than the experiment assigns; select Edit inputs to change its identifier type."
                : ""}
            </Callout>
          ) : null}

          {invalidEdits && results?.type === "success" ? (
            <Callout status="warning">
              This result is for the last valid settings
              {storedSettings.length ? `: ${storedSettings.join(", ")}` : ""}.
              Fix the highlighted settings to update it.
            </Callout>
          ) : null}

          {results?.type === "success" ? (
            <Box className={invalidEdits ? styles.staleResult : undefined}>
              <PowerResultTable metrics={calc.metrics} results={results} />
            </Box>
          ) : results ? (
            <Callout status="warning">{results.description}</Callout>
          ) : null}

          {error ? <Callout status="error">{error}</Callout> : null}
        </Flex>
      </Flex>
      <Drawer.Footer justify="between">
        <Box>
          {!editable || nothingToAttach ? null : attachBlockedReason ? (
            <Text size="sm" color="text-mid">
              {attachBlockedReason}
            </Text>
          ) : effectSizeEdited ? (
            <Text size="sm" color="text-mid">
              Attaching {attachVerb} the target MDE for {changes.length}{" "}
              {changes.length === 1 ? "metric" : "metrics"} on this experiment.
              Nothing else here changes the experiment.
            </Text>
          ) : null}
        </Box>
        <Flex gap="3" align="center">
          {!editable ? (
            <Button variant="ghost" onClick={close}>
              Close
            </Button>
          ) : nothingToAttach ? (
            <Button onClick={close}>Done</Button>
          ) : (
            <>
              <Button variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button
                disabled={!!attachBlockedReason || results?.type !== "success"}
                setError={setError}
                onClick={attach}
              >
                Attach to experiment
              </Button>
            </>
          )}
        </Flex>
      </Drawer.Footer>
    </>
  );
}

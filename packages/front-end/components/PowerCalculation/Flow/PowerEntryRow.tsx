import { useState } from "react";
import { Flex } from "@radix-ui/themes";
import { PiChartBar } from "react-icons/pi";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import Button from "@/ui/Button";
import Checkbox from "@/ui/Checkbox";
import ConfirmDialog from "@/ui/ConfirmDialog";
import {
  DropdownMenu,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import OutOfSyncPopover from "./OutOfSyncPopover";
import PowerAnalysisDrawer from "./PowerAnalysisDrawer";
import { MAX_POWER_DAYS } from "./powerFlowUtils";
import { PowerEntry } from "./usePowerAnalysisEntry";

// Removing the analysis a `powered` end follows would leave that end invalid.
const POWERED_END_BLOCKS_REMOVAL =
  "This experiment ends when fully powered. Change how it ends before removing the power analysis.";

export default function PowerEntryRow({
  entry,
  endType,
  onEditSchedule,
}: {
  entry: PowerEntry;
  // The schedule's data-driven end, if it has one.
  endType?: "sample-size" | "powered";
  onEditSchedule?: () => void;
}) {
  const {
    experiment,
    editable,
    hasFeature,
    mutateExperiment,
    calc,
    loadError,
    retryLoad,
    days,
    running,
    outOfSync,
    attachedMDEs,
    resultError,
    blockedReason,
    unsavedCount,
    refresh,
    remove,
    detach,
    resetToExperiment,
  } = entry;
  const [open, setOpen] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [clearMDEs, setClearMDEs] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [removalBlocked, setRemovalBlocked] = useState(false);
  const rerunLabel = unsavedCount
    ? "Save changes and re-run analysis"
    : "Re-run analysis";
  const run = (action: () => Promise<unknown>) => {
    setActionError(null);
    action().catch((e) => setActionError(e.message));
  };

  const drawer = open ? (
    <PowerAnalysisDrawer
      experiment={experiment}
      editable={editable}
      mutateExperiment={mutateExperiment}
      close={() => setOpen(false)}
    />
  ) : null;

  if (!calc && loadError) {
    return (
      <Flex align="center" gap="3" wrap="wrap">
        <HelperText status="error">
          Couldn&apos;t load the power analysis: {loadError}
        </HelperText>
        <Link onClick={() => retryLoad()}>Try again</Link>
      </Flex>
    );
  }

  if (!calc) {
    return (
      <>
        {drawer}
        <Flex align="center" gap="3" wrap="wrap">
          <PremiumTooltip commercialFeature="historical-power">
            <Button
              variant="outline"
              size="sm"
              icon={<PiChartBar />}
              disabled={!hasFeature || !!blockedReason}
              onClick={() => setOpen(true)}
            >
              Add power analysis
            </Button>
          </PremiumTooltip>
          {hasFeature && blockedReason ? (
            <Text size="sm" color="text-mid">
              {blockedReason}
            </Text>
          ) : null}
        </Flex>
      </>
    );
  }

  return (
    <>
      {drawer}
      {confirmingRemove ? (
        <ConfirmDialog
          title="Remove this power analysis?"
          content={
            <Flex direction="column" gap="3">
              <Text>
                Only the analysis is removed.
                {attachedMDEs
                  ? " The experiment keeps the target MDEs it was given unless you clear them."
                  : ""}
              </Text>
              {attachedMDEs ? (
                <Checkbox
                  label="Also clear the target MDEs this analysis set"
                  value={clearMDEs}
                  setValue={setClearMDEs}
                />
              ) : null}
            </Flex>
          }
          yesText="Remove"
          color="red"
          onConfirm={async () => {
            if (clearMDEs) await detach();
            await remove();
            mutateExperiment();
            setConfirmingRemove(false);
          }}
          onCancel={() => setConfirmingRemove(false)}
        />
      ) : null}
      <Flex direction="column" gap="2">
        <Flex align="center" gap="3" wrap="wrap">
          <Text color="text-high">
            {running ? (
              "Calculating power…"
            ) : calc.status === "error" ? (
              <Tooltip content={calc.error || "The queries failed."}>
                <span tabIndex={0}>The power analysis failed</span>
              </Tooltip>
            ) : resultError ? (
              <Tooltip content={resultError}>
                <span tabIndex={0}>Power could not be calculated</span>
              </Tooltip>
            ) : days !== null ? (
              <>
                Estimated <Text weight="semibold">{days} days</Text> to power
              </>
            ) : (
              <>
                Estimated{" "}
                <Text weight="semibold">more than {MAX_POWER_DAYS} days</Text>{" "}
                to power
              </>
            )}
          </Text>
          {outOfSync.length && !running ? (
            <OutOfSyncPopover
              rows={outOfSync}
              days={days}
              onView={() => setOpen(true)}
              onRerun={editable ? () => run(refresh) : undefined}
              rerunLabel={rerunLabel}
              onReset={
                resetToExperiment ? () => run(resetToExperiment) : undefined
              }
            />
          ) : null}
          <DropdownMenu
            trigger={<MoreMenuTrigger label="Power actions" size="sm" />}
            menuPlacement="end"
          >
            <DropdownMenuItem onClick={() => setOpen(true)}>
              View analysis
            </DropdownMenuItem>
            {editable ? (
              <>
                <DropdownMenuItem
                  disabled={running}
                  onClick={() => run(refresh)}
                >
                  {rerunLabel}
                </DropdownMenuItem>
                <DropdownMenuItem
                  color="red"
                  onClick={() => {
                    if (endType === "powered") {
                      setRemovalBlocked(true);
                      return;
                    }
                    setClearMDEs(false);
                    setConfirmingRemove(true);
                  }}
                >
                  Remove from experiment
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenu>
          {actionError ? (
            <HelperText status="error">{actionError}</HelperText>
          ) : null}
        </Flex>
        {removalBlocked && endType === "powered" ? (
          <HelperText status="warning">
            {POWERED_END_BLOCKS_REMOVAL}{" "}
            {onEditSchedule ? (
              <Link onClick={onEditSchedule}>Edit schedule</Link>
            ) : null}
          </HelperText>
        ) : null}
      </Flex>
    </>
  );
}

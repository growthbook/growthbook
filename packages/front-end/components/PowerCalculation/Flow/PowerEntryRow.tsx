import { useState } from "react";
import { pluralize } from "shared/util";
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
import OutOfSyncPopover from "./OutOfSyncPopover";
import { FocusableTooltip } from "./PopulationBadges";
import PowerAnalysisDrawer from "./PowerAnalysisDrawer";
import { MAX_POWER_DAYS } from "./powerFlowUtils";
import { getPowerActionBlocks, PowerEntry } from "./usePowerAnalysisEntry";

export default function PowerEntryRow({
  entry,
  onEditSchedule,
}: {
  entry: PowerEntry;
  onEditSchedule?: () => void;
}) {
  const {
    experiment,
    loading,
    editBlockedReason,
    calculateBlockedReason,
    removeBlockedReason,
    queriesBlockedReason,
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
    unsavedCount,
    refresh,
    remove,
    resetToExperiment,
  } = entry;
  const [open, setOpen] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [clearMDEs, setClearMDEs] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [removalRefused, setRemovalRefused] = useState(false);
  const { canRemove, changeBlockedReason, runBlockedReason } =
    getPowerActionBlocks({
      editBlockedReason,
      calculateBlockedReason,
      queriesBlockedReason,
      removeBlockedReason,
    });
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
      mutateExperiment={mutateExperiment}
      close={() => setOpen(false)}
    />
  ) : null;

  if (loading) {
    return (
      <Text size="sm" color="text-mid">
        Loading power analysis…
      </Text>
    );
  }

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
              disabled={!hasFeature || !!calculateBlockedReason}
              onClick={() => setOpen(true)}
            >
              Add power analysis
            </Button>
          </PremiumTooltip>
          {hasFeature && calculateBlockedReason ? (
            <Text size="sm" color="text-mid">
              {calculateBlockedReason}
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
            await remove({ clearTargetMDEs: clearMDEs });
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
              <FocusableTooltip content={calc.error || "The queries failed."}>
                Power analysis failed
              </FocusableTooltip>
            ) : resultError ? (
              <FocusableTooltip content={resultError}>
                Power could not be calculated
              </FocusableTooltip>
            ) : days !== null ? (
              <>
                Estimated{" "}
                <Text weight="semibold">{pluralize(days, "day")}</Text> to power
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
              onRerun={runBlockedReason ? undefined : () => run(refresh)}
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
            {canRemove ? (
              <>
                <DropdownMenuItem
                  disabled={running || !!runBlockedReason}
                  onClick={() => run(refresh)}
                >
                  {rerunLabel}
                </DropdownMenuItem>
                <DropdownMenuItem
                  color="red"
                  onClick={() => {
                    if (removeBlockedReason) {
                      setRemovalRefused(true);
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
          {canRemove && changeBlockedReason ? (
            <Text size="sm" color="text-mid">
              {changeBlockedReason}
            </Text>
          ) : null}
        </Flex>
        {removalRefused && removeBlockedReason ? (
          <HelperText status="warning">
            {removeBlockedReason}{" "}
            {onEditSchedule ? (
              <Link onClick={onEditSchedule}>Edit schedule</Link>
            ) : null}
          </HelperText>
        ) : null}
      </Flex>
    </>
  );
}

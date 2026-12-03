import { ReactNode, useState } from "react";
import { Flex } from "@radix-ui/themes";
import { PiChartBar, PiWarning } from "react-icons/pi";
import { expandMetricGroups, quantileMetricType } from "shared/experiments";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { useEditsBlockedReason } from "@/components/Experiment/TabbedPage/ExperimentEdits";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import usePowerCalculation from "@/hooks/usePowerCalculation";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import {
  DropdownMenu,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import PowerAnalysisDrawer from "./PowerAnalysisDrawer";
import { getDaysToPower, getPowerResults } from "./powerFlowUtils";

/**
 * The door into the power flow, shown as the Power row of the experiment's
 * schedule. Before a calculation exists it is a button; afterwards it says
 * how long the experiment needs to run. Returns null when there is nothing to
 * show, so the caller can leave the row out.
 */
export default function usePowerAnalysisEntry({
  experiment,
  editable,
  mutate,
}: {
  experiment: ExperimentInterfaceStringDates;
  // An editable draft: power can be run and attached.
  editable: boolean;
  mutate: () => void;
}): ReactNode | null {
  const { hasCommercialFeature } = useUser();
  const { metricGroups, getExperimentMetricById } = useDefinitions();
  const editsBlockedReason = useEditsBlockedReason();
  const [open, setOpen] = useState(false);

  const applies =
    experiment.type !== "multi-armed-bandit" && experiment.type !== "holdout";
  const hasFeature = hasCommercialFeature("historical-power");

  const {
    powerCalculation: calc,
    syncStatus,
    loading,
  } = usePowerCalculation(experiment.id, { enabled: applies && hasFeature });

  if (!applies) return null;

  const drawer = open ? (
    <PowerAnalysisDrawer
      experiment={experiment}
      editable={editable}
      mutateExperiment={mutate}
      close={() => setOpen(false)}
    />
  ) : null;

  if (calc) {
    const days = getDaysToPower(getPowerResults(calc));
    return (
      <>
        {drawer}
        <Flex align="center" gap="3" wrap="wrap">
          <Text color="text-high">
            {calc.status === "running" ? (
              "Calculating power…"
            ) : calc.status === "error" ? (
              "The Power Calculation failed"
            ) : days !== null ? (
              <>
                Needs <Text weight="semibold">{days} days</Text> to power all
                goal metrics
              </>
            ) : (
              <>
                Needs <Text weight="semibold">more than 63 days</Text> to power
                all goal metrics
              </>
            )}
          </Text>
          {syncStatus?.stale ? (
            <Tooltip content="The experiment's goal metrics have changed since this was calculated.">
              <Badge
                color="amber"
                label={
                  <Flex align="center" gap="1">
                    <PiWarning />
                    Out of sync
                  </Flex>
                }
              />
            </Tooltip>
          ) : null}
          <DropdownMenu
            trigger={
              <MoreMenuTrigger label="Power analysis actions" size="sm" />
            }
            menuPlacement="end"
          >
            <DropdownMenuItem onClick={() => setOpen(true)}>
              {editable ? "Edit power analysis" : "View power analysis"}
            </DropdownMenuItem>
          </DropdownMenu>
        </Flex>
      </>
    );
  }

  // Without a calculation there is only something to offer on a draft.
  if (!editable || loading) return null;

  const hasGoalMetrics = expandMetricGroups(
    experiment.goalMetrics,
    metricGroups,
  ).some((id) => {
    const metric = getExperimentMetricById(id);
    return !!metric && quantileMetricType(metric) === "";
  });

  const blockedReason = !experiment.datasource
    ? "Select a Data Source to estimate how long this needs to run"
    : !hasGoalMetrics
      ? "Add goal metrics to estimate how long this needs to run"
      : editsBlockedReason;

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
        {/* Only says something when the button can't be used. */}
        {hasFeature && blockedReason ? (
          <Text size="sm" color="text-mid">
            {blockedReason}
          </Text>
        ) : null}
      </Flex>
    </>
  );
}

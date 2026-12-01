import { ReactNode, useState } from "react";
import { Flex } from "@radix-ui/themes";
import { useGrowthBook } from "@growthbook/growthbook-react";
import { expandMetricGroups, quantileMetricType } from "shared/experiments";
import type { AppFeatures } from "shared/types/app-features";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { useEditsBlockedReason } from "@/components/Experiment/TabbedPage/ExperimentEdits";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import usePowerCalculation from "@/hooks/usePowerCalculation";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import PowerAnalysisModal from "./PowerAnalysisModal";
import { getDaysToPower, getPowerResults } from "./powerFlowUtils";

/**
 * The door into the power flow, shown with the experiment's schedule. Before
 * a calculation exists it is a button; afterwards it says how long the
 * experiment needs to run. Renders nothing when there is nothing to show.
 */
export default function PowerAnalysisEntry({
  experiment,
  editable,
  mutate,
  wrap = (node) => node,
}: {
  experiment: ExperimentInterfaceStringDates;
  // An editable draft: power can be run and attached.
  editable: boolean;
  mutate: () => void;
  // Lays the line out in its row, only when there is a line.
  wrap?: (node: ReactNode) => ReactNode;
}) {
  const gb = useGrowthBook<AppFeatures>();
  const { hasCommercialFeature } = useUser();
  const { metricGroups, getExperimentMetricById } = useDefinitions();
  const editsBlockedReason = useEditsBlockedReason();
  const [open, setOpen] = useState(false);

  const flagOn = !!gb?.isOn("power-calculator-v2");
  const applies =
    flagOn &&
    experiment.type !== "multi-armed-bandit" &&
    experiment.type !== "holdout";
  const hasFeature = hasCommercialFeature("historical-power");

  const {
    powerCalculation: calc,
    syncStatus,
    loading,
  } = usePowerCalculation(experiment.id, { enabled: applies && hasFeature });

  if (!applies) return null;

  const modal = open ? (
    <PowerAnalysisModal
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
        {wrap(
          <>
            {modal}
            <Flex align="center" gap="2" wrap="wrap">
              <Text color="text-high">
                {calc.status === "running"
                  ? "Calculating power…"
                  : calc.status === "error"
                    ? "The Power Calculation failed"
                    : days !== null
                      ? `Needs ${days} days to power all goal metrics`
                      : "Needs more than 9 weeks to power all goal metrics"}
              </Text>
              {syncStatus?.stale ? (
                <Tooltip content="The experiment's goal metrics have changed since this was calculated.">
                  <Badge label="Out of date" color="amber" />
                </Tooltip>
              ) : null}
              <Link onClick={() => setOpen(true)}>
                {editable ? "Edit" : "View"}
              </Link>
            </Flex>
          </>,
        )}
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
      {wrap(
        <>
          {modal}
          <Flex align="center" gap="3" wrap="wrap">
            <PremiumTooltip commercialFeature="historical-power">
              <Button
                variant="outline"
                size="sm"
                disabled={!hasFeature || !!blockedReason}
                onClick={() => setOpen(true)}
              >
                Add power analysis
              </Button>
            </PremiumTooltip>
            <Text color="text-mid">
              {(hasFeature ? blockedReason : null) ??
                "Estimate how long this needs to run from your traffic and goal metrics"}
            </Text>
          </Flex>
        </>,
      )}
    </>
  );
}

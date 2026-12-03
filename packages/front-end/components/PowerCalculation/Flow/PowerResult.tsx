import { useMemo, useState } from "react";
import { upperFirst } from "lodash";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { PiArrowClockwise, PiChartBar } from "react-icons/pi";
import { ago } from "shared/dates";
import {
  getAttachedTargetMDEOverrides,
  PowerCalculationSettings,
  PowerSyncStatus,
} from "shared/power";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import {
  PowerCalculationInterface,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";
import {
  experimentFieldChanges,
  useEditsBlockedReason,
} from "@/components/Experiment/TabbedPage/ExperimentEdits";
import { useAuth } from "@/services/auth";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Drawer from "@/ui/Drawer";
import Text from "@/ui/Text";
import PopulationSummary from "./PopulationSummary";
import PowerResultTable from "./PowerResultTable";
import PowerSettingsRail, { RAIL_WIDTH, RailDraft } from "./PowerSettingsRail";
import Tooltip from "@/ui/Tooltip";
import {
  getDaysToPower,
  getPowerResults,
  parseNumberInput,
  toPercentInput,
} from "./powerFlowUtils";

function toDraft(calc: PowerCalculationInterface): RailDraft {
  const total = calc.variationWeights.reduce((sum, w) => sum + w, 0) || 1;
  return {
    effectSizes: Object.fromEntries(
      Object.entries(calc.metrics).map(([id, m]) => [
        id,
        toPercentInput(m.effectSize),
      ]),
    ),
    coverage: toPercentInput(calc.coverage),
    weights: calc.variationWeights.map((w) => toPercentInput(w / total)),
  };
}

// The parts of the draft that are valid numbers, as calculation settings.
function parseDraft(
  calc: PowerCalculationInterface,
  draft: RailDraft,
): {
  edits: Pick<
    PowerCalculationSettings,
    "metrics" | "coverage" | "variationWeights"
  >;
  body: UpdatePowerCalculationBody;
  weightsError: string | null;
} {
  const body: UpdatePowerCalculationBody = {};

  const metrics = { ...calc.metrics };
  Object.entries(draft.effectSizes).forEach(([id, value]) => {
    const parsed = parseNumberInput(value);
    if (!metrics[id] || parsed === null || parsed <= 0) return;
    const effectSize = parsed / 100;
    if (Math.abs(effectSize - metrics[id].effectSize) < 1e-9) return;
    metrics[id] = { ...metrics[id], effectSize };
    body.metrics = { ...body.metrics, [id]: { effectSize } };
  });

  let coverage = calc.coverage;
  const parsedCoverage = parseNumberInput(draft.coverage);
  if (parsedCoverage !== null && parsedCoverage > 0 && parsedCoverage <= 100) {
    if (Math.abs(parsedCoverage / 100 - coverage) > 1e-9) {
      coverage = parsedCoverage / 100;
      body.coverage = coverage;
    }
  }

  let variationWeights = calc.variationWeights;
  let weightsError: string | null = null;
  const parsedWeights = draft.weights.map(parseNumberInput);
  const total = parsedWeights.reduce<number>((sum, w) => sum + (w ?? 0), 0);
  if (parsedWeights.some((w) => w === null || w <= 0)) {
    weightsError = "Every variation needs a share of traffic above 0%.";
  } else if (Math.abs(total - 100) > 0.1) {
    weightsError = `Variations add up to ${+total.toFixed(2)}%. They must add up to 100%.`;
  } else {
    const next = parsedWeights.map((w) => (w ?? 0) / 100);
    const changed =
      next.length !== variationWeights.length ||
      next.some((w, i) => Math.abs(w - variationWeights[i]) > 1e-4);
    if (changed) {
      variationWeights = next;
      body.variationWeights = next;
    }
  }

  return { edits: { metrics, coverage, variationWeights }, body, weightsError };
}

export default function PowerResult({
  experiment,
  calc,
  syncStatus,
  editable,
  update,
  refresh,
  mutate,
  mutateExperiment,
  openInputs,
  close,
}: {
  experiment: ExperimentInterfaceStringDates;
  calc: PowerCalculationInterface;
  syncStatus: PowerSyncStatus | null;
  // False once the experiment has started, or without permission to edit it.
  editable: boolean;
  update: (body: UpdatePowerCalculationBody) => Promise<unknown>;
  refresh: () => Promise<unknown>;
  mutate: () => Promise<unknown>;
  mutateExperiment: () => void;
  openInputs: () => void;
  close: () => void;
}) {
  const { apiCall } = useAuth();
  const editsBlockedReason = useEditsBlockedReason();

  const [draft, setDraft] = useState<RailDraft>(() => toDraft(calc));
  const [error, setError] = useState<string | null>(null);
  const [justAttached, setJustAttached] = useState<number | null>(null);

  // Follow the stored calculation whenever a save comes back.
  const version = String(calc.dateUpdated);
  const [seenVersion, setSeenVersion] = useState(version);
  if (seenVersion !== version) {
    setSeenVersion(version);
    const next = toDraft(calc);
    // Keep a traffic split that is still being typed and not yet valid.
    setDraft(
      parseDraft(calc, draft).weightsError
        ? { ...next, weights: draft.weights }
        : next,
    );
  }

  const parsed = useMemo(() => parseDraft(calc, draft), [calc, draft]);
  // Recomputed in the browser as you type; nothing here needs a query.
  const results = useMemo(
    () => getPowerResults(calc, parsed.edits),
    [calc, parsed.edits],
  );
  const days = getDaysToPower(results);

  const commit = (next?: RailDraft) => {
    const { body } = next ? parseDraft(calc, next) : parsed;
    if (!Object.keys(body).length) return;
    setError(null);
    setJustAttached(null);
    update(body).catch((e) => setError(e.message));
  };

  const pendingChanges = Object.keys(parsed.body).length > 0;
  const changes = syncStatus?.targetMDEChanges ?? [];
  const attachBlockedReason = !editable
    ? null
    : editsBlockedReason
      ? editsBlockedReason
      : pendingChanges
        ? "Finish editing the settings first."
        : null;

  const attach = async () => {
    const targetMDEOverrides =
      experiment.decisionFrameworkSettings?.decisionFrameworkMetricOverrides ??
      [];
    const merged = getAttachedTargetMDEOverrides(calc, {
      goalMetricIds: Object.keys(calc.metrics).filter(
        (id) => !syncStatus?.extraMetricIds.includes(id),
      ),
      targetMDEOverrides,
    });
    // Saved at once through the page's own endpoint. The loaded value goes
    // along as the base, so a concurrent edit fails instead of being lost.
    await apiCall(`/experiment/${experiment.id}/changes`, {
      method: "POST",
      body: JSON.stringify(
        experimentFieldChanges(experiment, {
          decisionFrameworkSettings: {
            ...experiment.decisionFrameworkSettings,
            decisionFrameworkMetricOverrides: merged,
          },
        }),
      ),
    });
    setJustAttached(changes.length);
    mutateExperiment();
    await mutate();
  };

  // Traffic and variations go back to the experiment's own.
  const phase = experiment.phases[experiment.phases.length - 1];
  const resetAll =
    phase && (syncStatus?.weightsDiffer || syncStatus?.coverageDiffers)
      ? () => {
          setError(null);
          setJustAttached(null);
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
      {/* Two columns that scroll on their own, in place of a Drawer.Body. */}
      <Flex flexGrow="1" minHeight="0" overflow="hidden">
        <Box
          flexShrink="0"
          py="5"
          pl="6"
          pr="5"
          overflowY="auto"
          width={RAIL_WIDTH}
          style={{ boxShadow: "inset -1px 0 0 var(--gray-a5)" }}
        >
          <PowerSettingsRail
            calc={calc}
            draft={draft}
            setDraft={setDraft}
            commit={commit}
            disabled={!editable}
            weightsError={parsed.weightsError}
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
          overflowY="auto"
        >
          <Flex align="center" justify="between" gap="3">
            <Flex align="center" gap="2" minWidth="0">
              <Flex flexShrink="0" style={{ color: "var(--color-text-high)" }}>
                <PiChartBar size={18} />
              </Flex>
              <Heading as="h3" size="lg" mb="0">
                {results?.type !== "success"
                  ? "Power could not be calculated"
                  : days !== null
                    ? `Run for ${days} days to power every metric`
                    : `More than ${results.weeks.length * 7} days are needed to power every metric`}
              </Heading>
            </Flex>
            <Flex align="center" gap="3" flexShrink="0">
              <Text size="sm" color="text-low">
                {upperFirst(ago(calc.dateUpdated))}
              </Text>
              {editable ? (
                <Tooltip content="Run the queries again">
                  <IconButton
                    variant="outline"
                    color="gray"
                    size="2"
                    aria-label="Run the queries again"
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
              This is the Power Calculation the experiment was planned with. It
              can no longer be changed.
            </Callout>
          ) : null}

          {syncStatus?.stale ? (
            <Callout status="warning">
              The experiment&apos;s goal metrics have changed since this was
              calculated.{" "}
              {editable ? "Run the queries again to include them." : ""}
            </Callout>
          ) : null}

          {results?.type === "success" ? (
            <PowerResultTable metrics={calc.metrics} results={results} />
          ) : results ? (
            <Callout status="warning">{results.description}</Callout>
          ) : null}

          {syncStatus?.variationCountDiffers ? (
            <Text size="sm" color="text-mid">
              This calculation has {calc.variationWeights.length} variations and
              the experiment has a different number. Variations are changed on
              the experiment itself.
            </Text>
          ) : syncStatus?.weightsDiffer || syncStatus?.coverageDiffers ? (
            <Text size="sm" color="text-mid">
              The traffic split or traffic included here differs from the
              experiment&apos;s. Attaching does not change them; edit the
              experiment to match.
            </Text>
          ) : null}

          {justAttached !== null ? (
            <Callout status="success">
              Power analysis attached.{" "}
              {justAttached > 0
                ? `Target MDE updated for ${justAttached} ${justAttached === 1 ? "metric" : "metrics"}.`
                : "Target MDEs were already up to date."}
            </Callout>
          ) : null}
          {error ? <Callout status="error">{error}</Callout> : null}
        </Flex>
      </Flex>
      <Drawer.Footer justify="between" align="center">
        <Box>
          {editable ? (
            <Text size="sm" color="text-mid">
              {attachBlockedReason ??
                (changes.length
                  ? `Attaching updates the target MDE for ${changes.length} ${changes.length === 1 ? "metric" : "metrics"} on this experiment`
                  : syncStatus?.attached
                    ? "The experiment's target MDEs match this calculation"
                    : "")}
            </Text>
          ) : null}
        </Box>
        <Flex gap="3" align="center">
          <Button variant="ghost" onClick={close}>
            {editable ? "Cancel" : "Close"}
          </Button>
          {editable ? (
            <Button
              disabled={
                !!attachBlockedReason ||
                results?.type !== "success" ||
                !changes.length
              }
              setError={setError}
              onClick={attach}
            >
              Attach to experiment
            </Button>
          ) : null}
        </Flex>
      </Drawer.Footer>
    </>
  );
}

import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import isEqual from "lodash/isEqual";
import { useGrowthBook } from "@growthbook/growthbook-react";
import type { AppFeatures } from "shared/types/app-features";
import {
  DecisionCriteriaData,
  ExperimentInterfaceStringDates,
} from "shared/types/experiment";
import { PRESET_DECISION_CRITERIAS } from "shared/enterprise";
import { DEFAULT_DECISION_FRAMEWORK_ENABLED } from "shared/constants";
import { getValidDate } from "shared/dates";
import { scheduleHasEnd, scheduleStagesStatusChange } from "shared/experiments";
import { Box, Flex, Separator } from "@radix-ui/themes";
import Tooltip from "@/ui/Tooltip";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import DatePicker from "@/components/DatePicker";
import { useAuth } from "@/services/auth";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import Helpertext from "@/ui/HelperText";
import Button from "@/ui/Button";
import SelectField from "@/components/Forms/SelectField";
import ScheduleRow from "@/components/Schedule/ScheduleRow";
import VariationLabel from "@/ui/VariationLabel";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import useExperimentIdentifierType from "@/hooks/useExperimentIdentifierType";
import useOrgSettings from "@/hooks/useOrgSettings";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useRunningExperimentStatus } from "@/hooks/useExperimentStatusIndicator";
import useApi from "@/hooks/useApi";
import DecisionCriteriaModal from "@/components/DecisionCriteria/DecisionCriteriaModal";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import Callout from "@/ui/Callout";
import { RUN_PERMISSION_REASON } from "@/components/Experiment/TabbedPage/useStartExperiment";
import useSchedulePowerEstimate from "@/components/PowerCalculation/Flow/useSchedulePowerEstimate";
import ScheduleEndFields from "./ScheduleEndFields";
import SchedulePowerSummary from "./SchedulePowerSummary";
import {
  buildScheduleEnd,
  EndMode,
  getEstimatedEndDate,
  getScheduleEndError,
  getScheduleEndNotes,
  getStoredScheduleEnd,
  isDataDrivenEnd,
  PowerEstimate,
  ScheduleEnd,
} from "./scheduleForm";
import styles from "./EditScheduleModal.module.scss";

type ScheduledStopMode = "notify" | "auto-ship" | "force-ship" | "stop";
type ScheduledStopFallback = "notify" | "force-ship";

// Fits a date and time with its time zone, so a field keeps its size whether
// it's empty or set.
const DATE_FIELD_WIDTH = 250;

// Fits the longest row label, "Power analysis".
const LABEL_WIDTH = 110;

// Auto-ship's no-clear-winner fallback defaults to shipping a variation so it's
// a hard cutoff by default. Used for both the form default and the save default
// (irrelevant fields are normalized to this on save), so switching into
// auto-ship later starts from the intended default rather than a stale value.
const DEFAULT_SCHEDULED_STOP_FALLBACK: ScheduledStopFallback = "force-ship";

// Dates as instants, empty fields dropped.
const comparableSchedule = (schedule: unknown) =>
  JSON.parse(
    JSON.stringify(schedule ?? {}, (key, value) =>
      value === null
        ? undefined
        : (key === "startAt" || key === "stopAt") && value
          ? new Date(value).getTime()
          : value,
    ),
  );

export default function EditScheduleModal({
  experiment,
  mutate,
  close,
  envs,
  stageChanges,
  focusEndPlan = false,
}: {
  experiment: ExperimentInterfaceStringDates;
  mutate: () => void;
  close: () => void;
  // Holds the changes with the page's other unsaved edits instead of saving
  // them: the schedule if it changed (null clears it), and the criteria.
  stageChanges?: (changes: {
    statusUpdateSchedule?: ExperimentInterfaceStringDates["statusUpdateSchedule"];
    decisionCriteriaId?: string;
  }) => void;
  // Opens on what happens when it ends, rather than its first field.
  focusEndPlan?: boolean;
  // Environments the experiment reaches; a scheduled start, stop or ship is
  // only offered to viewers who could run the experiment there.
  envs?: string[];
}) {
  const { hasCommercialFeature } = useUser();
  const { getExperimentMetricById } = useDefinitions();
  const { decisionFrameworkEnabled } = useOrgSettings();
  const permissionsUtil = usePermissionsUtil();
  const { getDecisionCriteria } = useRunningExperimentStatus();

  const canEditDecisionCriteria = permissionsUtil.canUpdateExperiment(
    experiment,
    {},
  );
  // A scheduled start, stop or ship needs run permission; without it only a
  // "notify" end can be chosen and a pending one cannot be re-timed or cleared.
  // Fail closed when an opener did not resolve the environments.
  const canScheduleStatusChange =
    envs !== undefined &&
    (!envs.length || permissionsUtil.canRunExperiment(experiment, envs));
  const pendingChangeLocked =
    !canScheduleStatusChange &&
    !!experiment.nextScheduledStatusUpdate &&
    scheduleStagesStatusChange(experiment.statusUpdateSchedule);

  const decisionCriteria = getDecisionCriteria(
    experiment.decisionFrameworkSettings?.decisionCriteriaId,
  );

  const [criteriaId, setCriteriaId] = useState(decisionCriteria.id);
  const [rulesFor, setRulesFor] = useState<DecisionCriteriaData | null>(null);

  // Auto-ship needs both the paid feature AND the org's decision-framework
  // toggle enabled — matches the back-end apply-time gate.
  const hasDecisionFrameworkFeature =
    hasCommercialFeature("decision-framework");
  const decisionFrameworkAvailable =
    hasDecisionFrameworkFeature &&
    (decisionFrameworkEnabled ?? DEFAULT_DECISION_FRAMEWORK_ENABLED);
  const autoShipDisabledReason = !hasDecisionFrameworkFeature
    ? "Shipping the winning variation requires the Decision Framework (available on Pro and Enterprise plans)"
    : "Enable the Decision Framework in your organization settings to ship the winning variation.";

  const defaultValues = {
    startAt: experiment.statusUpdateSchedule?.startAt ?? "",
    // Beside a data-driven end a stored date is its max run time, not the
    // "On a specific date" field.
    stopAt: experiment.statusUpdateSchedule?.endCondition
      ? ""
      : (experiment.statusUpdateSchedule?.stopAt ?? ""),
    mode: (experiment.statusUpdateSchedule?.scheduledStopPlan?.mode ??
      "notify") as ScheduledStopMode,
    tiebreakerMetricId:
      experiment.statusUpdateSchedule?.scheduledStopPlan?.tiebreakerMetricId ??
      "",
    fallback: (experiment.statusUpdateSchedule?.scheduledStopPlan?.fallback ??
      DEFAULT_SCHEDULED_STOP_FALLBACK) as ScheduledStopFallback,
    // Default the fallback target to control (the first variation) so the
    // picker is never blank.
    fallbackVariationId:
      experiment.statusUpdateSchedule?.scheduledStopPlan?.fallbackVariationId ??
      experiment.variations[0]?.id ??
      "",
  };
  const form = useForm({ defaultValues });

  const { apiCall } = useAuth();

  const now = new Date();
  const hasSchedule =
    !!experiment.statusUpdateSchedule?.startAt ||
    scheduleHasEnd(experiment.statusUpdateSchedule);
  const isApproved = !!experiment.nextScheduledStatusUpdate;
  const startAt = form.watch("startAt");
  // Its own state, so "On date" can be picked before a date is.
  const [startMode, setStartMode] = useState<"immediately" | "on-date">(
    defaultValues.startAt ? "on-date" : "immediately",
  );
  const stopAt = form.watch("stopAt");
  const mode = form.watch("mode");
  const fallback = form.watch("fallback");

  const scheduleIsInThePast = startAt && new Date(startAt) < now;
  const stopBeforeStart =
    startAt && stopAt && new Date(stopAt) <= new Date(startAt);

  const metricOptions = (experiment.goalMetrics ?? []).map((id) => ({
    value: id,
    label: getExperimentMetricById(id)?.name ?? id,
  }));
  const variationOptions = experiment.variations.map((v, i) => ({
    value: v.id,
    label: v.name || `Variation ${i}`,
  }));
  // A tiebreaker only matters when 2+ variations can qualify as winners (i.e.
  // there's more than one non-control variation to break a tie between). With a
  // single treatment there's never a tie, so hide the tiebreaker entirely.
  const showTiebreaker = experiment.variations.length > 2;
  const renderVariationOption = (variationId: string) => {
    const index = experiment.variations.findIndex((v) => v.id === variationId);
    if (index < 0) return null;
    return (
      <VariationLabel
        number={index}
        name={experiment.variations[index].name || `Variation ${index}`}
        disableTooltip
      />
    );
  };
  const renderTiebreakerField = (helper: string) => (
    <SelectField
      label={
        <>
          <Text color="text-high" weight="semibold" mb="0">
            Tiebreaker metric
          </Text>
          <Text as="div" color="text-mid" mb="0" size="sm">
            {helper}
          </Text>
        </>
      }
      value={form.watch("tiebreakerMetricId")}
      options={metricOptions}
      initialOption="None"
      onChange={(v) => form.setValue("tiebreakerMetricId", v)}
    />
  );
  const renderVariationPicker = (label: string) => (
    <SelectField
      label={
        <Text color="text-high" weight="semibold" mb="0">
          {label}
        </Text>
      }
      value={form.watch("fallbackVariationId")}
      options={variationOptions}
      formatOptionLabel={(o) => renderVariationOption(o.value)}
      onChange={(v) => form.setValue("fallbackVariationId", v)}
    />
  );
  // Verdict section for force-ship / stop: the EDF + tiebreaker only tag an
  // analytical result — they don't change what the mode actually does. Set off
  // in its own box so that distinction is clear.
  const renderVerdictSection = () => (
    <Callout status="info" icon={null} mt="4">
      <Text as="div" size="md" weight="semibold" color="text-high" mb="1">
        Record a result
      </Text>
      <Text as="div" color="text-mid" size="md" mb="3">
        Even though you have selected a forced fallback or shipped variation,
        the Decision Framework will still record metadata about whether this
        experiment was won/lost/inconclusive.
      </Text>
      {showTiebreaker && (
        <>
          <Text as="div" color="text-mid" size="md" mb="3">
            The tiebreaker metric will break ties when multiple variations
            qualify.
          </Text>
          <SelectField
            label={
              <Text color="text-high" weight="semibold" mb="0">
                Tiebreaker metric
              </Text>
            }
            value={
              decisionFrameworkAvailable ? form.watch("tiebreakerMetricId") : ""
            }
            options={metricOptions}
            initialOption="None"
            disabled={!decisionFrameworkAvailable}
            onChange={(v) => form.setValue("tiebreakerMetricId", v)}
          />
          {!decisionFrameworkAvailable && (
            <Text as="div" color="text-mid" size="sm" mt="1">
              Enable the Decision Framework in your organization settings to
              record a verdict.
            </Text>
          )}
        </>
      )}
    </Callout>
  );

  const lastPhaseStart =
    experiment.phases[experiment.phases.length - 1]?.dateStarted;
  // A duration or a max run time counts from here once the experiment runs.
  const runStart =
    experiment.status === "running" && lastPhaseStart
      ? getValidDate(lastPhaseStart)
      : null;
  // Before it runs, they count from the planned start.
  const plannedStart = startAt ? new Date(startAt) : now;
  const [storedEnd] = useState(() =>
    getStoredScheduleEnd(
      experiment.statusUpdateSchedule,
      runStart ?? plannedStart,
    ),
  );
  const [end, setEnd] = useState<ScheduleEnd>(storedEnd);
  const endMode = end.mode;
  // Fields the user has typed in keep what they typed.
  const touched = useRef({ after: false, sampleSize: false });
  const updateEnd = (changes: Partial<ScheduleEnd>) => {
    if ("after" in changes) touched.current.after = true;
    if ("sampleSize" in changes) touched.current.sampleSize = true;
    setEnd((current) => ({ ...current, ...changes }));
  };

  const { offered: powerOffered, estimate: powerEstimate } =
    useSchedulePowerEstimate(experiment);
  const identifierType = useExperimentIdentifierType(experiment);
  const estimateDays = powerEstimate?.days ?? null;
  const estimateUsers = powerEstimate?.users ?? null;
  const estimate: PowerEstimate | null =
    estimateDays !== null ? { days: estimateDays, users: estimateUsers } : null;
  const estimateBase = runStart ?? plannedStart;
  const estimatedDate = getEstimatedEndDate(estimate, estimateBase);
  // An empty field with nothing stored starts at the estimate, once. The
  // schedule never follows the analysis after that.
  useEffect(() => {
    if (estimateDays === null) return;
    setEnd((current) => ({
      ...current,
      after:
        storedEnd.mode !== "after" &&
        !touched.current.after &&
        current.after.value === null
          ? { value: estimateDays, unit: "days" }
          : current.after,
      sampleSize:
        storedEnd.mode !== "sample-size" &&
        !touched.current.sampleSize &&
        current.sampleSize === null
          ? estimateUsers
          : current.sampleSize,
    }));
  }, [estimateDays, estimateUsers, storedEnd.mode]);

  const changeEndMode = (next: EndMode) => {
    setEnd((current) => ({ ...current, mode: next }));
    const suggested = next === "on-date" ? estimatedDate : null;
    if (suggested && suggested > now) {
      suggested.setSeconds(0, 0);
      form.setValue("stopAt", suggested.toISOString());
    } else {
      form.setValue("stopAt", "");
    }
  };
  const endNotes = getScheduleEndNotes({
    end,
    stopAt,
    estimate,
    base: estimateBase,
    // The analysis's traffic rate is a plan; it says nothing once data is in.
    unitsPerDay: runStart ? null : (powerEstimate?.usersPerDay ?? null),
  });
  const endError = getScheduleEndError({ end, runStart, now });
  // Data-driven ends are released with power analysis in the experiment,
  // behind the same flag. One set elsewhere (the API) stays selectable.
  const dataDrivenEndsOn = !!useGrowthBook<AppFeatures>()?.isOn(
    "power-analysis-in-experiment",
  );
  const offerSampleSize = dataDrivenEndsOn || storedEnd.mode === "sample-size";
  // A powered end set elsewhere stays selectable where it can't be offered.
  const offerPowered = powerOffered || storedEnd.mode === "powered";
  const poweredDisabledReason =
    powerEstimate || storedEnd.mode === "powered"
      ? null
      : "Attach a power analysis to this experiment first";
  // Shipping automation is tied to a scheduled end — it never runs on a manual
  // stop — so the "when the experiment ends" controls only apply with an end date.
  const hasEndDate = endMode !== "manual";
  // Without run permission, never submit a plan that stops or ships.
  const statusChangeLocked =
    pendingChangeLocked ||
    (!canScheduleStatusChange &&
      (!!startAt || (hasEndDate && mode !== "notify")));
  // "On date" requires an actual date. Block save (rather than silently
  // discarding the shipping config on submit) if the picker was left empty.
  const startDateMissing = startMode === "on-date" && !startAt;
  const endDateMissing = endMode === "on-date" && !stopAt;
  // The back-end rejects past stops (they'd never be staged for the
  // scheduler); block save up front, including a prefilled end date that has
  // since passed — changing the plan requires committing to a new end.
  const stopInThePast =
    endMode === "on-date" && !!stopAt && new Date(stopAt) <= now;

  // What a save sends. Only the fields the chosen mode uses persist, so a stale
  // value can't resurface when the user later switches modes.
  const buildSchedule = (data: typeof defaultValues, end: ScheduleEnd) => {
    const scheduledEnd = buildScheduleEnd({
      end,
      stopAt: data.stopAt,
      stored: experiment.statusUpdateSchedule,
      storedEnd,
    });
    const hasEndDate = Object.keys(scheduledEnd).length > 0;
    if (!data.startAt && !hasEndDate) return null;
    return {
      startAt: data.startAt || undefined,
      ...scheduledEnd,
      // The stop plan only fires at a scheduled end, so a start-only schedule
      // carries none.
      ...(hasEndDate
        ? {
            scheduledStopPlan: {
              mode: data.mode,
              // Tiebreaker feeds the EDF verdict for every non-notify mode, but
              // only when the framework is available (the field is disabled and
              // shows "None" otherwise — don't silently re-persist a stale id).
              tiebreakerMetricId:
                decisionFrameworkAvailable &&
                data.mode !== "notify" &&
                data.tiebreakerMetricId
                  ? data.tiebreakerMetricId
                  : undefined,
              // Fallback only applies to auto-ship; otherwise reset to default.
              fallback:
                data.mode === "auto-ship"
                  ? data.fallback
                  : DEFAULT_SCHEDULED_STOP_FALLBACK,
              // A fallback variation is only needed when force-shipping.
              fallbackVariationId:
                data.mode === "force-ship" ||
                (data.mode === "auto-ship" && data.fallback === "force-ship")
                  ? data.fallbackVariationId
                  : undefined,
            },
          }
        : {}),
    };
  };
  // Nothing to update until the form would save something other than what it
  // opened with. Both go through the save's normalization, so an older stored
  // shape doesn't read as a change.
  const scheduleChanged = !isEqual(
    comparableSchedule(buildSchedule(form.watch(), end)),
    comparableSchedule(buildSchedule(defaultValues, storedEnd)),
  );
  const { data: criteriaData } = useApi<{
    decisionCriteria: DecisionCriteriaData[];
  }>("/decision-criteria", { shouldRun: () => decisionFrameworkAvailable });
  const criteriaOptions = [
    ...PRESET_DECISION_CRITERIAS,
    ...(criteriaData?.decisionCriteria ?? []),
  ];
  const selectedCriteria =
    criteriaOptions.find((c) => c.id === criteriaId) ?? decisionCriteria;
  const criteriaChanged =
    mode === "auto-ship" && criteriaId !== decisionCriteria.id;

  const modeHelpText = () => {
    switch (mode) {
      case "notify":
        return `The experiment keeps running ${
          isDataDrivenEnd(endMode)
            ? "once this is reached"
            : "past the end date"
        } — you'll be notified${
          decisionFrameworkAvailable ? ", with a recommendation to review" : ""
        }.`;
      case "auto-ship":
        return "Stops the experiment and rolls out the winning variation to linked features.";
      case "force-ship":
        return "Stops the experiment and rolls out this variation to linked features, regardless of results.";
      case "stop":
        return "Stops the experiment and reverts to any default feature flag values, regardless of results.";
      default: {
        const exhaustiveCheck: never = mode;
        return exhaustiveCheck;
      }
    }
  };

  return (
    <>
      {rulesFor ? (
        <DecisionCriteriaModal
          decisionCriteria={rulesFor}
          editable={false}
          mutate={() => {}}
          onClose={() => setRulesFor(null)}
        />
      ) : null}
      <ModalStandard
        trackingEventModalType="edit-schedule-modal"
        trackingEventModalSource="eid"
        open={true}
        close={close}
        header={hasSchedule ? "Edit Schedule" : "Add Schedule"}
        subheader="Schedule when this experiment starts and ends, and choose what happens automatically at the end date."
        cta={stageChanges ? "Confirm" : hasSchedule ? "Update" : "Done"}
        ctaColor="violet"
        ctaEnabled={
          (scheduleChanged || criteriaChanged) &&
          !stopBeforeStart &&
          !startDateMissing &&
          !endDateMissing &&
          !stopInThePast &&
          !endError &&
          !statusChangeLocked
        }
        size="lg"
        onOpenAutoFocus={
          focusEndPlan
            ? (e) => {
                e.preventDefault();
                document
                  .getElementById("schedule-end-plan")
                  ?.querySelector("input")
                  ?.focus();
              }
            : undefined
        }
        secondaryAction={
          isApproved && experiment.status === "draft" ? (
            <Button
              variant="ghost"
              color="red"
              onClick={async () => {
                await apiCall(`/experiment/${experiment.id}/unschedule-start`, {
                  method: "POST",
                });
                mutate();
                close();
              }}
            >
              Unschedule start
            </Button>
          ) : undefined
        }
        submit={validatedSubmit(form, async (data) => {
          const statusUpdateSchedule = buildSchedule(data, end);
          const decisionCriteriaId = criteriaChanged ? criteriaId : undefined;
          if (stageChanges) {
            stageChanges({
              ...(scheduleChanged ? { statusUpdateSchedule } : {}),
              decisionCriteriaId,
            });
            return;
          }
          await apiCall(`/experiment/${experiment.id}`, {
            method: "POST",
            body: JSON.stringify({
              statusUpdateSchedule,
              ...(decisionCriteriaId
                ? {
                    decisionFrameworkSettings: {
                      ...experiment.decisionFrameworkSettings,
                      decisionCriteriaId,
                    },
                  }
                : {}),
            }),
          });
          mutate();
        })}
      >
        <Flex direction="column" gap="4">
          <Flex direction="column" gap="1">
            <ScheduleRow
              label="Start"
              labelColor="text-high"
              labelWidth={LABEL_WIDTH}
            >
              <SelectField
                label=""
                value={startMode}
                sort={false}
                options={[
                  { value: "immediately", label: "Immediately" },
                  { value: "on-date", label: "On date" },
                ]}
                onChange={(v) => {
                  const next = v === "on-date" ? "on-date" : "immediately";
                  if (next === startMode) return;
                  setStartMode(next);
                  form.setValue("startAt", "");
                }}
                containerStyle={{ width: 150 }}
                disabled={
                  experiment.status !== "draft" || !canScheduleStatusChange
                }
                helpText={
                  experiment.status === "draft" && !canScheduleStatusChange
                    ? RUN_PERMISSION_REASON
                    : undefined
                }
              />
              {startMode === "on-date" && (
                <DatePicker
                  label=""
                  placeholder="Choose a date..."
                  date={startAt || undefined}
                  setDate={(d) =>
                    form.setValue("startAt", d ? d.toISOString() : "")
                  }
                  precision="datetime"
                  timeZone="local"
                  inputWidth={DATE_FIELD_WIDTH}
                  scheduleEndDate={stopAt || undefined}
                  disableBefore={now}
                  disabled={experiment.status !== "draft"}
                />
              )}
            </ScheduleRow>

            <Separator size="4" my="3" />

            {powerEstimate ? (
              <ScheduleRow
                label="Power analysis"
                labelColor="text-high"
                labelWidth={LABEL_WIDTH}
              >
                <SchedulePowerSummary estimate={powerEstimate} />
              </ScheduleRow>
            ) : null}

            <ScheduleEndFields
              end={end}
              updateEnd={updateEnd}
              changeMode={changeEndMode}
              stopAt={stopAt}
              setStopAt={(value) => form.setValue("stopAt", value)}
              startAt={startAt}
              now={now}
              labelWidth={LABEL_WIDTH}
              dateFieldWidth={DATE_FIELD_WIDTH}
              notes={endNotes}
              identifierType={identifierType}
              offerSampleSize={offerSampleSize}
              offerPowered={offerPowered}
              poweredDisabledReason={poweredDisabledReason}
            />
          </Flex>

          {isApproved && experiment.status === "draft" && (
            <Helpertext status="info">
              Changing the schedule cancels the scheduled start until it&apos;s
              approved again.
            </Helpertext>
          )}
          {scheduleIsInThePast && experiment.status === "draft" && (
            <Helpertext status="warning">Scheduled start has passed</Helpertext>
          )}
          {statusChangeLocked && (
            <Helpertext status="warning">{RUN_PERMISSION_REASON}</Helpertext>
          )}
          {stopBeforeStart && (
            <Helpertext status="warning">
              End date must be after the start date
            </Helpertext>
          )}
          {startDateMissing && (
            <Helpertext status="warning">Select a start date</Helpertext>
          )}
          {endDateMissing && (
            <Helpertext status="warning">Select an end date</Helpertext>
          )}
          {stopInThePast && (
            <Helpertext status="warning">
              The end date has passed — choose a future end date, or stop the
              experiment manually
            </Helpertext>
          )}
          {endError && <Helpertext status="warning">{endError}</Helpertext>}
        </Flex>

        {hasEndDate && (
          <Box>
            <Box my="4" id="schedule-end-plan">
              <SelectField
                label={
                  <Text color="text-high" weight="semibold" mb="0">
                    When the experiment ends
                  </Text>
                }
                value={mode}
                sort={false}
                options={[
                  { value: "notify", label: "Notify only — keep running" },
                  {
                    value: "auto-ship",
                    label: "Ship the winning variation",
                  },
                  {
                    value: "force-ship",
                    label: "Ship a specific variation",
                  },
                  {
                    value: "stop",
                    label: "Stop the experiment (no rollout)",
                  },
                ]}
                isOptionDisabled={(o) =>
                  "value" in o &&
                  ((o.value === "auto-ship" && !decisionFrameworkAvailable) ||
                    (o.value !== "notify" && !canScheduleStatusChange))
                }
                containerStyles={{
                  option: (base) => ({ ...base, opacity: 1 }),
                }}
                formatOptionLabel={(o) => {
                  if (o.value !== "notify" && !canScheduleStatusChange) {
                    return (
                      <Tooltip content={RUN_PERMISSION_REASON}>
                        <Box>
                          <Text color="text-disabled">{o.label}</Text>
                        </Box>
                      </Tooltip>
                    );
                  }
                  if (o.value !== "auto-ship" || decisionFrameworkAvailable) {
                    return <>{o.label}</>;
                  }
                  if (!hasDecisionFrameworkFeature) {
                    return (
                      <PremiumTooltip
                        commercialFeature="decision-framework"
                        premiumText={autoShipDisabledReason}
                      >
                        <Text color="text-disabled">{o.label}</Text>
                      </PremiumTooltip>
                    );
                  }
                  return (
                    <Tooltip content={autoShipDisabledReason}>
                      <Box>
                        <Text color="text-disabled">{o.label}</Text>
                      </Box>
                    </Tooltip>
                  );
                }}
                onChange={(v) => form.setValue("mode", v as ScheduledStopMode)}
                containerStyle={{ marginBottom: 0 }}
              />
              <Box mt="2">
                <Helpertext status="info" size="sm">
                  {modeHelpText()}
                </Helpertext>
              </Box>
            </Box>

            {mode === "auto-ship" && (
              <Box my="4">
                <SelectField
                  label={
                    <Text color="text-high" weight="semibold" mb="0">
                      Decision criteria
                    </Text>
                  }
                  value={criteriaId}
                  onChange={setCriteriaId}
                  options={criteriaOptions.map((c) => ({
                    value: c.id,
                    label: c.name,
                  }))}
                  // Each links to its rules; the menu describes them too.
                  formatOptionLabel={({ value, label }, { context }) => {
                    const criteria = criteriaOptions.find(
                      (c) => c.id === value,
                    );
                    const viewRules = criteria ? (
                      <Link
                        className={
                          context === "value"
                            ? styles.valueRules
                            : styles.optionRules
                        }
                        // The field's press opens its menu; the option's
                        // click picks it. Neither should.
                        onMouseDown={
                          context === "value"
                            ? (e) => e.stopPropagation()
                            : undefined
                        }
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setRulesFor(criteria);
                        }}
                        underline="hover"
                        style={{ whiteSpace: "nowrap" }}
                      >
                        View rules
                      </Link>
                    ) : null;
                    return (
                      <Flex align="start" justify="between" gap="3">
                        <Box minWidth="0">
                          {label}
                          {context === "menu" && criteria?.description ? (
                            <Text as="div" size="sm" color="text-mid">
                              {criteria.description}
                            </Text>
                          ) : null}
                        </Box>
                        {viewRules}
                      </Flex>
                    );
                  }}
                  sort={false}
                  disabled={!canEditDecisionCriteria}
                  containerStyle={{ marginBottom: 0 }}
                />
                {selectedCriteria.description ? (
                  <Box mt="2">
                    <Helpertext status="info" size="sm">
                      {selectedCriteria.description}
                    </Helpertext>
                  </Box>
                ) : null}
              </Box>
            )}

            {mode === "auto-ship" && (
              <>
                {showTiebreaker &&
                  renderTiebreakerField(
                    "If two variations both qualify, ship the one with the higher lift on this goal metric.",
                  )}

                <SelectField
                  label={
                    <Text color="text-high" weight="semibold" mb="0">
                      If there&apos;s no clear winner or failing health checks
                    </Text>
                  }
                  value={fallback}
                  options={[
                    { value: "notify", label: "Keep running — notify me" },
                    {
                      value: "force-ship",
                      label: "Ship a specific variation",
                    },
                  ]}
                  onChange={(v) =>
                    form.setValue("fallback", v as ScheduledStopFallback)
                  }
                />

                {fallback === "force-ship" &&
                  renderVariationPicker("Variation to ship")}
              </>
            )}

            {mode === "force-ship" && (
              <>
                {renderVariationPicker("Variation to ship")}
                {decisionFrameworkAvailable && renderVerdictSection()}
              </>
            )}

            {mode === "stop" && (
              <>{decisionFrameworkAvailable && renderVerdictSection()}</>
            )}
          </Box>
        )}
      </ModalStandard>
    </>
  );
}

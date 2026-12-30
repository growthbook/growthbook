import { ReactNode, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import {
  DecisionCriteriaData,
  ExperimentInterfaceStringDates,
} from "shared/types/experiment";
import { ExperimentAnalysisSettingsDraft } from "shared/validators";
import { hasPendingScheduledStart } from "shared/util";
import useExperimentIdentifierType from "@/hooks/useExperimentIdentifierType";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import DecisionCriteriaModal from "@/components/DecisionCriteria/DecisionCriteriaModal";
import DecisionCriteriaSelectorModal from "@/components/DecisionCriteria/DecisionCriteriaSelectorModal";
import EditScheduleModal from "@/components/Experiment/EditScheduleModal";
import PowerEntryRow from "@/components/PowerCalculation/Flow/PowerEntryRow";
import usePowerAnalysisEntry from "@/components/PowerCalculation/Flow/usePowerAnalysisEntry";
import Frame from "@/ui/Frame";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import { useDecisionMakingSummary } from "./DecisionMakingSettings";
import {
  useExperimentFieldEdit,
  useHoldEditBases,
  useStagedState,
} from "./ExperimentEdits";
import { QuickEditRow } from "./QuickEditButton";
import ScheduleEnd from "./ScheduleEnd";
import SetupFieldRow, { InfoTip } from "./SetupFieldRow";
import { scheduleDay, scheduledEnd, scheduleTimes } from "./statusSchedule";

const INNER_LABEL_WIDTH = "128px";

function Panel({ children }: { children: ReactNode }) {
  return (
    <Frame
      px="4"
      py="4"
      mb="0"
      noBackground
      style={{ backgroundColor: "var(--gray-a2)", border: "none" }}
    >
      {children}
    </Frame>
  );
}

function CriteriaName({ criteria }: { criteria: DecisionCriteriaData }) {
  return (
    <Flex align="center" gap="1">
      <Text color="text-high">{criteria.name}</Text>
      {criteria.description ? <InfoTip content={criteria.description} /> : null}
    </Flex>
  );
}

function InnerRow({
  label,
  tooltip,
  children,
}: {
  label: string;
  tooltip?: string;
  children: ReactNode;
}) {
  return (
    <Flex align="start" gap="3" wrap="wrap">
      <Flex align="center" gap="1" flexShrink="0" width={INNER_LABEL_WIDTH}>
        <Text color="text-high" whiteSpace="nowrap">
          {label}
        </Text>
        {tooltip ? <InfoTip content={tooltip} /> : null}
      </Flex>
      <Box flexGrow="1" flexBasis="0" minWidth="200px">
        {children}
      </Box>
    </Flex>
  );
}

// The Analysis Plan's schedule and decision rows, each edited in a dialog
// that stages with the plan.
export default function DecisionPlan({
  experiment: plan,
  stage,
  canEdit,
  canEditSchedule,
  mutate,
  envs,
}: {
  // With the plan's staged settings.
  experiment: ExperimentInterfaceStringDates;
  stage: (changes: ExperimentAnalysisSettingsDraft) => void;
  canEdit: boolean;
  canEditSchedule: boolean;
  mutate: () => void;
  // Environments the experiment reaches; the schedule dialog gates on them.
  envs: string[];
}) {
  const permissionsUtil = usePermissionsUtil();
  // Held with the page's other edits until it saves; null clears it.
  const [stagedSchedule, setStagedSchedule] = useStagedState<{
    schedule: ExperimentInterfaceStringDates["statusUpdateSchedule"];
  } | null>("analysis-plan:schedule", null);
  useExperimentFieldEdit("schedule", !!stagedSchedule, plan, {
    label: "Schedule",
    statusBound: true,
    fields: () => ({ statusUpdateSchedule: stagedSchedule?.schedule ?? null }),
    onSaved: () => setStagedSchedule(null),
    discard: () => setStagedSchedule(null),
  });
  const experiment = stagedSchedule
    ? { ...plan, statusUpdateSchedule: stagedSchedule.schedule }
    : plan;
  const summary = useDecisionMakingSummary(experiment);
  const [editing, setEditing] = useState<
    "schedule" | "endPlan" | "criteria" | "rules" | null
  >(null);
  useHoldEditBases(editing !== null);

  const scheduleEditable =
    canEditSchedule && permissionsUtil.canUpdateExperiment(experiment, {});
  const close = () => setEditing(null);
  const times = scheduleTimes(experiment);
  const scheduled = !!(times.starts || times.ends);
  const runningSince =
    experiment.status === "running"
      ? experiment.phases.at(-1)?.dateStarted
      : undefined;
  // The schedule's Power row, or null when there is nothing to show in it.
  const powerEntry = usePowerAnalysisEntry({
    experiment: plan,
    editable:
      canEdit && plan.status === "draft" && !hasPendingScheduledStart(plan),
    mutate,
  });
  // With a Power row the panel is a list of rows even when nothing is
  // scheduled, so the three line up.
  const asRows = scheduled || !!powerEntry;
  const hasEnd = !!scheduledEnd(experiment.statusUpdateSchedule);
  const identifierType = useExperimentIdentifierType(experiment);

  return (
    <>
      {editing === "schedule" || editing === "endPlan" ? (
        <EditScheduleModal
          focusEndPlan={editing === "endPlan"}
          experiment={experiment}
          mutate={mutate}
          envs={envs}
          close={close}
          stageChanges={(changes) => {
            if ("statusUpdateSchedule" in changes) {
              setStagedSchedule({ schedule: changes.statusUpdateSchedule });
            }
            if (changes.decisionCriteriaId) {
              stage({
                decisionFrameworkSettings: {
                  ...experiment.decisionFrameworkSettings,
                  decisionCriteriaId: changes.decisionCriteriaId,
                },
              });
            }
          }}
        />
      ) : null}
      {editing === "criteria" && summary ? (
        <DecisionCriteriaSelectorModal
          initialCriteria={summary.decisionCriteria}
          stageChanges={(decisionCriteriaId) => {
            if (decisionCriteriaId === summary.decisionCriteria.id) return;
            stage({
              decisionFrameworkSettings: {
                ...experiment.decisionFrameworkSettings,
                decisionCriteriaId,
              },
            });
          }}
          onSubmit={close}
          onClose={close}
        />
      ) : null}
      {editing === "rules" && summary ? (
        <DecisionCriteriaModal
          decisionCriteria={summary.decisionCriteria}
          editable={false}
          mutate={() => {}}
          onClose={close}
        />
      ) : null}

      <SetupFieldRow
        label="Schedule"
        content="panel"
        labelAlign={asRows ? "top" : "center"}
      >
        <Panel>
          <Flex direction="column" gap="3">
            <QuickEditRow
              label="Edit schedule"
              onEdit={scheduleEditable ? () => setEditing("schedule") : null}
              align={asRows ? "start" : "center"}
            >
              {asRows ? (
                <Flex direction="column" gap="3" flexGrow="1">
                  <InnerRow label={times.started ? "Started" : "Starts"}>
                    <Text color="text-high">
                      {runningSince
                        ? scheduleDay(runningSince)
                        : (times.starts ?? "Manually")}
                    </Text>
                  </InnerRow>
                  <InnerRow label={times.ended ? "Ended" : "Ends"}>
                    <ScheduleEnd
                      experiment={experiment}
                      fallback={times.ends ?? "Manually"}
                      identifierType={identifierType}
                    />
                  </InnerRow>
                </Flex>
              ) : (
                <Text color="text-high">Starts and ends manually.</Text>
              )}
            </QuickEditRow>
            {/* Outside the schedule's click-to-edit row. */}
            {powerEntry ? (
              <InnerRow label="Power">
                <PowerEntryRow
                  entry={powerEntry}
                  endType={experiment.statusUpdateSchedule?.endCondition?.type}
                  onEditSchedule={
                    scheduleEditable ? () => setEditing("schedule") : undefined
                  }
                />
              </InnerRow>
            ) : null}
          </Flex>
        </Panel>
      </SetupFieldRow>

      {summary ? (
        <SetupFieldRow label="Decision" content="panel">
          <Panel>
            <Flex direction="column" gap="3">
              <InnerRow label="Decision criteria">
                {canEdit ? (
                  <QuickEditRow
                    label="Edit decision criteria"
                    onEdit={() => setEditing("criteria")}
                  >
                    <CriteriaName criteria={summary.decisionCriteria} />
                  </QuickEditRow>
                ) : (
                  <Link onClick={() => setEditing("rules")}>
                    <CriteriaName criteria={summary.decisionCriteria} />
                  </Link>
                )}
              </InnerRow>
              <InnerRow
                label="At end"
                tooltip="What happens when the experiment reaches its scheduled end."
              >
                {/* The plan only runs at a scheduled end. */}
                {hasEnd ? (
                  <QuickEditRow
                    label="Edit end of experiment"
                    onEdit={
                      scheduleEditable ? () => setEditing("endPlan") : null
                    }
                  >
                    <Flex direction="column" gap="1" minWidth="0">
                      <Text as="div" color="text-high">
                        {summary.endSummary}
                      </Text>
                      {summary.endDetails.map((detail, i) => (
                        <Text as="div" color="text-high" key={i}>
                          {detail}
                        </Text>
                      ))}
                    </Flex>
                  </QuickEditRow>
                ) : (
                  <Text color="text-high">
                    You choose what happens when you stop the experiment.
                  </Text>
                )}
              </InnerRow>
            </Flex>
          </Panel>
        </SetupFieldRow>
      ) : null}
    </>
  );
}

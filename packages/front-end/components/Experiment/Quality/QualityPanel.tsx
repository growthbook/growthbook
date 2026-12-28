import { ReactNode, useEffect, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import {
  PiCaretDown,
  PiCaretUp,
  PiCheck,
  PiCircleDashed,
  PiCircleHalfFill,
  PiInfo,
  PiPencilSimple,
  PiTrendUp,
  PiWarningCircle,
  PiX,
} from "react-icons/pi";
import {
  ExperimentQualityCheckResult,
  ExperimentQualityScoreResult,
  ExperimentQualitySectionResult,
  QUALITY_CHECK_PASS_THRESHOLD,
  getQualityImprovements,
  getQualitySummaryKey,
  getQualitySummaryTemplate,
} from "shared/enterprise";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { date } from "shared/dates";
import Collapse, { CollapseTrigger } from "@/ui/Collapse";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import {
  DropdownMenu,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useAuth } from "@/services/auth";
import { useSheetClose } from "@/components/CollapsiblePanelLayout";
import QualityDonut from "./QualityDonut";
import OverrideScoreModal from "./OverrideScoreModal";
import { getBandDisplay } from "./qualityDisplay";
import {
  QualityFixTargets,
  describeQualityFix,
  getQualityFixAction,
} from "./qualityFixes";
import styles from "./Quality.module.scss";

const MAX_FIXES = 5;
// How long to wait for re-run AI verdicts before saying they're still running
const RECHECK_POLL_MS = 90_000;
const RECHECK_TICK_MS = 5000;

const rounded = (points: number) => Math.round(points);

function Disclosure({
  open,
  setOpen,
  header,
  children,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  header: ReactNode;
  children: ReactNode;
}) {
  return (
    <Box className={styles.panel}>
      <CollapseTrigger open={open} onOpenChange={setOpen}>
        <Flex align="center" gap="2" flexGrow="1" minWidth="0">
          {header}
        </Flex>
      </CollapseTrigger>
      <Collapse open={open}>
        <Box px="4" pb="3">
          {children}
        </Box>
      </Collapse>
    </Box>
  );
}

export function CheckMark({ check }: { check: ExperimentQualityCheckResult }) {
  if (!check.applicable) {
    return <Text color="text-low">–</Text>;
  }
  if (check.score === null) {
    return (
      <PiCircleDashed color="var(--gray-9)" role="img" aria-label="Pending" />
    );
  }
  if (check.score >= 0.999) {
    return <PiCheck color="var(--green-11)" role="img" aria-label="Passed" />;
  }
  if (check.score >= QUALITY_CHECK_PASS_THRESHOLD) {
    return (
      <PiCircleHalfFill
        color="var(--green-11)"
        role="img"
        aria-label="Partly passed"
      />
    );
  }
  if (check.score > 0) {
    return (
      <PiWarningCircle
        color="var(--red-11)"
        role="img"
        aria-label="Partly failed"
      />
    );
  }
  return <PiX color="var(--red-11)" role="img" aria-label="Failed" />;
}

function CheckDetail({
  check,
  targets,
  implementationId,
  aiDate,
}: {
  check: ExperimentQualityCheckResult;
  targets: QualityFixTargets;
  implementationId: string;
  aiDate: string | null;
}) {
  const fix = getQualityFixAction(check, targets, implementationId);
  const evidence = [
    check.evidence?.user ? `by ${check.evidence.user}` : "",
    check.evidence?.date ? `on ${date(check.evidence.date)}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <Box className={styles.checkDetail}>
      <Flex justify="between" gap="2">
        <Text size="sm" color="text-mid">
          {check.score === null
            ? "Not scored"
            : `${rounded(check.earnedPoints)}/${rounded(check.possiblePoints)} pts`}
        </Text>
        {check.type === "ai" && aiDate ? (
          <Text size="sm" color="text-low">
            AI · {aiDate}
          </Text>
        ) : null}
      </Flex>
      {check.reason ? (
        <Text as="p" size="sm" mb="0">
          {check.reason.replace(/\.$/, "")}
          {evidence ? `, ${evidence}` : ""}.
        </Text>
      ) : null}
      {fix ? (
        <Box mt="1">
          <Link onClick={fix.onClick}>{fix.label}</Link>
        </Box>
      ) : null}
    </Box>
  );
}

function SectionRow({
  section,
  scored,
  aiError,
  targets,
  implementationId,
  aiDate,
}: {
  section: ExperimentQualitySectionResult;
  // Before the start, points aren't shown
  scored: boolean;
  // The last AI run failed, so unscored AI checks have an error to show
  aiError: boolean;
  targets: QualityFixTargets;
  implementationId: string;
  aiDate: string | null;
}) {
  const [open, setOpen] = useState(false);
  const failing = (check: ExperimentQualityCheckResult) =>
    check.applicable &&
    (check.score === null
      ? aiError
      : check.score < QUALITY_CHECK_PASS_THRESHOLD);
  // Failing checks start open, so what's wrong reads without a click
  const [closedChecks, setClosedChecks] = useState<Set<string>>(new Set());
  const fill =
    section.possiblePoints > 0
      ? (section.earnedPoints / section.possiblePoints) * 100
      : 0;

  if (!section.applicable) {
    const tooltip =
      section.key === "process"
        ? {
            title: "Scored when the experiment stops",
            body: "Process checks look at what happened while it ran, like whether settings changed or it stopped early.",
          }
        : {
            title: "Nothing to score yet",
            body: "None of this section's checks apply to the experiment yet.",
          };
    return (
      <Box className={styles.section}>
        <div className={styles.sectionTrigger} aria-disabled="true">
          <Flex align="center" gap="1">
            <Text color="text-low" weight="semibold">
              {section.label}
            </Text>
            <Tooltip
              content={
                <>
                  <strong>{tooltip.title}</strong>
                  <br />
                  {tooltip.body}
                </>
              }
            >
              <PiInfo
                tabIndex={0}
                aria-label={tooltip.title}
                color="var(--gray-10)"
              />
            </Tooltip>
          </Flex>
          <div className={styles.bar} />
          <span />
          <span />
        </div>
      </Box>
    );
  }

  return (
    <Box className={styles.section}>
      <button
        type="button"
        className={styles.sectionTrigger}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Text weight="semibold">{section.label}</Text>
        <div className={styles.bar}>
          <div className={styles.barFill} style={{ width: `${fill}%` }} />
        </div>
        <span className={styles.points}>
          {scored
            ? `${rounded(section.earnedPoints)}/${rounded(section.possiblePoints)}`
            : ""}
        </span>
        {open ? <PiCaretUp /> : <PiCaretDown />}
      </button>
      <Collapse open={open}>
        <Flex direction="column" px="5" pb="3">
          {section.checks.map((check) => {
            const label = (
              <Text
                color={check.applicable ? "text-high" : "text-low"}
                weight={failing(check) ? "semibold" : "regular"}
              >
                {check.label}
              </Text>
            );
            if (!failing(check)) {
              return (
                <div key={check.key} className={styles.checkRow}>
                  {label}
                  <CheckMark check={check} />
                </div>
              );
            }
            const expanded = !closedChecks.has(check.key);
            return (
              <Box key={check.key}>
                <button
                  type="button"
                  className={styles.checkRow}
                  aria-expanded={expanded}
                  onClick={() =>
                    setClosedChecks((closed) => {
                      const next = new Set(closed);
                      if (expanded) next.add(check.key);
                      else next.delete(check.key);
                      return next;
                    })
                  }
                >
                  {label}
                  <CheckMark check={check} />
                </button>
                {expanded ? (
                  <CheckDetail
                    check={check}
                    targets={targets}
                    implementationId={implementationId}
                    aiDate={aiDate}
                  />
                ) : null}
              </Box>
            );
          })}
        </Flex>
      </Collapse>
    </Box>
  );
}

export default function QualityPanel({
  experiment,
  result,
  mutate,
  targets,
  implementationId,
}: {
  experiment: ExperimentInterfaceStringDates;
  result: ExperimentQualityScoreResult;
  mutate: () => void;
  targets: QualityFixTargets;
  implementationId: string;
}) {
  const permissionsUtil = usePermissionsUtil();
  const { apiCall } = useAuth();
  const draft = experiment.status === "draft";
  const [fixesOpen, setFixesOpen] = useState(draft);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideModal, setOverrideModal] = useState(false);

  const canOverride =
    !draft &&
    !experiment.archived &&
    permissionsUtil.canUpdateExperiment(experiment, {});
  const override = result.override;
  const score = draft ? null : result.score;
  const band = score === null ? null : getBandDisplay(score);

  const fixes = getQualityImprovements(result).slice(0, MAX_FIXES);
  const reachable =
    result.computedScore === null
      ? null
      : Math.min(
          100,
          Math.round(
            result.computedScore + fixes.reduce((sum, f) => sum + f.gain, 0),
          ),
        );

  const stored = experiment.qualityScore?.summary;
  const summary =
    stored && stored.key === getQualitySummaryKey(result)
      ? stored.text
      : getQualitySummaryTemplate(result);
  const aiDate = experiment.aiQualityResults?.dateComputed
    ? date(experiment.aiQualityResults.dateComputed)
    : null;

  const verdictsDate = experiment.aiQualityResults?.dateComputed ?? null;
  const [recheckState, setRecheck] = useState<
    | { status: "running"; since: typeof verdictsDate }
    | { status: "slow" | "error"; message?: string }
    | null
  >(null);
  // Done once new verdicts arrive
  const aiError = experiment.aiQualityResults?.error;
  const recheck =
    recheckState?.status === "running" && verdictsDate !== recheckState.since
      ? aiError
        ? { status: "error" as const, message: `AI scoring failed: ${aiError}` }
        : { status: "done" as const, message: undefined }
      : recheckState;
  // Verdicts come from a queued job: each re-check, and pending verdicts on
  // open, get a window of polling
  const pollWindow =
    recheck?.status === "running"
      ? recheckState
      : result.pending
        ? "pending"
        : null;
  useEffect(() => {
    if (!pollWindow) return;
    let ticks = 0;
    const timer = window.setInterval(() => {
      ticks += 1;
      if (ticks * RECHECK_TICK_MS > RECHECK_POLL_MS) {
        window.clearInterval(timer);
        setRecheck((r) => (r?.status === "running" ? { status: "slow" } : r));
      } else {
        mutate();
      }
    }, RECHECK_TICK_MS);
    return () => window.clearInterval(timer);
  }, [pollWindow, mutate]);
  const recheckAI = targets.recheckAI
    ? async () => {
        setRecheck({ status: "running", since: verdictsDate });
        try {
          await targets.recheckAI?.();
        } catch (e) {
          setRecheck({
            status: "error",
            message:
              e instanceof Error ? e.message : "Couldn't re-run the AI checks.",
          });
        }
      }
    : null;
  const closeSheet = useSheetClose();
  const panelTargets: QualityFixTargets = {
    ...targets,
    // On a phone the rail is a sheet over the Setup tab
    openSetup: (id) => {
      closeSheet?.();
      targets.openSetup(id);
    },
    recheckAI: recheck?.status === "running" ? null : recheckAI,
  };

  const submitOverride = async (body: {
    score: number | null;
    reason?: string;
  }) => {
    await apiCall(
      `/experiment-quality-score/experiment/${experiment.id}/override`,
      { method: "POST", body: JSON.stringify(body) },
    );
    mutate();
  };

  return (
    <Flex direction="column">
      {overrideModal ? (
        <OverrideScoreModal
          result={result}
          close={() => setOverrideModal(false)}
          submit={submitOverride}
        />
      ) : null}
      <Box px="5" pt="4" pb="4" position="relative">
        {canOverride ? (
          <Box position="absolute" top="3" right="4">
            <DropdownMenu
              trigger={
                <MoreMenuTrigger label="Quality score actions" size="sm" />
              }
              menuPlacement="end"
            >
              <DropdownMenuItem onClick={() => setOverrideModal(true)}>
                {override ? "Edit override" : "Override score"}
              </DropdownMenuItem>
              {override ? (
                <DropdownMenuItem
                  onClick={() => submitOverride({ score: null })}
                >
                  Remove override
                </DropdownMenuItem>
              ) : null}
              {recheckAI ? (
                <DropdownMenuItem
                  disabled={recheck?.status === "running"}
                  onClick={recheckAI}
                >
                  Re-run AI checks
                </DropdownMenuItem>
              ) : null}
            </DropdownMenu>
          </Box>
        ) : null}
        <Flex direction="column" align="center" gap="2">
          <QualityDonut
            score={score}
            ghostTo={fixesOpen && !override && !draft ? reachable : null}
          />
          {band ? (
            <Tooltip
              enabled={!!override?.reason}
              content={
                override ? (
                  <>
                    “{override.reason}”
                    <br />
                    Overridden
                    {override.userName ? ` by ${override.userName}` : ""}
                    {override.dateOverridden
                      ? ` · ${date(override.dateOverridden)}`
                      : ""}
                  </>
                ) : null
              }
            >
              <span tabIndex={override?.reason ? 0 : undefined}>
                <Text weight="semibold" size="sm">
                  <span style={{ color: band.text }}>{band.label}</span>
                  {override ? (
                    <Text color="text-mid"> · Overridden</Text>
                  ) : null}
                </Text>
              </span>
            </Tooltip>
          ) : null}
          <Box maxWidth="250px">
            <Text as="p" align="center" mb="0">
              {draft
                ? `Scored once the experiment starts.${fixes.length ? " Fix these first." : ""}`
                : summary}
            </Text>
          </Box>
          <Box role="status" aria-live="polite">
            {recheck ? (
              <HelperText
                size="sm"
                status={
                  recheck.status === "done"
                    ? "success"
                    : recheck.status === "error"
                      ? "error"
                      : "info"
                }
              >
                {recheck.status === "running"
                  ? "Re-running AI checks…"
                  : recheck.status === "done"
                    ? "AI checks updated."
                    : recheck.status === "slow"
                      ? "AI checks are still running. They'll show here when they finish."
                      : recheck.message}
              </HelperText>
            ) : null}
          </Box>
        </Flex>
        <Flex direction="column" gap="2" mt="4">
          {override && result.computedScore !== null ? (
            <Disclosure
              open={overrideOpen}
              setOpen={setOverrideOpen}
              header={
                <>
                  <PiPencilSimple />
                  <Text>
                    Calculated <strong>{result.computedScore}</strong>
                    <span
                      style={{
                        color: getBandDisplay(result.computedScore).text,
                      }}
                    >
                      {" "}
                      · {getBandDisplay(result.computedScore).label}
                    </span>
                  </Text>
                </>
              }
            >
              <Box pl="5">
                <Text as="p" size="sm" color="text-mid" mb="1">
                  Overridden
                  {override.userName ? ` by ${override.userName}` : ""}
                  {override.dateOverridden
                    ? ` · ${date(override.dateOverridden)}`
                    : ""}
                </Text>
                {override.reason ? (
                  <Text as="p" size="sm" mb="0">
                    “{override.reason}”
                  </Text>
                ) : null}
              </Box>
            </Disclosure>
          ) : null}
          {override && result.computedScore === null ? (
            <Box>
              <Text as="p" size="sm" color="text-mid" mb="1">
                Overridden
                {override.userName ? ` by ${override.userName}` : ""}
                {override.dateOverridden
                  ? ` · ${date(override.dateOverridden)}`
                  : ""}
              </Text>
              {override.reason ? (
                <Text as="p" size="sm" mb="0">
                  “{override.reason}”
                </Text>
              ) : null}
            </Box>
          ) : null}
          {fixes.length ? (
            <Disclosure
              open={fixesOpen}
              setOpen={setFixesOpen}
              header={
                <>
                  <PiTrendUp />
                  {draft ? (
                    <Text weight="semibold">
                      {fixes.length} {fixes.length === 1 ? "way" : "ways"} to
                      improve
                    </Text>
                  ) : (
                    <Text>
                      <strong>
                        {fixes.length} {fixes.length === 1 ? "fix" : "fixes"}
                      </strong>{" "}
                      to reach{" "}
                      <span className={styles.reachable}>{reachable}</span>
                    </Text>
                  )}
                </>
              }
            >
              <Flex direction="column" gap="2">
                {fixes.map((check) => {
                  const fix = getQualityFixAction(
                    check,
                    panelTargets,
                    implementationId,
                  );
                  const content = (
                    <>
                      <span>{describeQualityFix(check)}</span>
                      {draft ? null : (
                        <span className={styles.gain}>
                          +{rounded(check.gain)}
                        </span>
                      )}
                    </>
                  );
                  return fix ? (
                    <button
                      key={check.key}
                      type="button"
                      className={styles.fix}
                      onClick={fix.onClick}
                    >
                      {content}
                    </button>
                  ) : (
                    <Flex key={check.key} justify="between" gap="3">
                      {content}
                    </Flex>
                  );
                })}
              </Flex>
            </Disclosure>
          ) : null}
        </Flex>
      </Box>
      {result.sections
        .filter((s) => s.enabled)
        .map((section) => (
          <SectionRow
            key={section.key}
            section={section}
            scored={!draft}
            aiError={!!experiment.aiQualityResults?.error}
            targets={panelTargets}
            implementationId={implementationId}
            aiDate={aiDate}
          />
        ))}
      <Box px="5" py="4" className={styles.section}>
        <Link href="/settings/experiment-quality">
          How the score is calculated
        </Link>
      </Box>
    </Flex>
  );
}

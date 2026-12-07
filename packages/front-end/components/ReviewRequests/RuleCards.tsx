import { createContext, ReactNode, useContext, useMemo, useState } from "react";
import clsx from "clsx";
import { Box, Flex, Theme } from "@radix-ui/themes";
import { PiChatCircle } from "react-icons/pi";
import type { FeatureInterface, FeatureRule } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import type { Environment } from "shared/types/organization";
import type {
  RampScheduleInterface,
  SafeRolloutInterface,
} from "shared/validators";
import { getRulesForEnvironment } from "shared/util";
import { useContextualBandits } from "@/hooks/useContextualBandits";
import type { ConflictBanner } from "@/services/rule-conflicts";
import RuleCard, { RuleHeader } from "@/components/Features/RuleCard";
import {
  getRuleMetaInfo,
  RuleDetails,
  RuleScheduleRow,
  RuleTitle,
} from "@/components/Features/Rule";
import {
  type SavedGroupsForConflicts,
  useRuleConflictBanners,
  useSavedGroupsForConflicts,
} from "@/components/Features/useRuleConflicts";
import RampScheduleBadge from "@/components/RampSchedule/RampScheduleBadge";
import RampTimeline from "@/components/RampSchedule/RampTimeline";
import { ChangedRuleFields } from "@/components/Features/RuleField";
import cornerStyles from "@/components/Features/CornerActions.module.scss";
import SafeRolloutSnapshotProvider from "@/components/SafeRollout/SnapshotProvider";
import Badge from "@/ui/Badge";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import {
  changedRuleFields,
  groupUnchanged,
  ruleNumbers,
  RuleRow,
  RuleStatus,
} from "./ruleDiff";
import type { ReviewVersions } from "./utils";
import styles from "./ReviewChanges.module.scss";

export const RULE_TYPE_LABEL: Record<FeatureRule["type"], string> = {
  force: "Force rule",
  rollout: "Percentage rollout",
  experiment: "Experiment",
  "experiment-ref": "Experiment",
  "contextual-bandit-ref": "Contextual Bandit",
  "safe-rollout": "Safe rollout",
};

const STATUS_PILL: Partial<
  Record<
    RuleStatus,
    { label: string; color: "orange" | "green" | "red" | "gray" }
  >
> = {
  changed: { label: "Changed", color: "orange" },
  new: { label: "New", color: "green" },
  removed: { label: "Removed", color: "red" },
  moved: { label: "Moved", color: "gray" },
};

export function StatusPill({ status }: { status: RuleStatus }) {
  const pill = STATUS_PILL[status];
  if (!pill) return null;
  return (
    <Badge label={pill.label} color={pill.color} size="xs" radius="small" />
  );
}

export function CommentButton({
  count,
  onClick,
  on = "this rule",
}: {
  count: number;
  onClick: () => void;
  // What the comments are about, for the button's name.
  on?: string;
}) {
  return (
    <button
      type="button"
      className={clsx(styles.commentBtn, count > 0 && styles.commentBtnHas)}
      aria-label={
        count
          ? `${count} comment${count === 1 ? "" : "s"} on ${on}`
          : `Comment on ${on}`
      }
      title={count ? `${count} comment${count === 1 ? "" : "s"}` : "Comment"}
      onClick={onClick}
    >
      <PiChatCircle size={12} />
      {count > 0 && <span>{count}</span>}
    </button>
  );
}

function CommentButtonSpace({ count }: { count: number }) {
  return (
    <span className={styles.commentBtn}>
      <PiChatCircle size={12} />
      {count > 0 && <span>{count}</span>}
    </span>
  );
}

export function Pair({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <div className={styles.pair}>
      <Box minWidth="0">{left}</Box>
      <Box minWidth="0">{right}</Box>
    </div>
  );
}

// A finished simple schedule is its line alone; any other draws a timeline.
const hasTimeline = (rs: RampScheduleInterface | undefined): boolean =>
  !!rs && !(rs.steps.length === 0 && rs.status === "completed");

export type Versions = ReviewVersions;

const sideLabel = (versions: Versions, side: "before" | "after") =>
  side === "before"
    ? `${versions.beforeLabel} · ${versions.before}`
    : `${versions.afterLabel} · ${versions.after}`;

// Stays in view under the page's tabs while its section scrolls past.
export function PairHead({ versions }: { versions: Versions }) {
  return (
    <div className={styles.pairHead}>
      <Pair
        left={
          <Text size="md" weight="medium" color="text-mid">
            {sideLabel(versions, "before")}
          </Text>
        }
        right={
          <Text size="md" weight="medium" color="text-mid">
            {sideLabel(versions, "after")}
          </Text>
        }
      />
    </div>
  );
}

function Ghost({ no, children }: { no: number | null; children: ReactNode }) {
  return (
    <Box className={styles.ghost}>
      <Flex align="center" gap="2">
        {no !== null && <Badge label={<>{no}</>} radius="full" color="gray" />}
        <Text color="text-low">{children}</Text>
      </Flex>
    </Box>
  );
}

export type RuleSide = {
  feature: FeatureInterface;
  // Its number on the card: its place among all the flag's rules.
  no: (ruleId: string) => number | null;
  isDraft: boolean;
  // The rule's ramp or schedule on this side.
  rampSchedule: (ruleId: string) => RampScheduleInterface | undefined;
  // The revision whose project scope this side's rules deliver under, when
  // it is not the live flag's.
  revision?: FeatureRevisionInterface | null;
};

export type RulesContext = {
  env: string;
  environments: Environment[];
  experimentsMap: Map<string, ExperimentInterfaceStringDates>;
  safeRolloutsMap: Map<string, SafeRolloutInterface>;
  before: RuleSide;
  after: RuleSide;
  // A holdout takes the first rule number.
  holdoutAbove: boolean;
  mutate: () => void;
};

// Each side's saved groups, loaded once for every environment's cards.
const ConflictGroups = createContext<Record<
  "before" | "after",
  SavedGroupsForConflicts
> | null>(null);

export function RuleConflictGroups({
  before,
  after,
  children,
}: {
  before: FeatureRule[];
  after: FeatureRule[];
  children: ReactNode;
}) {
  const b = useSavedGroupsForConflicts(before);
  const a = useSavedGroupsForConflicts(after);
  const value = useMemo(
    () => ({
      before: b,
      after: a,
    }),
    // Each member is stable; the pair holding them is not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      b.savedGroupConflictMap,
      b.getMissingSavedGroupIds,
      a.savedGroupConflictMap,
      a.getMissingSavedGroupIds,
    ],
  );
  return (
    <ConflictGroups.Provider value={value}>{children}</ConflictGroups.Provider>
  );
}

const NO_GROUPS: SavedGroupsForConflicts = {
  savedGroupConflictMap: new Map(),
  getMissingSavedGroupIds: () => [],
};

type SideConflicts = {
  banners: Map<string, ConflictBanner[]>;
  missingSavedGroupIds: (rule: FeatureRule) => string[];
};

function useSideConflicts(
  ctx: RulesContext,
  which: "before" | "after",
): SideConflicts {
  const side = ctx[which];
  const groups = useContext(ConflictGroups)?.[which] ?? NO_GROUPS;
  const rules = side.feature.rules;
  const items = useMemo(
    () => getRulesForEnvironment(rules, ctx.env),
    [rules, ctx.env],
  );
  const banners = useRuleConflictBanners({
    feature: side.feature,
    draftRevision: side.revision,
    items,
    experimentsMap: ctx.experimentsMap,
    holdoutAbove: ctx.holdoutAbove,
    environment: ctx.env,
    savedGroupConflictMap: groups.savedGroupConflictMap,
  });
  return { banners, missingSavedGroupIds: groups.getMissingSavedGroupIds };
}

function ReviewRuleCard({
  rule,
  side,
  status,
  ctx,
  conflicts,
  comment,
  commentHere,
  anchored,
  live = false,
  changed = [],
}: {
  rule: FeatureRule;
  side: RuleSide;
  status: RuleStatus;
  ctx: RulesContext;
  conflicts: SideConflicts;
  // The live side of a pair: greyed, so the draft side reads first.
  live?: boolean;
  // The rows that changed, by label: red on the live side, green on the draft.
  changed?: string[];
  // The after side's; the before side keeps its room, so both titles wrap
  // alike.
  comment?: { count: number; onClick: () => void } | null;
  // Where the change is commented on: the after side, or the live side of a
  // removed rule.
  commentHere: boolean;
  anchored?: boolean;
}) {
  const { contextualBanditsMap } = useContextualBandits();
  const linkedExperiment =
    rule.type === "experiment-ref"
      ? ctx.experimentsMap.get(rule.experimentId)
      : undefined;
  const linkedContextualBandit =
    rule.type === "contextual-bandit-ref"
      ? contextualBanditsMap?.get(rule.contextualBanditId)
      : undefined;
  const safeRollout =
    rule.type === "safe-rollout"
      ? ctx.safeRolloutsMap.get(rule.safeRolloutId)
      : undefined;
  const rampSchedule = side.rampSchedule(rule.id);
  const banners = conflicts.banners.get(rule.id) ?? [];
  const info = getRuleMetaInfo({
    rule,
    experimentsMap: ctx.experimentsMap,
    linkedContextualBandit,
    isDraft: side.isDraft,
    rampSchedule,
    unreachable: banners.some((b) => b.isUnreachable),
    conflictBanners: banners,
    missingSavedGroupIds: conflicts.missingSavedGroupIds(rule),
  });
  const highlight = useMemo(
    () =>
      changed.length
        ? {
            labels: new Set(changed),
            className: live ? styles.diffOld : styles.diffNew,
          }
        : null,
    [changed, live],
  );
  // One type step denser than on the Feature Flag page: two of these sit
  // side by side, under headings no larger than the page's own card titles.
  const card = (
    <Theme
      scaling="90%"
      hasBackground={false}
      data-review-rule={commentHere ? rule.id : undefined}
      className={clsx(
        cornerStyles.noRoom,
        anchored && styles.anchored,
        live && styles.live,
      )}
    >
      <RuleCard
        readOnly
        index={side.no(rule.id) ?? 0}
        // Old reads red and new green, as in a diff; a rule that did not
        // change keeps its own state colour.
        sideColor={
          status === "same" ? info.sideColor : live ? "removed" : "active"
        }
        ribbon={info.callout}
        header={
          <RuleHeader
            title={
              <>
                <RuleTitle
                  rule={rule}
                  linkedExperiment={linkedExperiment}
                  linkedContextualBandit={linkedContextualBandit}
                />
                {rampSchedule && (
                  <RampScheduleBadge
                    rs={rampSchedule}
                    simpleSchedule={rampSchedule.steps.length === 0}
                    featureRuleContext
                  />
                )}
              </>
            }
            gap="3"
            actions={
              <Flex
                align="center"
                gap="3"
                aria-hidden={commentHere ? undefined : true}
                style={commentHere ? undefined : { visibility: "hidden" }}
              >
                <StatusPill status={status} />
                {comment &&
                  (commentHere ? (
                    <CommentButton {...comment} />
                  ) : (
                    <CommentButtonSpace count={comment.count} />
                  ))}
              </Flex>
            }
          />
        }
      >
        <ChangedRuleFields.Provider value={highlight}>
          <RuleDetails
            rule={rule}
            feature={side.feature}
            environments={ctx.environments}
            environment={ctx.env}
            experimentsMap={ctx.experimentsMap}
            safeRollout={safeRollout}
            rampSchedule={rampSchedule}
          >
            {rampSchedule && (
              <Box mt="4">
                <RuleScheduleRow rampSchedule={rampSchedule} />
                {hasTimeline(rampSchedule) && (
                  <RampTimeline rs={rampSchedule} compact />
                )}
              </Box>
            )}
          </RuleDetails>
        </ChangedRuleFields.Provider>
      </RuleCard>
    </Theme>
  );
  return safeRollout ? (
    <SafeRolloutSnapshotProvider
      safeRollout={safeRollout}
      feature={side.feature}
      mutateSafeRollout={ctx.mutate}
    >
      {card}
    </SafeRolloutSnapshotProvider>
  ) : (
    card
  );
}

function Hunk({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const toggle = (
    <Flex align="center" gap="2">
      <Text color="text-low">{label} not changed</Text>
      <Link onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"}</Link>
    </Flex>
  );
  return (
    <Flex className={styles.change} direction="column" gap="4">
      {toggle}
      {open && children}
    </Flex>
  );
}

export function RulePairs({
  rows,
  ctx,
  versions,
  commentCount,
  onComment,
  anchorRuleId,
}: {
  rows: RuleRow<FeatureRule>[];
  ctx: RulesContext;
  versions: Versions;
  commentCount: (ruleId: string) => number;
  // Absent for someone who may not comment.
  onComment?: (ruleId: string) => void;
  anchorRuleId: string | null;
}) {
  const conflicts = {
    before: useSideConflicts(ctx, "before"),
    after: useSideConflicts(ctx, "after"),
  };
  const renderRow = (row: RuleRow<FeatureRule>) => {
    const fields =
      row.status === "changed" && row.before && row.after
        ? changedRuleFields(row.before, row.after)
        : [];
    const comment = onComment
      ? { count: commentCount(row.id), onClick: () => onComment(row.id) }
      : null;
    return (
      <Flex key={row.id} direction="column" gap="2" className={styles.change}>
        {fields.length > 0 && (
          <Text size="sm" color="text-mid">
            Changed: {fields.join(", ")}
          </Text>
        )}
        <Pair
          left={
            row.before ? (
              <ReviewRuleCard
                live
                changed={fields}
                rule={row.before}
                side={ctx.before}
                status={row.status}
                ctx={ctx}
                conflicts={conflicts.before}
                comment={comment}
                commentHere={!row.after}
                anchored={!row.after && anchorRuleId === row.id}
              />
            ) : (
              <Ghost no={ctx.after.no(row.id)}>Not in {versions.before}</Ghost>
            )
          }
          right={
            row.after ? (
              <ReviewRuleCard
                changed={fields}
                rule={row.after}
                side={ctx.after}
                status={row.status}
                ctx={ctx}
                conflicts={conflicts.after}
                anchored={anchorRuleId === row.id}
                comment={comment}
                commentHere
              />
            ) : (
              <Ghost no={ctx.before.no(row.id)}>
                <Flex as="span" align="center" gap="2">
                  Removed in {versions.after}
                  <StatusPill status="removed" />
                </Flex>
              </Ghost>
            )
          }
        />
      </Flex>
    );
  };
  return (
    <>
      {groupUnchanged(rows).map((g, i) => {
        if (g.kind === "row") return renderRow(g.row);
        return (
          <Hunk
            key={`h${i}`}
            label={ruleNumbers(g.rows.map((r) => ctx.after.no(r.id)))}
          >
            {g.rows.map(renderRow)}
          </Hunk>
        );
      })}
    </>
  );
}

export function CollapsedEnvs({
  count,
  children,
}: {
  count: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (count === 0) return null;
  return (
    <>
      <Flex align="center" gap="2" mb="4">
        <Text color="text-low">
          {count} environment{count === 1 ? "" : "s"} unchanged
        </Text>
        <Link onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"}</Link>
      </Flex>
      {open && <div data-review-unchanged="">{children}</div>}
    </>
  );
}

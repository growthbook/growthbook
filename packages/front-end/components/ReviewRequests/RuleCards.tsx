import { Fragment, ReactNode, useState } from "react";
import clsx from "clsx";
import { PiChatCircle } from "react-icons/pi";
import type { FeatureRule } from "shared/types/feature";
import { jsonToConds } from "@/services/features";
import { useDefinitions } from "@/services/DefinitionsContext";
import {
  hasMultiValues,
  needsValue,
  operatorToText,
} from "@/components/Features/ConditionDisplay";
import Badge from "@/ui/Badge";
import {
  Clause,
  groupUnchanged,
  markClauses,
  MarkedClause,
  MarkedValue,
  RuleRow,
  RuleStatus,
} from "./ruleDiff";
import styles from "./ReviewChanges.module.scss";

const VALUE_LIMIT = 3;
const CHANGED_LIMIT = 8;

export function Chip({
  children,
  attr,
  mark = "same",
}: {
  children: ReactNode;
  attr?: boolean;
  mark?: MarkedValue["mark"];
}) {
  return (
    <span
      className={clsx(
        styles.chip,
        attr && styles.chipAttr,
        mark === "added" && styles.chipAdded,
        mark === "removed" && styles.chipRemoved,
      )}
      title={typeof children === "string" ? children : undefined}
    >
      {children}
    </span>
  );
}

const Kw = ({ children }: { children: ReactNode }) => (
  <span className={styles.kw}>{children}</span>
);

export function ValueChips({
  values,
  label = (v) => v,
}: {
  values: MarkedValue[];
  label?: (v: string) => string;
}) {
  const same = values.filter((v) => v.mark === "same");
  const changed = values.filter((v) => v.mark !== "same");
  return (
    <>
      <TruncatedChips values={same} limit={VALUE_LIMIT} label={label} />
      <TruncatedChips values={changed} limit={CHANGED_LIMIT} label={label} />
    </>
  );
}

function TruncatedChips({
  values,
  limit,
  label,
}: {
  values: MarkedValue[];
  limit: number;
  label: (v: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const shown = open ? values : values.slice(0, limit);
  return (
    <>
      {shown.map((v, i) => (
        <Chip key={i} mark={v.mark}>
          {label(v.value)}
        </Chip>
      ))}
      {values.length > limit && (
        <button
          type="button"
          className={styles.more}
          onClick={() => setOpen(!open)}
        >
          {open
            ? "show less"
            : `+ ${(values.length - limit).toLocaleString()} more`}
        </button>
      )}
    </>
  );
}

type TargetClause = Clause & {
  kind: "attr" | "group" | "prereq";
};

type ParsedTargeting = {
  // AND clauses when the condition is a single group; OR groups otherwise.
  and: TargetClause[] | null;
  or: TargetClause[][];
  raw: string | null;
};

function conditionClauses(condition: string | undefined): {
  groups: TargetClause[][];
  raw: string | null;
} {
  if (!condition || condition === "{}") return { groups: [], raw: null };
  const conds = jsonToConds(condition);
  if (!conds) return { groups: [], raw: condition };
  return {
    groups: conds.map((g) =>
      g.map((c) =>
        c.field === "$savedGroups" || c.field === "$notSavedGroups"
          ? {
              kind: "group" as const,
              field: c.field,
              operator: c.field === "$savedGroups" ? "$inGroup" : "$notInGroup",
              value: c.value,
            }
          : { kind: "attr" as const, ...c },
      ),
    ),
    raw: null,
  };
}

export function parseTargeting(input: {
  condition?: string;
  savedGroups?: { match: "all" | "any" | "none"; ids: string[] }[];
  prerequisites?: { id: string; condition: string }[];
}): ParsedTargeting {
  const { groups, raw } = conditionClauses(input.condition);
  const extra: TargetClause[] = [
    ...(input.savedGroups ?? []).map((g) => ({
      kind: "group" as const,
      field: `$sg:${g.match}`,
      operator: g.match,
      value: g.ids.join(", "),
    })),
    ...(input.prerequisites ?? []).map((p) => ({
      kind: "prereq" as const,
      field: `$prereq:${p.id}`,
      operator: "prereq",
      value: p.condition,
    })),
  ];
  if (groups.length > 1) return { and: extra, or: groups, raw };
  return { and: [...(groups[0] ?? []), ...extra], or: [], raw };
}

const isMulti = (operator: string) =>
  hasMultiValues(operator) ||
  ["$inGroup", "$notInGroup", "all", "any", "none"].includes(operator);

const GROUP_MATCH: Record<string, string> = {
  all: "is in all of the Saved Groups",
  any: "is in any of the Saved Groups",
  none: "is in none of the Saved Groups",
};

function ClauseRow({
  clause,
  first,
}: {
  clause: MarkedClause<TargetClause>;
  first: boolean;
}) {
  const { getSavedGroupById } = useDefinitions();
  const groupName = (id: string) => getSavedGroupById(id)?.groupName ?? id;
  const multi = isMulti(clause.operator);
  let head: ReactNode;
  let label: ((v: string) => string) | undefined;
  if (clause.kind === "prereq") {
    head = (
      <>
        <Kw>prerequisite</Kw>
        <Chip attr>{clause.field.slice("$prereq:".length)}</Chip>
      </>
    );
  } else if (clause.kind === "group") {
    head = (
      <Kw>
        {GROUP_MATCH[clause.operator] ??
          operatorToText({
            operator: clause.operator,
            isSavedGroupField: true,
          })}
      </Kw>
    );
    label = groupName;
  } else {
    head = (
      <>
        <Chip attr>{clause.field}</Chip>
        <span>{operatorToText({ operator: clause.operator })}</span>
      </>
    );
  }
  const showValues = clause.kind !== "attr" || needsValue(clause.operator);
  const values =
    clause.operator === "$true" || clause.operator === "$false"
      ? [
          {
            value: clause.operator === "$true" ? "TRUE" : "FALSE",
            mark: "same" as const,
          },
        ]
      : clause.values;
  return (
    <div
      className={clsx(
        styles.crow,
        clause.mark === "added" && styles.crowAdded,
        clause.mark === "removed" && styles.crowRemoved,
      )}
    >
      {!first && <Kw>AND</Kw>}
      {head}
      {showValues &&
        (multi && values.length > 1 ? (
          <>
            <Kw>(</Kw>
            <ValueChips values={values} label={label} />
            <Kw>)</Kw>
          </>
        ) : (
          <ValueChips values={values} label={label} />
        ))}
    </div>
  );
}

export function TargetingRows({
  mine,
  other,
  side,
  keyword = "IF",
}: {
  mine: ParsedTargeting;
  other: ParsedTargeting | null;
  side: "before" | "after";
  keyword?: string;
}) {
  if (mine.raw) {
    return (
      <div className={styles.frow}>
        <Kw>{keyword}</Kw>
        <pre className={styles.jsonVal}>{mine.raw}</pre>
      </div>
    );
  }
  const and = markClauses(
    mine.and ?? [],
    other && !other.raw ? (other.and ?? []) : null,
    side,
    isMulti,
  );
  if (!and.length && !mine.or.length) return null;
  let first = true;
  return (
    <div className={styles.frow}>
      <Kw>{keyword}</Kw>
      <div className={styles.cstack}>
        {mine.or.length > 0 && (
          <>
            <div className={styles.crow}>
              <Kw>[</Kw>
            </div>
            <div className={styles.orGroup}>
              {mine.or.map((group, gi) => (
                <Fragment key={gi}>
                  {gi > 0 && (
                    <div className={styles.crow}>
                      <Kw>OR</Kw>
                    </div>
                  )}
                  {markClauses(group, null, side, isMulti).map((c, ci) => (
                    <ClauseRow key={ci} clause={c} first={ci === 0} />
                  ))}
                </Fragment>
              ))}
            </div>
            <div className={styles.crow}>
              <Kw>]</Kw>
            </div>
          </>
        )}
        {and.map((c, i) => {
          const row = (
            <ClauseRow
              key={i}
              clause={c}
              first={first && mine.or.length === 0}
            />
          );
          first = false;
          return row;
        })}
      </div>
    </div>
  );
}

export function ServeValue({
  value,
  valueType,
}: {
  value: string;
  valueType?: string;
}) {
  const v = value.trim();
  if (valueType === "boolean" || v === "true" || v === "false") {
    const on = v === "true";
    return (
      <span className={styles.boolVal}>
        <i className={clsx(styles.boolDot, on && styles.boolDotTrue)} />
        {on ? "TRUE" : "FALSE"}
      </span>
    );
  }
  if (valueType === "json" || /^[[{]/.test(v)) {
    let pretty = v;
    try {
      pretty = JSON.stringify(JSON.parse(v), null, 2);
    } catch {
      pretty = v;
    }
    return <pre className={styles.jsonVal}>{pretty}</pre>;
  }
  if (valueType === "number" || /^-?\d+(\.\d+)?$/.test(v)) {
    return <code className={styles.mono}>{v}</code>;
  }
  return <code className={styles.mono}>&quot;{v}&quot;</code>;
}

function RolloutRow({ coverage, label }: { coverage: number; label: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, coverage)) * 1000) / 10;
  return (
    <div className={styles.frow}>
      <Kw>{label}</Kw>
      <span className={styles.rolloutBar}>
        <i className={styles.rolloutFill} style={{ width: `${pct}%` }} />
      </span>
      <Chip>{`${pct}%`}</Chip>
      <span>of units</span>
    </div>
  );
}

function ServeRows({
  rule,
  valueType,
}: {
  rule: FeatureRule;
  valueType?: string;
}) {
  switch (rule.type) {
    case "force":
      return (
        <div className={styles.frow}>
          <Kw>SERVE</Kw>
          <ServeValue value={rule.value} valueType={valueType} />
        </div>
      );
    case "rollout":
      return (
        <>
          <div className={styles.frow}>
            <Kw>SAMPLE</Kw>
            <span>by</span>
            <Chip attr>{rule.hashAttribute}</Chip>
          </div>
          <RolloutRow coverage={rule.coverage} label="ROLLOUT" />
          <div className={styles.frow}>
            <Kw>SERVE</Kw>
            <ServeValue value={rule.value} valueType={valueType} />
          </div>
        </>
      );
    case "safe-rollout":
      return (
        <>
          <div className={styles.frow}>
            <Kw>CONTROL</Kw>
            <ServeValue value={rule.controlValue} valueType={valueType} />
          </div>
          <div className={styles.frow}>
            <Kw>ROLLOUT</Kw>
            <ServeValue value={rule.variationValue} valueType={valueType} />
          </div>
        </>
      );
    case "experiment":
      return (
        <>
          {rule.coverage !== undefined && (
            <RolloutRow coverage={rule.coverage} label="INCLUDE" />
          )}
          <div className={styles.frow}>
            <Kw>SPLIT</Kw>
            <div className={styles.cstack}>
              {rule.values.map((v, i) => (
                <div key={i} className={styles.crow}>
                  <Chip>{`${Math.round(v.weight * 1000) / 10}%`}</Chip>
                  <ServeValue value={v.value} valueType={valueType} />
                </div>
              ))}
            </div>
          </div>
        </>
      );
    case "experiment-ref":
    case "contextual-bandit-ref":
      return (
        <div className={styles.frow}>
          <Kw>SERVE</Kw>
          <div className={styles.cstack}>
            {rule.variations.map((v, i) => (
              <div key={i} className={styles.crow}>
                <Chip>{`Variation ${i}`}</Chip>
                <ServeValue value={v.value} valueType={valueType} />
              </div>
            ))}
          </div>
        </div>
      );
    default:
      return null;
  }
}

export const RULE_TYPE_LABEL: Record<FeatureRule["type"], string> = {
  force: "Force rule",
  rollout: "Percentage rollout",
  experiment: "Experiment",
  "experiment-ref": "Experiment",
  "contextual-bandit-ref": "Contextual Bandit",
  "safe-rollout": "Safe rollout",
};

export function ruleTitle(rule: FeatureRule): string {
  return rule.description?.trim() || RULE_TYPE_LABEL[rule.type] || rule.type;
}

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
}: {
  count: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={clsx(styles.commentBtn, count > 0 && styles.commentBtnHas)}
      aria-label={
        count ? `${count} comments on this rule` : "Comment on this rule"
      }
      title={count ? `${count} comment${count === 1 ? "" : "s"}` : "Comment"}
      onClick={onClick}
    >
      <PiChatCircle size={12} />
      {count > 0 && <span>{count}</span>}
    </button>
  );
}

export function CardShell({
  no,
  title,
  status,
  side,
  anchored,
  ruleId,
  aside,
  children,
}: {
  no?: number | null;
  title: string;
  status: RuleStatus;
  side: "before" | "after";
  anchored?: boolean;
  // Lets a rule comment's "Show in Changes" find this card.
  ruleId?: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  const tinted = status !== "same" && status !== "moved";
  return (
    <div
      className={clsx(
        styles.rule,
        status === "same" && styles.ruleSame,
        tinted && side === "before" && styles.ruleBefore,
        tinted && side === "after" && styles.ruleAfter,
        status === "removed" && styles.ruleRemoved,
        anchored && styles.ruleAnchored,
      )}
      data-review-rule={ruleId}
    >
      <div className={styles.ruleHead}>
        {no !== undefined && no !== null && (
          <span className={styles.ruleNo}>{no}</span>
        )}
        <span className={styles.ruleName}>{title}</span>
        {side === "after" && <StatusPill status={status} />}
        {aside}
      </div>
      {children}
    </div>
  );
}

function RuleCard({
  rule,
  other,
  no,
  status,
  side,
  valueType,
  comment,
  anchored,
}: {
  rule: FeatureRule;
  other: FeatureRule | null;
  no: number | null;
  status: RuleStatus;
  side: "before" | "after";
  valueType?: string;
  comment?: { count: number; onClick: () => void };
  anchored?: boolean;
}) {
  const mine = parseTargeting(rule);
  const theirs = status === "changed" && other ? parseTargeting(other) : null;
  const hasTargeting = !!mine.raw || !!mine.and?.length || mine.or.length > 0;
  return (
    <CardShell
      no={no}
      title={ruleTitle(rule)}
      status={status}
      side={side}
      anchored={anchored}
      ruleId={side === "after" ? rule.id : undefined}
      aside={
        <>
          {rule.enabled === false && (
            <Badge label="Disabled" color="gray" size="xs" radius="small" />
          )}
          {comment && <CommentButton {...comment} />}
        </>
      }
    >
      {hasTargeting ? (
        <TargetingRows mine={mine} other={theirs} side={side} />
      ) : (
        <div className={styles.frow}>
          <span className={styles.noTargeting}>
            No targeting (all traffic will be included)
          </span>
        </div>
      )}
      <ServeRows rule={rule} valueType={valueType} />
    </CardShell>
  );
}

function Ghost({ no, children }: { no: number | null; children: ReactNode }) {
  return (
    <div className={styles.ruleGhost}>
      {no !== null && <span className={styles.ruleNo}>{no}</span>}
      {children}
    </div>
  );
}

export function Pair({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <div className={styles.pair}>
      <div className={styles.pc}>{left}</div>
      <div className={styles.pc}>{right}</div>
    </div>
  );
}

export type Versions = {
  before: string;
  after: string;
  beforeLabel: string;
  afterLabel: string;
};

export function PairHead({ versions }: { versions: Versions }) {
  return (
    <div className={clsx(styles.pair, styles.pairHead)}>
      <div className={styles.pc}>
        <div className={styles.colLabel}>
          {versions.beforeLabel} · {versions.before}
        </div>
      </div>
      <div className={styles.pc}>
        <div className={styles.colLabel}>
          {versions.afterLabel} · {versions.after}
        </div>
      </div>
    </div>
  );
}

function Hunk({
  from,
  to,
  children,
}: {
  from: number | null;
  to: number | null;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const label =
    from === to || to === null
      ? `Rule ${from ?? ""}`
      : `Rules ${from ?? ""}–${to}`;
  const button = (
    <div className={styles.hunk}>
      <button
        type="button"
        className={styles.hunkBtn}
        onClick={() => setOpen(!open)}
      >
        <span className={styles.hunkDots}>···</span>
        {label} not changed
        <span className={styles.hunkAction}>{open ? "Hide" : "Show"}</span>
      </button>
    </div>
  );
  if (!open) return button;
  return (
    <div className={styles.hunkOpen}>
      {children}
      {button}
    </div>
  );
}

export function RulePairs({
  rows,
  valueType,
  versions,
  commentCount,
  onComment,
  anchorRuleId,
}: {
  rows: RuleRow<FeatureRule>[];
  valueType?: string;
  versions: Versions;
  commentCount: (ruleId: string) => number;
  onComment: (ruleId: string) => void;
  anchorRuleId: string | null;
}) {
  const renderRow = (row: RuleRow<FeatureRule>) => (
    <Pair
      key={row.id}
      left={
        row.before ? (
          <RuleCard
            rule={row.before}
            other={row.after}
            no={row.beforeNo}
            status={row.status}
            side="before"
            valueType={valueType}
          />
        ) : (
          <Ghost no={row.afterNo}>Not in {versions.before}</Ghost>
        )
      }
      right={
        row.after ? (
          <RuleCard
            rule={row.after}
            other={row.before}
            no={row.afterNo}
            status={row.status}
            side="after"
            valueType={valueType}
            anchored={anchorRuleId === row.id}
            comment={{
              count: commentCount(row.id),
              onClick: () => onComment(row.id),
            }}
          />
        ) : (
          <Ghost no={row.beforeNo}>
            <span>Removed in {versions.after}</span>
            <StatusPill status="removed" />
          </Ghost>
        )
      }
    />
  );
  return (
    <>
      {groupUnchanged(rows).map((g, i) =>
        g.kind === "row" ? (
          renderRow(g.row)
        ) : (
          <Hunk
            key={`h${i}`}
            from={g.rows[0].afterNo}
            to={g.rows[g.rows.length - 1].afterNo}
          >
            {g.rows.map(renderRow)}
          </Hunk>
        ),
      )}
    </>
  );
}

export function EnvCard({
  name,
  changed,
  count,
  target,
  children,
}: {
  name: string;
  changed: boolean;
  count?: string;
  // What a comment anchor scrolls to, e.g. "env:production".
  target?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={clsx(styles.envCard, !changed && styles.envCardSame)}
      data-review-target={target}
    >
      <div className={styles.envHead}>
        {name}
        <Badge
          label={changed ? "Changed" : "Not changed"}
          color={changed ? "orange" : "gray"}
          size="xs"
          radius="small"
          style={{ textTransform: "none", letterSpacing: 0 }}
        />
        {count && <span className={styles.ruleCount}>{count}</span>}
      </div>
      <div className={styles.pairs}>{children}</div>
    </div>
  );
}

export function EnvState({
  on,
  changed,
  pendingRules,
}: {
  on: boolean;
  changed?: boolean;
  pendingRules?: boolean;
}) {
  return (
    <>
      <div
        className={clsx(
          styles.envState,
          changed && (on ? styles.envStateOn : styles.envStateOff),
        )}
      >
        {on ? "On" : "Off"}
      </div>
      {!on && (
        <div className={styles.envMuted}>
          Users get the default value
          {pendingRules ? " · rules below apply once switched on" : ""}
        </div>
      )}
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
      <button
        type="button"
        className={styles.envSameBtn}
        onClick={() => setOpen(!open)}
      >
        {count} environment{count === 1 ? "" : "s"} unchanged ·{" "}
        {open ? "Hide" : "Show"}
      </button>
      {open && children}
    </>
  );
}

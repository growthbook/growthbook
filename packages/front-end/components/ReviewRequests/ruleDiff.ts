import isEqual from "lodash/isEqual";
import omit from "lodash/omit";
import {
  autoMerge,
  fillRevisionFromFeature,
  liveRevisionFromFeature,
} from "shared/util";
import type { FeatureInterface, FeatureRule } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";

export type RuleStatus = "same" | "changed" | "moved" | "new" | "removed";

export type FeatureReviewSide = {
  rules: FeatureRule[];
  defaultValue: string;
  enabled: (env: string) => boolean;
};

function draftOver(
  draft: FeatureRevisionInterface,
  before: FeatureReviewSide,
): FeatureReviewSide {
  return {
    rules: draft.rules ?? before.rules,
    defaultValue: draft.defaultValue ?? before.defaultValue,
    enabled: (env) => draft.environmentsEnabled?.[env] ?? before.enabled(env),
  };
}

// Both sides of a Feature Flag review, as the server's featureReviewSides draws
// them. Open: live, then what publishing writes — the publish panel's own
// merge, so a rule live changed since the draft's base is not shown reverting.
// `asDrafted`: an open draft that could not be merged, shown as written.
export function featureReviewSides({
  closed,
  feature,
  draft,
  base,
  live,
  environmentIds,
}: {
  closed: boolean;
  feature: FeatureInterface;
  draft: FeatureRevisionInterface;
  base: FeatureRevisionInterface | null;
  live: FeatureRevisionInterface | null;
  environmentIds: string[];
}): {
  before: FeatureReviewSide;
  after: FeatureReviewSide;
  asDrafted: boolean;
} {
  const liveOn = (env: string) => !!feature.environmentSettings?.[env]?.enabled;
  if (closed) {
    const before: FeatureReviewSide = {
      rules: base?.rules ?? feature.rules ?? [],
      defaultValue: base?.defaultValue ?? feature.defaultValue,
      enabled: (env) => base?.environmentsEnabled?.[env] ?? liveOn(env),
    };
    return { before, after: draftOver(draft, before), asDrafted: false };
  }
  const before: FeatureReviewSide = {
    rules: feature.rules ?? [],
    defaultValue: feature.defaultValue,
    enabled: liveOn,
  };
  const merge =
    live && base
      ? autoMerge(
          liveRevisionFromFeature(live, feature),
          fillRevisionFromFeature(base, feature),
          draft,
          environmentIds,
          {},
        )
      : null;
  if (!merge?.success) {
    return { before, after: draftOver(draft, before), asDrafted: true };
  }
  const { result } = merge;
  return {
    before,
    after: {
      rules: result.rules ?? before.rules,
      defaultValue: result.defaultValue ?? before.defaultValue,
      enabled: (env) =>
        result.environmentsEnabled?.[env] ?? before.enabled(env),
    },
    asDrafted: false,
  };
}

type ScopedRule = {
  id: string;
  allEnvironments?: boolean;
  environments?: string[];
};

export type RuleRow<R extends ScopedRule> = {
  id: string;
  before: R | null;
  after: R | null;
  beforeNo: number | null;
  afterNo: number | null;
  status: RuleStatus;
};

export function inEnv(rule: ScopedRule, env: string): boolean {
  return !!rule.allEnvironments || (rule.environments ?? []).includes(env);
}

// Environment scope is what puts a rule in this card, not part of its body.
function body(rule: ScopedRule): unknown {
  return JSON.parse(
    JSON.stringify(omit(rule, ["allEnvironments", "environments"])),
  );
}

// Draft order, with removed rules kept at their live position.
export function alignRules<R extends ScopedRule>(
  before: R[],
  after: R[],
): RuleRow<R>[] {
  const beforeIndex = new Map(before.map((r, i) => [r.id, i]));
  const afterIds = new Set(after.map((r) => r.id));
  const commonBefore = before
    .filter((r) => afterIds.has(r.id))
    .map((r) => r.id);
  const commonAfter = after
    .filter((r) => beforeIndex.has(r.id))
    .map((r) => r.id);

  const rows: RuleRow<R>[] = [];
  const removed = (i: number): RuleRow<R> => ({
    id: before[i].id,
    before: before[i],
    after: null,
    beforeNo: i + 1,
    afterNo: null,
    status: "removed",
  });
  let cursor = 0;
  after.forEach((rule, j) => {
    const bi = beforeIndex.get(rule.id);
    if (bi === undefined) {
      rows.push({
        id: rule.id,
        before: null,
        after: rule,
        beforeNo: null,
        afterNo: j + 1,
        status: "new",
      });
      return;
    }
    for (; cursor < bi; cursor++) {
      if (!afterIds.has(before[cursor].id)) rows.push(removed(cursor));
    }
    cursor = Math.max(cursor, bi + 1);
    const prior = before[bi];
    const status: RuleStatus = !isEqual(body(prior), body(rule))
      ? "changed"
      : commonBefore.indexOf(rule.id) !== commonAfter.indexOf(rule.id)
        ? "moved"
        : "same";
    rows.push({
      id: rule.id,
      before: prior,
      after: rule,
      beforeNo: bi + 1,
      afterNo: j + 1,
      status,
    });
  });
  for (; cursor < before.length; cursor++) {
    if (!afterIds.has(before[cursor].id)) rows.push(removed(cursor));
  }
  return rows;
}

export type RowGroup<T> = { kind: "row"; row: T } | { kind: "hunk"; rows: T[] };

export function groupUnchanged<T extends { status: RuleStatus }>(
  rows: T[],
): RowGroup<T>[] {
  const out: RowGroup<T>[] = [];
  rows.forEach((row) => {
    if (row.status !== "same") {
      out.push({ kind: "row", row });
      return;
    }
    const last = out[out.length - 1];
    if (last?.kind === "hunk") last.rows.push(row);
    else out.push({ kind: "hunk", rows: [row] });
  });
  return out;
}

export function ruleNumbers(numbers: (number | null)[]): string {
  const nos = numbers.filter((n): n is number => n !== null);
  if (nos.length === 1) return `Rule ${nos[0]}`;
  const run = nos.every((n, i) => i === 0 || n === nos[i - 1] + 1);
  return run && nos.length > 1
    ? `Rules ${nos[0]}–${nos[nos.length - 1]}`
    : `Rules ${nos.join(", ")}`;
}

// The labels the Feature Flag page shows a rule's fields under.
const FIELD_LABEL: Record<string, string> = {
  description: "Title",
  enabled: "Enabled",
  condition: "Targeting",
  savedGroups: "Targeting",
  prerequisites: "Targeting",
  value: "Serve",
  sparse: "Serve",
  values: "Serve",
  variations: "Serve",
  controlValue: "Serve",
  variationValue: "Serve",
  coverage: "Rollout",
  hashAttribute: "Sample by",
  fallbackAttribute: "Sample by",
  allProjects: "Projects",
  projects: "Projects",
  scheduleRules: "Schedule",
  trackingKey: "Tracking key",
  namespace: "Split by",
};

// The order a card shows them in.
const FIELD_ORDER = [
  "Title",
  "Description",
  "Enabled",
  "Projects",
  "Targeting",
  "Split by",
  "Sample by",
  "Rollout",
  "Serve",
  "Tracking key",
  "Schedule",
];

// Split by, not Sample by, on an experiment's card.
const SPLIT_TYPES = ["experiment", "experiment-ref", "contextual-bandit-ref"];

// Cards headed by what the rule is or links to, not by its description.
const NAMED_TYPES = ["experiment-ref", "contextual-bandit-ref", "safe-rollout"];

export function changedRuleFields(
  before: ScopedRule & Record<string, unknown> & { type?: string },
  after: ScopedRule & Record<string, unknown> & { type?: string },
): string[] {
  const a = body(before) as Record<string, unknown>;
  const b = body(after) as Record<string, unknown>;
  const labels = new Set<string>();
  [...new Set([...Object.keys(a), ...Object.keys(b)])].forEach((key) => {
    if (key === "id" || isEqual(a[key], b[key])) return;
    let label = FIELD_LABEL[key] ?? humanize(key);
    if (label === "Sample by" && SPLIT_TYPES.includes(after.type ?? "")) {
      label = "Split by";
    }
    if (label === "Title" && NAMED_TYPES.includes(after.type ?? "")) {
      label = "Description";
    }
    labels.add(label);
  });
  return [...labels].sort((x, y) => {
    const ix = FIELD_ORDER.indexOf(x);
    const iy = FIELD_ORDER.indexOf(y);
    const end = FIELD_ORDER.length;
    return (ix < 0 ? end : ix) - (iy < 0 ? end : iy);
  });
}

function humanize(field: string): string {
  const spaced = field.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

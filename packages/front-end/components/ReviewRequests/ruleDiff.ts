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
// An open draft that could not be merged is shown as written.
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
} {
  const liveOn = (env: string) => !!feature.environmentSettings?.[env]?.enabled;
  if (closed) {
    const before: FeatureReviewSide = {
      rules: base?.rules ?? feature.rules ?? [],
      defaultValue: base?.defaultValue ?? feature.defaultValue,
      enabled: (env) => base?.environmentsEnabled?.[env] ?? liveOn(env),
    };
    return { before, after: draftOver(draft, before) };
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
    return { before, after: draftOver(draft, before) };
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

// A rule with no list serves every environment, as SDKs read it.
export function inEveryEnv(rule: ScopedRule): boolean {
  return !!rule.allEnvironments || rule.environments === undefined;
}

export function inEnv(rule: ScopedRule, env: string): boolean {
  return inEveryEnv(rule) || (rule.environments ?? []).includes(env);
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

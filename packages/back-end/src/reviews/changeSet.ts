import isEqual from "lodash/isEqual";
import type { JsonPatchOperation } from "shared/enterprise";
import {
  autoMerge,
  buildEffectiveDraft,
  type MergeResultChanges,
  type RevisionFields,
} from "shared/util";

export type RuleChange = {
  ruleId: string;
  change: "added" | "removed" | "modified" | "moved";
  environments: string[];
  before: unknown;
  after: unknown;
};

export type FieldChange = { field: string; before: unknown; after: unknown };
export type ListChange = {
  field: string;
  added: unknown[];
  removed: unknown[];
};

// Rules both sides have, in each side's order.
export type RuleOrderChange = {
  before: { id: string; description: string }[];
  after: { id: string; description: string }[];
};

export type ChangeSet = {
  fields: FieldChange[];
  rules: RuleChange[];
  lists: ListChange[];
  ruleOrder: RuleOrderChange | null;
};

type RuleLike = {
  id: string;
  description?: string;
  environments?: string[];
  allEnvironments?: boolean;
};

function ruleEnvs(rule: RuleLike | undefined): string[] {
  if (!rule) return [];
  return rule.allEnvironments ? ["*"] : (rule.environments ?? []);
}

// Everything a publish can write besides rules, which are diffed one by one.
const FEATURE_FIELDS = Object.keys({
  defaultValue: true,
  environmentsEnabled: true,
  prerequisites: true,
  archived: true,
  holdout: true,
  metadata: true,
} satisfies Record<Exclude<keyof MergeResultChanges, "rules">, true>);

// Stored and filled snapshots differ in shape but not meaning: undefined keys,
// Dates vs ISO strings, an absent environment vs one that is off, and an
// absent metadata key vs one stored as null.
function comparable(field: string, value: unknown): unknown {
  if (value === undefined) return undefined;
  const plain: unknown = JSON.parse(JSON.stringify(value));
  if (field === "environmentsEnabled" && plain && typeof plain === "object") {
    return Object.fromEntries(
      Object.entries(plain).filter(([, on]) => on === true),
    );
  }
  if (field === "metadata" && plain && typeof plain === "object") {
    return Object.fromEntries(
      Object.entries(plain).filter(([, v]) => v !== null),
    );
  }
  return plain;
}

export function featureChangeSet(
  base: Record<string, unknown> & { rules?: RuleLike[] },
  draft: Record<string, unknown> & { rules?: RuleLike[] },
): ChangeSet {
  const fields: FieldChange[] = [];
  for (const field of FEATURE_FIELDS) {
    if (draft[field] === undefined) continue;
    if (
      !isEqual(comparable(field, base[field]), comparable(field, draft[field]))
    ) {
      fields.push({ field, before: base[field], after: draft[field] });
    }
  }

  const before = base.rules ?? [];
  const after = draft.rules ?? [];
  const beforeById = new Map(before.map((r, i) => [r.id, { rule: r, i }]));
  const afterIds = new Set(after.map((r) => r.id));
  const rules: RuleChange[] = [];
  const beforeOrder = before.filter((r) => afterIds.has(r.id)).map((r) => r.id);
  const afterOrder = after.filter((r) => beforeById.has(r.id)).map((r) => r.id);

  after.forEach((rule) => {
    const prior = beforeById.get(rule.id);
    if (!prior) {
      rules.push({
        ruleId: rule.id,
        change: "added",
        environments: ruleEnvs(rule),
        before: null,
        after: rule,
      });
      return;
    }
    const modified = !isEqual(prior.rule, rule);
    const moved = beforeOrder.indexOf(rule.id) !== afterOrder.indexOf(rule.id);
    if (modified || moved) {
      rules.push({
        ruleId: rule.id,
        change: modified ? "modified" : "moved",
        environments: [
          ...new Set([...ruleEnvs(prior.rule), ...ruleEnvs(rule)]),
        ],
        before: prior.rule,
        after: rule,
      });
    }
  });
  before.forEach((rule) => {
    if (afterIds.has(rule.id)) return;
    rules.push({
      ruleId: rule.id,
      change: "removed",
      environments: ruleEnvs(rule),
      before: rule,
      after: null,
    });
  });

  const named = (ids: string[]) =>
    ids.map((id) => ({
      id,
      description: after.find((r) => r.id === id)?.description ?? "",
    }));
  return {
    fields,
    rules,
    lists: [],
    ruleOrder: isEqual(beforeOrder, afterOrder)
      ? null
      : { before: named(beforeOrder), after: named(afterOrder) },
  };
}

function mergedOverLive(
  live: RevisionFields,
  result: MergeResultChanges,
): RevisionFields {
  return {
    ...live,
    defaultValue: result.defaultValue ?? live.defaultValue,
    rules: result.rules ?? live.rules,
    environmentsEnabled: result.environmentsEnabled
      ? { ...live.environmentsEnabled, ...result.environmentsEnabled }
      : live.environmentsEnabled,
    prerequisites: result.prerequisites ?? live.prerequisites,
    archived: result.archived ?? live.archived,
    holdout: "holdout" in result ? result.holdout : live.holdout,
    metadata: result.metadata
      ? { ...live.metadata, ...result.metadata }
      : live.metadata,
  };
}

// An open draft goes from live to what publishing it would write: the same
// merge publish runs, so a change live gained after the draft's base is kept,
// not shown as reverted. Once published, live is the draft itself, and a
// discarded draft stops following live, so both are compared with the base they
// were drafted on.
export function featureReviewSides(
  status: string,
  live: RevisionFields,
  base: RevisionFields,
  draft: RevisionFields,
  environmentIds: string[],
): { before: RevisionFields; after: RevisionFields } {
  if (status === "published" || status === "discarded") {
    return { before: base, after: buildEffectiveDraft(draft, base) };
  }
  const merge = autoMerge(live, base, draft, environmentIds, {});
  return {
    before: live,
    after: {
      ...(merge.success
        ? mergedOverLive(live, merge.result)
        : buildEffectiveDraft(draft, live)),
      // Not merged: publishing runs the draft's own, and they reach
      // environments too.
      rampActions: draft.rampActions,
    },
  };
}

function isPrimitiveList(v: unknown): v is (string | number | boolean)[] {
  return (
    Array.isArray(v) &&
    v.every((x) => ["string", "number", "boolean"].includes(typeof x))
  );
}

// Lists where order decides what's served (a Config's bases, first wins), so
// a reorder shows both whole lists.
const ORDERED_LISTS = new Set(["extends"]);

// Generic engine: top-level JSON Patch ops over the snapshot.
export function patchChangeSet(
  snapshot: Record<string, unknown>,
  ops: JsonPatchOperation[],
): ChangeSet {
  const fields: FieldChange[] = [];
  const lists: ListChange[] = [];
  for (const op of ops) {
    if (op.op === "test") continue;
    const field = op.path.slice(1);
    const before = snapshot[field];
    const after =
      op.op === "remove"
        ? undefined
        : op.op === "move" || op.op === "copy"
          ? snapshot[op.from.slice(1)]
          : op.value;
    if (isEqual(before, after)) continue;
    if (
      (isPrimitiveList(before) || before === undefined) &&
      (isPrimitiveList(after) || after === undefined) &&
      (before !== undefined || after !== undefined)
    ) {
      const b = new Set(before ?? []);
      const a = new Set(after ?? []);
      const kept = (list: unknown[] | undefined, other: Set<unknown>) =>
        (list ?? []).filter((x) => other.has(x));
      if (
        ORDERED_LISTS.has(field) &&
        !isEqual(kept(before, a), kept(after, b))
      ) {
        fields.push({ field, before, after });
        continue;
      }
      lists.push({
        field,
        added: [...a].filter((x) => !b.has(x)),
        removed: [...b].filter((x) => !a.has(x)),
      });
      continue;
    }
    fields.push({ field, before, after });
  }
  return { fields, rules: [], lists, ruleOrder: null };
}

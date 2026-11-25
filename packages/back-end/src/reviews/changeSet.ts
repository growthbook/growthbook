import isEqual from "lodash/isEqual";
import type { JsonPatchOperation } from "shared/enterprise";
import { buildEffectiveDraft, type RevisionFields } from "shared/util";

export type RuleChange = {
  ruleId: string;
  change: "added" | "removed" | "modified" | "moved";
  environments: string[];
  before: unknown;
  after: unknown;
  commentCount: number;
};

export type FieldChange = { field: string; before: unknown; after: unknown };
export type ListChange = {
  field: string;
  added: unknown[];
  removed: unknown[];
};

// The only engine-specific part of a review view.
export type ChangeSet = {
  fields: FieldChange[];
  rules: RuleChange[];
  lists: ListChange[];
};

type RuleLike = {
  id: string;
  environments?: string[];
  allEnvironments?: boolean;
};

function ruleEnvs(rule: RuleLike | undefined): string[] {
  if (!rule) return [];
  return rule.allEnvironments ? ["*"] : (rule.environments ?? []);
}

const FEATURE_FIELDS = [
  "defaultValue",
  "environmentsEnabled",
  "prerequisites",
  "archived",
  "holdout",
  "metadata",
] as const;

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
        commentCount: 0,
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
        commentCount: 0,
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
      commentCount: 0,
    });
  });

  return { fields, rules, lists: [] };
}

// An open draft is compared with live. Once published, live is the draft
// itself, and a discarded draft stops following live, so both are compared
// with the base they were drafted on.
export function featureReviewChangeSet(
  status: string,
  live: RevisionFields,
  base: RevisionFields,
  draft: RevisionFields,
): ChangeSet {
  const before = status === "published" || status === "discarded" ? base : live;
  return featureChangeSet(before, buildEffectiveDraft(draft, before));
}

function isPrimitiveList(v: unknown): v is (string | number | boolean)[] {
  return (
    Array.isArray(v) &&
    v.every((x) => ["string", "number", "boolean"].includes(typeof x))
  );
}

// Generic engine: top-level JSON Patch ops over the snapshot. Lists of
// primitives (Saved Group values) read as added/removed items.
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
      lists.push({
        field,
        added: [...a].filter((x) => !b.has(x)),
        removed: [...b].filter((x) => !a.has(x)),
      });
      continue;
    }
    fields.push({ field, before, after });
  }
  return { fields, rules: [], lists };
}

// Comments counted on the card they are anchored to.
export function withRuleCommentCounts(
  changes: ChangeSet,
  counts: Map<string, number>,
): ChangeSet {
  return {
    ...changes,
    rules: changes.rules.map((r) => ({
      ...r,
      commentCount: counts.get(r.ruleId) ?? 0,
    })),
  };
}

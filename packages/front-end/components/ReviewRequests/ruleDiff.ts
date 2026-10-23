import isEqual from "lodash/isEqual";
import omit from "lodash/omit";

export type RuleStatus = "same" | "changed" | "moved" | "new" | "removed";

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

// One row per rule in either list, in draft order with removed rules kept at
// their live position.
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

// Runs of unchanged rows fold into one hunk, git-style.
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

export type Clause = { field: string; operator: string; value: string };
export type ClauseMark = "same" | "added" | "removed" | "changed";
export type MarkedValue = { value: string; mark: "same" | "added" | "removed" };
export type MarkedClause<C extends Clause = Clause> = C & {
  mark: ClauseMark;
  values: MarkedValue[];
};

export function splitValues(value: string, multi: boolean): string[] {
  if (!multi) return value === "" ? [] : [value];
  return value
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v !== "");
}

const key = (c: Clause) => `${c.field}\u0000${c.operator}`;

// Marks one side's AND clauses against the other side's. `side` picks which
// half of a change shows: the live side shows removals, the draft additions.
export function markClauses<C extends Clause>(
  mine: C[],
  other: Clause[] | null,
  side: "before" | "after",
  isMulti: (operator: string) => boolean,
): MarkedClause<C>[] {
  const others = new Map((other ?? []).map((c) => [key(c), c]));
  return mine.map((c) => {
    const multi = isMulti(c.operator);
    const vals = splitValues(c.value, multi);
    if (other === null) {
      return {
        ...c,
        mark: "same",
        values: vals.map((value) => ({ value, mark: "same" })),
      };
    }
    const match = others.get(key(c));
    if (!match) {
      return {
        ...c,
        mark: side === "after" ? "added" : "removed",
        values: vals.map((value) => ({ value, mark: "same" })),
      };
    }
    if (match.value === c.value) {
      return {
        ...c,
        mark: "same",
        values: vals.map((value) => ({ value, mark: "same" })),
      };
    }
    const theirs = new Set(splitValues(match.value, multi));
    const diffMark = side === "after" ? "added" : "removed";
    return {
      ...c,
      mark: "changed",
      values: vals.map((value) => ({
        value,
        mark: theirs.has(value) ? "same" : diffMark,
      })),
    };
  });
}

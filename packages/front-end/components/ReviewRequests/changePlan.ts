import type { RuleRow } from "./ruleDiff";

type Scoped = {
  id: string;
  allEnvironments?: boolean;
  environments?: string[];
};

export type RulePlanItem<R extends Scoped> = {
  row: RuleRow<R>;
  // The unchanged rules between this change and the one before it.
  unchangedBefore: RuleRow<R>[];
};

export type RulePlan<R extends Scoped> = {
  rules: RulePlanItem<R>[];
  unchangedAfter: RuleRow<R>[];
};

// Each added, removed or edited rule is a change of its own; the rules left
// as they were sit between them, folded. A rule that only moved is part of
// the rule order change, not one of its own.
export function planRules<R extends Scoped>(rows: RuleRow<R>[]): RulePlan<R> {
  const rules: RulePlanItem<R>[] = [];
  let buffer: RuleRow<R>[] = [];
  rows.forEach((row) => {
    if (row.status === "same" || row.status === "moved") {
      buffer.push(row);
      return;
    }
    rules.push({ row, unchangedBefore: buffer });
    buffer = [];
  });
  return { rules, unchangedAfter: buffer };
}

export type OrderEntry<R extends Scoped> = {
  row: RuleRow<R>;
  // Where it was, when the draft moves it.
  from: number | null;
};

// The stretch of rules whose order the draft changes, each side in its own
// order. Rules added or removed don't count as moving the others.
export function orderChange<R extends Scoped>(
  rows: RuleRow<R>[],
): { before: OrderEntry<R>[]; after: OrderEntry<R>[] } | null {
  const kept = rows.filter((r) => r.before && r.after);
  const byAfter = [...kept].sort((a, b) => (a.afterNo ?? 0) - (b.afterNo ?? 0));
  const byBefore = [...kept].sort(
    (a, b) => (a.beforeNo ?? 0) - (b.beforeNo ?? 0),
  );
  const differs = byAfter
    .map((r, i) => (r.id !== byBefore[i].id ? i : -1))
    .filter((i) => i >= 0);
  if (!differs.length) return null;
  const start = differs[0];
  const end = differs[differs.length - 1] + 1;
  const rank = new Map(byBefore.map((r, i) => [r.id, i]));
  return {
    before: byBefore.slice(start, end).map((row) => ({ row, from: null })),
    after: byAfter.slice(start, end).map((row, i) => ({
      row,
      from: rank.get(row.id) !== start + i ? row.beforeNo : null,
    })),
  };
}

export type DiffPart = { kind: "same" | "del" | "ins"; text: string };

// Word by word, as a reviewer reads a sentence that changed.
export function wordDiff(before: string, after: string): DiffPart[] {
  const a = before.split(/(\s+)/).filter(Boolean);
  const b = after.split(/(\s+)/).filter(Boolean);
  // Long text isn't worth the quadratic table: show it replaced.
  if (a.length * b.length > 250_000) {
    return [
      ...(before ? [{ kind: "del" as const, text: before }] : []),
      ...(after ? [{ kind: "ins" as const, text: after }] : []),
    ];
  }
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] =
        a[i] === b[j]
          ? lcs[i + 1][j + 1] + 1
          : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const parts: DiffPart[] = [];
  const push = (kind: DiffPart["kind"], text: string) => {
    const last = parts[parts.length - 1];
    if (last?.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push("same", a[i]);
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      push("del", a[i++]);
    } else {
      push("ins", b[j++]);
    }
  }
  while (i < a.length) push("del", a[i++]);
  while (j < b.length) push("ins", b[j++]);
  return parts;
}

// What a list field gained and lost, in the draft's order.
export function listDiff(
  before: string[],
  after: string[],
): { kept: string[]; added: string[]; removed: string[] } {
  const was = new Set(before);
  const now = new Set(after);
  return {
    kept: after.filter((v) => was.has(v)),
    added: after.filter((v) => !was.has(v)),
    removed: before.filter((v) => !now.has(v)),
  };
}

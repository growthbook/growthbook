import { createContext, ReactNode, useContext, useMemo } from "react";

const DifferingValuesContext = createContext<ReadonlySet<string> | null>(null);

function leaves(v: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof v === "string" && /^\s*[[{]/.test(v)) {
    try {
      return leaves(JSON.parse(v), out);
    } catch {
      return out.add(v);
    }
  }
  if (typeof v === "object" && v !== null) {
    Object.values(v).forEach((x) => leaves(x, out));
  } else if ((v ?? null) !== null) {
    out.add(String(v));
  }
  return out;
}

// Around two versions of the same targeting: the values only one side has.
export function DifferingValues({
  sides,
  children,
}: {
  sides?: [unknown, unknown];
  children: ReactNode;
}) {
  const [before, after] = sides ?? [];
  const differing = useMemo(() => {
    const [a, b] = [leaves(before), leaves(after)];
    return new Set([
      ...[...a].filter((v) => !b.has(v)),
      ...[...b].filter((v) => !a.has(v)),
    ]);
  }, [before, after]);
  return (
    <DifferingValuesContext.Provider value={differing}>
      {children}
    </DifferingValuesContext.Provider>
  );
}

const MOST_DIFFERING = 50;

// Which of a list's values to show before "+ N more", and how many: the ones
// that differ lead, so two long lists never look the same.
export function useLeadingValues(
  values: string[],
  limit: number,
): { ordered: string[]; count: number } {
  const differing = useContext(DifferingValuesContext);
  return useMemo(() => {
    const lead = differing?.size ? values.filter((v) => differing.has(v)) : [];
    if (!lead.length || values.length <= limit) {
      return { ordered: values, count: limit };
    }
    return {
      ordered: [...lead, ...values.filter((v) => !differing?.has(v))],
      count: Math.max(limit, Math.min(lead.length, MOST_DIFFERING)),
    };
  }, [values, limit, differing]);
}

import isEqual from "lodash/isEqual";
import { FeaturePrerequisite } from "shared/types/feature";
import { getDefaultPrerequisiteCondition } from "shared/util";

export const DEFAULT_PREREQUISITE_CONDITION = getDefaultPrerequisiteCondition({
  valueType: "boolean",
});

// Kept apart from the list so they carry over to whichever draft is targeted.
export type PrerequisiteEdits = Record<
  string,
  { id: string; removed: boolean; resetCondition?: boolean }
>;

export type PrerequisiteRow = {
  key: string;
  prerequisite: FeaturePrerequisite;
  removed: boolean;
  stored: boolean;
  change: "added" | "edited" | "removed" | null;
};

// Nothing stops a stored list from naming the same flag twice.
const rowKey = (id: string, occurrence: number) => `${id}#${occurrence}`;

function keyed(list: FeaturePrerequisite[]) {
  const seen = new Map<string, number>();
  return list.map((prerequisite) => {
    const occurrence = seen.get(prerequisite.id) ?? 0;
    seen.set(prerequisite.id, occurrence + 1);
    return { key: rowKey(prerequisite.id, occurrence), prerequisite };
  });
}

export function buildPrerequisiteRows(
  current: FeaturePrerequisite[],
  published: FeaturePrerequisite[],
  edits: PrerequisiteEdits,
): PrerequisiteRow[] {
  const publishedEntries = keyed(published);
  const rows = keyed(current).map((entry) => ({
    ...entry,
    removed: edits[entry.key]?.removed ?? false,
    stored: true,
  }));
  publishedEntries.forEach((entry, i) => {
    if (rows.some((row) => row.key === entry.key)) return;
    const ahead = publishedEntries.slice(0, i).map((e) => e.key);
    const at = rows.findLastIndex((row) => ahead.includes(row.key)) + 1;
    rows.splice(at, 0, {
      ...entry,
      removed: edits[entry.key]?.removed ?? true,
      stored: true,
    });
  });
  Object.entries(edits).forEach(([key, { id, removed }]) => {
    if (removed || rows.some((row) => row.key === key)) return;
    rows.push({
      key,
      prerequisite: { id, condition: DEFAULT_PREREQUISITE_CONDITION },
      removed: false,
      stored: false,
    });
  });

  return rows.map((row) => {
    const prerequisite = edits[row.key]?.resetCondition
      ? {
          id: row.prerequisite.id,
          condition: DEFAULT_PREREQUISITE_CONDITION,
        }
      : row.prerequisite;
    const before = publishedEntries.find((e) => e.key === row.key);
    const kept = !before
      ? ("added" as const)
      : isEqual(before.prerequisite, prerequisite)
        ? null
        : ("edited" as const);
    return { ...row, prerequisite, change: row.removed ? "removed" : kept };
  });
}

export function setPrerequisiteRemoved(
  edits: PrerequisiteEdits,
  row: PrerequisiteRow,
  removed: boolean,
): PrerequisiteEdits {
  if (removed && !row.stored) {
    return Object.fromEntries(
      Object.entries(edits).filter(([key]) => key !== row.key),
    );
  }
  return {
    ...edits,
    [row.key]: { ...edits[row.key], id: row.prerequisite.id, removed },
  };
}

export function addPrerequisite(
  edits: PrerequisiteEdits,
  rows: PrerequisiteRow[],
  id: string,
): PrerequisiteEdits {
  const existing = rows.find((row) => row.prerequisite.id === id);
  return existing
    ? setPrerequisiteRemoved(edits, existing, false)
    : { ...edits, [rowKey(id, 0)]: { id, removed: false } };
}

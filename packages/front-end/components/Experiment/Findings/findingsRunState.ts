import {
  DimensionFindingsStatus,
  ResolvedDimensionFindings,
} from "@/types/dimension-findings";

export type FindingsDimensionGroups = {
  checked: string[];
  analysisError: string[];
  notRun: string[];
};

export type FindingsRunState =
  | { kind: "none" }
  | { kind: "running"; staleSince: Date | null }
  | {
      kind: "done" | "empty";
      groups: FindingsDimensionGroups;
      snapshotId: string;
    }
  | {
      kind: "failed";
      groups: FindingsDimensionGroups;
      staleSince: Date | null;
    };

export function notCheckedCount(groups: FindingsDimensionGroups): number {
  return groups.analysisError.length + groups.notRun.length;
}

// Only what the run recorded. Which dimensions were eligible but left out is
// not answerable here: exposure dimensions have no front-end source.
function groupDimensions(
  findings: ResolvedDimensionFindings,
): FindingsDimensionGroups {
  const checked: string[] = [];
  const analysisError: string[] = [];
  const notRun: string[] = [];

  for (const [id, entry] of Object.entries(findings.dimensions)) {
    if (entry.status === "succeeded") checked.push(id);
    else if (entry.status === "failed") analysisError.push(id);
    else notRun.push(id);
  }

  return { checked, analysisError, notRun };
}

export function getFindingsRunState({
  findings,
  latest,
  findingsDate,
}: {
  findings: ResolvedDimensionFindings | null;
  latest: DimensionFindingsStatus | null;
  findingsDate: Date | undefined;
}): FindingsRunState {
  // Only name a time when what is on screen predates the newest run; otherwise
  // "showing findings from 2h ago" would describe the run that just wrote them.
  const staleSince =
    findings && (latest?.snapshotId ?? null) !== findings.snapshotId
      ? (findingsDate ?? null)
      : null;

  if (latest?.status === "analyzing" || findings?.status === "analyzing") {
    return { kind: "running", staleSince };
  }
  if (!findings) return { kind: "none" };

  const groups = groupDimensions(findings);

  if (groups.analysisError.length > 0) {
    return { kind: "failed", groups, staleSince };
  }
  return {
    kind: findings.rows.length === 0 ? "empty" : "done",
    groups,
    snapshotId: findings.snapshotId,
  };
}

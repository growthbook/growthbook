import {
  DimensionFindingsInterface,
  DimensionFindingComputedRow,
  DimensionFindingMetricRoles,
  DimensionFindingsEntry,
  combineDimensionFindings,
  rankDimensionFindingRows,
} from "shared/enterprise";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";

type Context = ReqContext | ApiReqContext;

export type ResolvedDimensionStatus =
  | "pending"
  | "succeeded"
  | "failed"
  | "skipped";

export type ResolvedDimensionFindings = {
  experiment: string;
  phase: number;
  snapshotId: string;
  status: "analyzing" | "done";
  dimensions: Record<
    string,
    { status: ResolvedDimensionStatus; snapshotId: string | null }
  >;
  familySize: number;
  testsByMetric: Record<string, number>;
  rows: DimensionFindingComputedRow[];
};

export type DimensionFindingsStatus = {
  snapshotId: string;
  status: "analyzing" | "done";
};

export function resolveDimensionFindings(
  doc: DimensionFindingsInterface,
  {
    metricRoles,
    limit,
  }: { metricRoles?: DimensionFindingMetricRoles; limit?: number } = {},
): ResolvedDimensionFindings {
  const coming = doc.completedAt === null;
  const dimensions: ResolvedDimensionFindings["dimensions"] = {};
  const forFindings: Record<string, DimensionFindingsEntry> = {};

  for (const [dimensionId, entry] of Object.entries(doc.dimensions)) {
    const unwritten = entry.status === "pending" || entry.status === "prepared";
    const skipped = unwritten && !coming;
    dimensions[dimensionId] = {
      status: skipped
        ? "skipped"
        : entry.status === "pending" || entry.status === "prepared"
          ? "pending"
          : entry.status,
      snapshotId: entry.snapshotId ?? null,
    };
    forFindings[dimensionId] = skipped
      ? { ...entry, status: "failed" }
      : unwritten
        ? { ...entry, status: "pending" }
        : entry;
  }

  const { status, familySize, testsByMetric, rows } = combineDimensionFindings({
    dimensions: forFindings,
    settings: doc.settings,
  });

  return {
    experiment: doc.experiment,
    phase: doc.phase,
    snapshotId: doc.snapshotId,
    status: coming ? "analyzing" : status,
    dimensions,
    familySize,
    testsByMetric,
    rows: rankDimensionFindingRows(rows, { metricRoles, limit }),
  };
}

export async function getDimensionFindingsForSnapshot({
  context,
  snapshotId,
  metricRoles,
  limit,
}: {
  context: Context;
  snapshotId: string;
  metricRoles?: DimensionFindingMetricRoles;
  limit?: number;
}): Promise<ResolvedDimensionFindings | null> {
  if (!context.hasPremiumFeature("dimension-findings")) return null;
  const doc =
    await context.models.dimensionFindings.getBySnapshotId(snapshotId);
  if (!doc) return null;
  return resolveDimensionFindings(doc, { metricRoles, limit });
}

export async function getDimensionFindingsForSnapshots({
  context,
  snapshotIds,
}: {
  context: Context;
  snapshotIds: string[];
}): Promise<Map<string, ResolvedDimensionFindings>> {
  if (!context.hasPremiumFeature("dimension-findings")) return new Map();

  const docs =
    await context.models.dimensionFindings.getBySnapshotIds(snapshotIds);

  return new Map(
    docs.map((doc) => [doc.snapshotId, resolveDimensionFindings(doc)]),
  );
}

export async function getLatestDimensionFindingsStatus({
  context,
  experimentId,
  phase,
  resolved,
}: {
  context: Context;
  experimentId: string;
  phase: number;
  resolved: ResolvedDimensionFindings | null;
}): Promise<DimensionFindingsStatus | null> {
  if (!context.hasPremiumFeature("dimension-findings")) return null;
  const [doc] =
    await context.models.dimensionFindings.getLatestByExperimentPhase(
      experimentId,
      phase,
      1,
    );
  if (!doc) return null;
  if (resolved && doc.snapshotId === resolved.snapshotId) {
    return { snapshotId: resolved.snapshotId, status: resolved.status };
  }
  return {
    snapshotId: doc.snapshotId,
    status: doc.completedAt === null ? "analyzing" : "done",
  };
}

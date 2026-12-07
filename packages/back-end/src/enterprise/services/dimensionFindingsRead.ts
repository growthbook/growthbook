import {
  DimensionFindingsInterface,
  ExperimentSignalComputedRow,
  ExperimentSignalsDimension,
  getExperimentSignals,
} from "shared/enterprise";
import { DagInterface } from "shared/validators";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";

type Context = ReqContext | ApiReqContext;

export type ResolvedDimensionStatus = "pending" | "done" | "failed" | "skipped";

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
  rows: ExperimentSignalComputedRow[];
};

export type DimensionFindingsStatus = {
  snapshotId: string;
  status: "analyzing" | "done";
};

export function resolveDimensionFindings(
  doc: DimensionFindingsInterface,
  dagStatus: DagInterface["status"] | null,
): ResolvedDimensionFindings {
  const coming = dagStatus === "active";
  const dimensions: ResolvedDimensionFindings["dimensions"] = {};
  const forSignals: Record<string, ExperimentSignalsDimension> = {};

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
    forSignals[dimensionId] = skipped
      ? { ...entry, status: "failed" }
      : unwritten
        ? { ...entry, status: "pending" }
        : entry;
  }

  const { status, familySize, testsByMetric, rows } = getExperimentSignals({
    dimensions: forSignals,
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
    rows,
  };
}

async function resolveWithDag(
  context: Context,
  doc: DimensionFindingsInterface,
): Promise<ResolvedDimensionFindings> {
  if (!doc.dagId) return resolveDimensionFindings(doc, null);
  const dag = await context.models.dags.getById(doc.dagId);
  return resolveDimensionFindings(doc, dag?.status ?? null);
}

export async function getDimensionFindingsForSnapshot({
  context,
  snapshotId,
}: {
  context: Context;
  snapshotId: string;
}): Promise<ResolvedDimensionFindings | null> {
  if (!context.hasPremiumFeature("dimension-findings")) return null;
  const doc =
    await context.models.dimensionFindings.getBySnapshotId(snapshotId);
  if (!doc) return null;
  return resolveWithDag(context, doc);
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

  const dagIds = [
    ...new Set(
      docs.flatMap((doc) => (typeof doc.dagId === "string" ? [doc.dagId] : [])),
    ),
  ];
  const statusById = new Map(
    (dagIds.length ? await context.models.dags.getByIds(dagIds) : []).map(
      (dag) => [dag.id, dag.status] as const,
    ),
  );

  return new Map(
    docs.map((doc) => [
      doc.snapshotId,
      resolveDimensionFindings(
        doc,
        doc.dagId ? (statusById.get(doc.dagId) ?? null) : null,
      ),
    ]),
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
  const latest = await resolveWithDag(context, doc);
  return { snapshotId: latest.snapshotId, status: latest.status };
}

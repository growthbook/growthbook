import { ApiReqContext } from "back-end/types/api";
import { DimensionFindingsModel } from "back-end/src/enterprise/models/DimensionFindingsModel";
import { computeMissingDimensionFindingsForExposureDimensions } from "back-end/src/enterprise/services/exposureDimensionFindings";
import { dangerousFindSnapshotStatusesByIds } from "back-end/src/models/ExperimentSnapshotModel";
import { DagNodeHandler } from "back-end/src/services/dags";

/**
 * A breakdown stores its rows before it claims its snapshot and publishes them
 * after, so a cleanup landing in between would close the document over rows
 * that had already earned publication. Those are published here instead.
 */
async function publishWonDimensionFindings(
  context: ApiReqContext,
  findingsId: string,
): Promise<void> {
  const doc = await context.models.dimensionFindings.getById(findingsId);
  if (!doc) return;

  const prepared = Object.entries(doc.dimensions).flatMap(
    ([dimensionId, entry]) =>
      entry.status === "prepared" && entry.snapshotId
        ? [{ dimensionId, breakdownSnapshotId: entry.snapshotId }]
        : [],
  );
  if (!prepared.length) return;

  const succeeded = new Set(
    (
      await dangerousFindSnapshotStatusesByIds(
        prepared.map((entry) => entry.breakdownSnapshotId),
      )
    )
      .filter((snapshot) => snapshot.status === "success")
      .map((snapshot) => snapshot.id),
  );

  for (const { dimensionId, breakdownSnapshotId } of prepared) {
    if (!succeeded.has(breakdownSnapshotId)) continue;
    await context.models.dimensionFindings.promoteDimensionFindingsEntry(
      doc.snapshotId,
      dimensionId,
      breakdownSnapshotId,
    );
  }
}

const completeFindings: DagNodeHandler["actions"]["start"] = async ({
  context,
  node,
}) => {
  await computeMissingDimensionFindingsForExposureDimensions(
    context,
    node.targetId,
  );
  await publishWonDimensionFindings(context, node.targetId);
  return (await context.models.dimensionFindings.markComplete(node.targetId))
    ? "completed"
    : "unchanged";
};

export const dimensionFindingsCleanupDagNodeHandler: DagNodeHandler = {
  dangerousGetFoundStates: async (nodes) => {
    const targetIds = [...new Set(nodes.map((node) => node.targetId))];
    const findings =
      await DimensionFindingsModel.dangerousFindCompletionByIds(targetIds);
    return new Map(
      findings.map(({ id, completedAt }) => [
        id,
        completedAt === null
          ? { status: "queued", deferred: false }
          : { status: "success" },
      ]),
    );
  },
  dangerousDropQueued: (targetId) =>
    DimensionFindingsModel.dangerousMarkComplete(targetId),
  actions: {
    start: completeFindings,
    // Cleanup still runs when an expired DAG drops its queued nodes.
    drop: completeFindings,
    // Findings never enter the running or error states.
    retry: async () => "unchanged",
    "fail-stalled": async () => "unchanged",
  },
};

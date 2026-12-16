import omit from "lodash/omit";
import { DagInterface, DagNode, dagValidator } from "shared/validators";
import { assertValidDagNodes } from "back-end/src/services/dags";
import { logger } from "back-end/src/util/logger";
import { getCollection } from "back-end/src/util/mongo.util";
import { errorStringFromZodResult } from "back-end/src/util/validation";
import { CasConflictError, MakeModelClass } from "./BaseModel";

export const COLLECTION_NAME = "dags";

const BaseClass = MakeModelClass({
  schema: dagValidator,
  collectionName: COLLECTION_NAME,
  idPrefix: "dag_",
  globallyUniquePrimaryKeys: true,
  // No organization prefix: dangerousFindAllActive is a cross-tenant query
  additionalIndexes: [{ fields: { status: 1 } }],
});

// A newer worker may have written a node type this worker cannot execute.
function parseActiveDag(doc: Record<string, unknown>): DagInterface | null {
  const parsed = dagValidator.safeParse(doc);
  if (parsed.success) return parsed.data;
  logger.warn(
    {
      dagId: doc.id,
      organization: doc.organization,
      error: errorStringFromZodResult(parsed),
    },
    "Skipping an active DAG that does not match the schema",
  );
  return null;
}

export class DagModel extends BaseClass {
  protected async customValidation(doc: DagInterface) {
    assertValidDagNodes(doc.nodes);
  }

  /**
   * Reserves the new attempt before its target is stored, only while the node
   * is still on the failed attempt the caller saw.
   *
   * The attempt is matched by its number as well as its target, so a retry
   * that reuses the same target is still recorded only once.
   *
   * Compare-and-swap with a plain $set of the whole array, so it needs no
   * array update operators.
   */
  public async reserveRetry(
    dagId: string,
    failed: Pick<DagNode, "id" | "targetId" | "previousTargetIds">,
    toTargetId: string,
  ): Promise<boolean> {
    const isFailedAttempt = (node: DagNode) =>
      node.id === failed.id &&
      node.targetId === failed.targetId &&
      node.previousTargetIds.length === failed.previousTargetIds.length;
    const updated = await this.updateWithCas(
      dagId,
      ["status", "nodes", "dateUpdated"],
      (dag) => {
        if (dag.status !== "active" || !dag.nodes.some(isFailedAttempt)) {
          return null;
        }
        return {
          nodes: dag.nodes.map((node) =>
            isFailedAttempt(node)
              ? {
                  ...node,
                  targetId: toTargetId,
                  retryPending: true as const,
                  previousTargetIds: [...node.previousTargetIds, node.targetId],
                }
              : node,
          ),
        };
      },
    );
    return updated !== null;
  }

  /**
   * Closes the DAG, unless it changed since the caller read it: the caller
   * decided to close it from that read.
   */
  public async markDone(dag: DagInterface): Promise<void> {
    if (dag.status !== "active") return;
    try {
      await this.updateIfUnchanged(dag, { status: "done" });
    } catch (e) {
      if (!(e instanceof CasConflictError)) throw e;
    }
  }

  /**
   * Ends the reservation once the retry is stored, removing the field so the
   * node is back to the shape it had before. False when the DAG was closed or
   * the node moved on, so the caller can discard the retry.
   */
  public async endRetryReservation(
    dagId: string,
    nodeId: string,
    targetId: string,
  ): Promise<boolean> {
    const isRetry = (node: DagNode) =>
      node.id === nodeId && node.targetId === targetId;
    const updated = await this.updateWithCas(
      dagId,
      ["status", "nodes", "dateUpdated"],
      (dag) => {
        if (dag.status !== "active" || !dag.nodes.some(isRetry)) return null;
        return {
          nodes: dag.nodes.map((node) =>
            isRetry(node) ? omit(node, "retryPending") : node,
          ),
        };
      },
    );
    return updated !== null;
  }

  public async getActiveById(id: string): Promise<DagInterface | null> {
    const doc = await this.getById(id);
    return doc?.status === "active" ? parseActiveDag(doc) : null;
  }

  /** Cross-tenant query for the DAG job's sweep. */
  public static async dangerousFindAllActive(): Promise<DagInterface[]> {
    const docs = await getCollection(COLLECTION_NAME)
      .find({ status: "active" }, { projection: { _id: 0 } })
      .toArray();
    return docs.map(parseActiveDag).filter((dag) => dag !== null);
  }

  /** Cross-tenant close for the DAG job's sweep. */
  public static async dangerousMarkDone(dagId: string): Promise<void> {
    await getCollection(COLLECTION_NAME).updateOne(
      { id: dagId, status: "active" },
      { $set: { status: "done", dateUpdated: new Date() } },
    );
  }

  protected canRead() {
    return true;
  }
  protected canCreate() {
    return true;
  }
  protected canUpdate() {
    return true;
  }
  protected canDelete() {
    return true;
  }
}

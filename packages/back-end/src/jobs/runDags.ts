import Agenda, { Job } from "agenda";
import { DagInterface, DagNode } from "shared/validators";
import { DagModel } from "back-end/src/models/DagModel";
import {
  DagAction,
  DagNodeFoundState,
  DagNodeHandler,
  DagNodeState,
  getDagActions,
} from "back-end/src/services/dags";
import { dimensionFindingsCleanupDagNodeHandler } from "back-end/src/enterprise/services/dimensionFindingsCleanupDagNode";
import { experimentSnapshotDagNodeHandler } from "back-end/src/services/experimentSnapshotDagNode";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import {
  queueDagTick,
  queueDagTickAfter,
  RUN_DAG_TICK,
} from "back-end/src/services/dagTicks";
import { logger } from "back-end/src/util/logger";

const QUEUE_DAG_TICKS = "queueDagTicks";

type RunDagTickJob = Job<{ organization: string; dagId: string }>;

const DAG_NODE_HANDLERS: Record<DagNode["type"], DagNodeHandler> = {
  "experiment-snapshot": experimentSnapshotDagNodeHandler,
  "dimension-findings-cleanup": dimensionFindingsCleanupDagNodeHandler,
};

export default async function (agenda: Agenda) {
  agenda.define(QUEUE_DAG_TICKS, sweepDags);
  agenda.define(RUN_DAG_TICK, runDagTick);

  const sweepJob = agenda.create(QUEUE_DAG_TICKS, {});
  sweepJob.unique({});
  sweepJob.repeatEvery("1 minute");
  await sweepJob.save();
}

/** Reads the state of each node's current attempt, in one handler call per node type. */
async function readNodeStates(
  nodes: DagNode[],
): Promise<(node: DagNode) => DagNodeState> {
  const foundByType = new Map<
    DagNode["type"],
    Map<string, DagNodeFoundState>
  >();
  await Promise.all(
    [...new Set(nodes.map((node) => node.type))].map(async (type) => {
      const targets = nodes.filter((node) => node.type === type);
      foundByType.set(
        type,
        await DAG_NODE_HANDLERS[type].dangerousGetFoundStates(targets),
      );
    }),
  );

  return (node) => {
    const found = foundByType.get(node.type);
    if (!found) throw new Error(`No state was read for DAG node ${node.id}`);
    return found.get(node.targetId) ?? { status: "missing" };
  };
}

// A DAG older than this is closed as it stands, so one that can never finish
// stops being read on every sweep.
const DAG_MAX_AGE_MS = 48 * 60 * 60 * 1000;
const DAG_CLOSE_WITHOUT_TICK_GRACE_MS = 60 * 60 * 1000;

export function getActions(
  dag: Pick<DagInterface, "nodes" | "dateCreated">,
  stateOf: (node: DagNode) => DagNodeState,
  now: Date,
): DagAction[] {
  if (now.getTime() - dag.dateCreated.getTime() > DAG_MAX_AGE_MS) {
    // Nothing would ever start a node left queued by a DAG that is done
    return [
      ...dag.nodes
        .filter((node) =>
          ["queued", "retry-delayed"].includes(stateOf(node).status),
        )
        .map((node) => ({ type: "drop" as const, nodeId: node.id })),
      { type: "done" },
    ];
  }

  return getDagActions(dag, (node) => {
    const state = stateOf(node);
    return state.status === "missing" && node.retryPending
      ? { status: "retry-reserved" }
      : state;
  });
}

// Every active DAG and its nodes' states are read each minute.
// A DAG whose queued node can never start stays active until DAG_MAX_AGE_MS,
// unless its nodes finish first. Lower the cap if that list grows.
export async function sweepDags() {
  const dags = await DagModel.dangerousFindAllActive();
  const stateOf = await readNodeStates(dags.flatMap((dag) => dag.nodes));
  const now = new Date();

  for (const dag of dags) {
    // A tick closes its own DAG at the cap. One still active well past it
    // has a tick that cannot do so (for example its organization was
    // deleted), so it is closed here without one.
    if (
      now.getTime() - dag.dateCreated.getTime() >
      DAG_MAX_AGE_MS + DAG_CLOSE_WITHOUT_TICK_GRACE_MS
    ) {
      for (const node of dag.nodes) {
        await DAG_NODE_HANDLERS[node.type].dangerousDropQueued(node.targetId);
      }
      await DagModel.dangerousMarkDone(dag.id);
      continue;
    }
    if (!getActions(dag, stateOf, now).length) continue;
    await queueDagTick(dag.organization, dag.id, { coalesce: true });
  }
}

export async function runDagTick(job: RunDagTickJob) {
  const { organization, dagId } = job.attrs.data ?? {};
  if (!organization || !dagId) return;

  const context = await getContextForAgendaJobByOrgId(organization);
  const dag = await context.models.dags.getActiveById(dagId);
  if (!dag) return;

  const actions = getActions(dag, await readNodeStates(dag.nodes), new Date());
  let failed = false;
  let advance = false;
  for (const action of actions) {
    try {
      if (action.type === "done") {
        // Left active after a failure so the next sweep tries again
        if (!failed) await context.models.dags.markDone(dag);
        return;
      }
      const node = dag.nodes.find((n) => n.id === action.nodeId);
      if (!node) continue;
      const result = await DAG_NODE_HANDLERS[node.type].actions[action.type]({
        context,
        dag,
        node,
      });
      if (result === "unchanged") continue;
      if (result === "completed") {
        advance = true;
      } else if ("finished" in result) {
        queueDagTickAfter(organization, dagId, result.finished);
      } else {
        await queueDagTick(organization, dagId, result);
      }
    } catch (e) {
      failed = true;
      logger.error(
        { err: e, dagId: dag.id, action },
        "Failed to apply a DAG action",
      );
    }
  }
  // One tick covers all actions that finished during this pass.
  if (advance) await queueDagTick(organization, dagId);
}

import Agenda, { Job } from "agenda";
import { DagInterface, DagNode } from "shared/validators";
import { DagModel } from "back-end/src/models/DagModel";
import {
  DagAction,
  DagNodeHandler,
  DagNodeState,
  getDagActions,
} from "back-end/src/services/dags";
import { experimentSnapshotDagNodeHandler } from "back-end/src/services/experimentSnapshotDagNode";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { getAgendaInstance } from "back-end/src/services/queueing";
import { logger } from "back-end/src/util/logger";

const QUEUE_DAG_TICKS = "queueDagTicks";
const RUN_DAG_TICK = "runDagTick";

type RunDagTickJob = Job<{ organization: string; dagId: string }>;

const DAG_NODE_HANDLERS: Record<DagNode["type"], DagNodeHandler> = {
  "experiment-snapshot": experimentSnapshotDagNodeHandler,
};

export default async function (agenda: Agenda) {
  agenda.define(QUEUE_DAG_TICKS, sweepDags);
  agenda.define(RUN_DAG_TICK, runDagTick);

  const sweepJob = agenda.create(QUEUE_DAG_TICKS, {});
  sweepJob.unique({});
  sweepJob.repeatEvery("1 minute");
  await sweepJob.save();
}

/** The state of each node's current attempt, keyed by target ID, in one query per node type. */
async function getStatesByTargetId(
  nodes: DagNode[],
): Promise<Map<string, DagNodeState>> {
  const now = new Date();
  const states = await Promise.all(
    Object.entries(DAG_NODE_HANDLERS).map(([type, handler]) =>
      handler.dangerousGetStates(
        nodes.filter((node) => node.type === type).map((node) => node.targetId),
        now,
      ),
    ),
  );
  return new Map(states.flatMap((byTargetId) => [...byTargetId]));
}

// A DAG older than this is closed as it stands, so one that can never finish
// stops being read on every sweep.
const DAG_MAX_AGE_MS = 48 * 60 * 60 * 1000;
const DAG_CLOSE_WITHOUT_TICK_GRACE_MS = 60 * 60 * 1000;

export function getActions(
  dag: Pick<DagInterface, "nodes" | "dateCreated">,
  statesByTargetId: Map<string, DagNodeState>,
  now: Date,
): DagAction[] {
  const stateOf = (node: DagNode): DagNodeState =>
    statesByTargetId.get(node.targetId) ?? { status: "missing" };

  if (now.getTime() - dag.dateCreated.getTime() > DAG_MAX_AGE_MS) {
    // Nothing would ever start a node left queued by a DAG that is done
    return [
      ...dag.nodes
        .filter((node) => stateOf(node).status === "queued")
        .map((node) => ({ type: "drop" as const, nodeId: node.id })),
      { type: "done" },
    ];
  }

  return getDagActions(
    dag,
    new Map(dag.nodes.map((node) => [node.id, stateOf(node)])),
  );
}

// Every active DAG and its snapshots' statuses are read each minute.
// A DAG whose queued node can never start stays active until DAG_MAX_AGE_MS,
// unless its experiment is updated first. Lower the cap if that list grows.
export async function sweepDags() {
  const dags = await DagModel.dangerousFindAllActive();
  const states = await getStatesByTargetId(dags.flatMap((dag) => dag.nodes));
  const now = new Date();

  for (const dag of dags) {
    // A tick closes its own DAG at the cap. One still active well past it has
    // a tick that cannot do so (for example its organization was deleted), so
    // it is closed here without one.
    if (
      now.getTime() - dag.dateCreated.getTime() >
      DAG_MAX_AGE_MS + DAG_CLOSE_WITHOUT_TICK_GRACE_MS
    ) {
      for (const node of dag.nodes) {
        await DAG_NODE_HANDLERS[node.type].dangerousDropQueued([node.targetId]);
      }
      await DagModel.dangerousMarkDone(dag.id);
      continue;
    }
    if (!getActions(dag, states, now).length) continue;
    const job = getAgendaInstance().create(RUN_DAG_TICK, {
      organization: dag.organization,
      dagId: dag.id,
    });
    job.unique({ organization: dag.organization, dagId: dag.id });
    job.schedule(new Date());
    await job.save();
  }
}

export async function runDagTick(job: RunDagTickJob) {
  const { organization, dagId } = job.attrs.data ?? {};
  if (!organization || !dagId) return;

  const context = await getContextForAgendaJobByOrgId(organization);
  const dag = await context.models.dags.getById(dagId);
  if (!dag || dag.status !== "active") return;

  const actions = getActions(
    dag,
    await getStatesByTargetId(dag.nodes),
    new Date(),
  );
  let failed = false;
  for (const action of actions) {
    try {
      if (action.type === "done") {
        // Left active after a failure so the next sweep tries again
        if (!failed) await context.models.dags.markDone(dag.id);
        continue;
      }
      const node = dag.nodes.find((n) => n.id === action.nodeId);
      if (!node) continue;
      await DAG_NODE_HANDLERS[node.type].actions[action.type]({
        context,
        dag,
        node,
      });
    } catch (e) {
      failed = true;
      logger.error(
        { err: e, dagId: dag.id, action },
        "Failed to apply a DAG action",
      );
    }
  }
}

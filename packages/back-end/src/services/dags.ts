import { DagInterface, DagNode } from "shared/validators";
import { ApiReqContext } from "back-end/types/api";

/** The state of a node whose target exists. */
export type DagNodeFoundState =
  // createdAt: what a retry's delay is counted from
  | { status: "queued"; createdAt: Date | null }
  | { status: "success" }
  // stalled: started, but its handler judges it will never progress
  | { status: "running"; stalled: boolean }
  | { status: "error"; retryable: boolean };

export type DagNodeState =
  | Exclude<DagNodeFoundState, { status: "queued" }>
  | { status: "queued"; deferred: boolean }
  // The node points at a retry whose target is not stored yet
  | { status: "reserved" }
  | { status: "missing" };

export type DagAction =
  // start: run a queued node once its dependency condition is met
  // drop: delete a queued node that can no longer start
  // retry: queue a new attempt of a node that failed
  // fail-stalled: mark a stalled running node as failed
  | { type: "start" | "drop" | "retry" | "fail-stalled"; nodeId: string }
  // done: every node is finished (success or not), so the DAG can be closed
  | { type: "done" };

export type DagNodeAction = Exclude<DagAction["type"], "done">;

export type DagActionResult =
  // The target's state changed, so the DAG is checked again at once
  | "completed"
  | "skipped"
  // The target cannot start yet. It stays queued and is tried again later.
  | "blocked"
  | { running: Promise<void> };

type DagNodeActionArgs = {
  context: ApiReqContext;
  dag: DagInterface;
  node: DagNode;
};

/** How a node type creates another attempt. The DAG job does the rest. */
export type DagNodeRetries = {
  newTargetId: () => string;
  /**
   * Stores a queued copy of the failed target under the given ID. Another
   * worker may have stored it already: that copy is kept and its date returned.
   * Null when there is nothing left to retry.
   */
  createRetry: (args: {
    context: ApiReqContext;
    failedTargetId: string;
    retryTargetId: string;
  }) => Promise<{ createdAt: Date } | null>;
};

/** What a node type supplies so the DAG job can run its nodes. */
export type DagNodeHandler = {
  // Takes no organization context: the sweep reads every active DAG.
  // Must return every target that exists, keyed by its ID: the job reads one
  // that is left out as missing, which ends what depends on it.
  dangerousGetFoundStates: (
    nodes: DagNode[],
  ) => Promise<Map<string, DagNodeFoundState>>;
  dangerousDropQueued: (targetId: string) => Promise<void>;
  actions: Record<
    Exclude<DagNodeAction, "retry">,
    (args: DagNodeActionArgs) => Promise<DagActionResult>
  >;
  // Null for a type that never reports a retryable error
  retries: DagNodeRetries | null;
};

// A retry that started at once would spend every attempt on one short outage.
export function getRetryStartAt(createdAt: Date, retryNumber: number): Date {
  const seconds = retryNumber === 1 ? 10 : retryNumber === 2 ? 30 : 45;
  return new Date(createdAt.getTime() + seconds * 1000);
}

export function getDagNodeState(
  node: DagNode,
  found: DagNodeFoundState | undefined,
  now: Date,
): DagNodeState {
  if (!found) return { status: node.retryPending ? "reserved" : "missing" };
  if (found.status !== "queued") return found;
  const retryNumber = node.previousTargetIds.length;
  return {
    status: "queued",
    deferred:
      retryNumber > 0 &&
      found.createdAt !== null &&
      now < getRetryStartAt(found.createdAt, retryNumber),
  };
}

/**
 * Throws unless node IDs are unique, every dependency is a node of the DAG,
 * and no node depends on itself, directly or through other nodes.
 */
export function assertValidDagNodes(nodes: DagNode[]): void {
  const ids = new Set(nodes.map((node) => node.id));
  if (ids.size !== nodes.length) {
    throw new Error("DAG node IDs must be unique");
  }
  if (nodes.some((node) => node.dependsOn.some((id) => !ids.has(id)))) {
    throw new Error("DAG nodes can only depend on nodes of the same DAG");
  }
  // Resolve nodes whose dependencies are all resolved; a pass that resolves
  // nothing means the rest depend on each other.
  const resolved = new Set<string>();
  while (resolved.size < nodes.length) {
    const ready = nodes.filter(
      (node) =>
        !resolved.has(node.id) &&
        node.dependsOn.every((id) => resolved.has(id)),
    );
    if (!ready.length) {
      throw new Error("DAG nodes cannot depend on each other in a cycle");
    }
    ready.forEach((node) => resolved.add(node.id));
  }
}

/** What a DAG needs done next, given the state of each node's current attempt. */
export function getDagActions(
  dag: Pick<DagInterface, "nodes">,
  stateOf: (node: DagNode) => DagNodeState,
): DagAction[] {
  const nodesById = new Map(dag.nodes.map((node) => [node.id, node]));

  const canRetry = (node: DagNode): boolean => {
    const state = stateOf(node);
    return (
      state.status === "error" &&
      state.retryable &&
      node.previousTargetIds.length + 1 < node.maxAttempts
    );
  };
  // A node is finished once nothing more will happen to it
  const isFinished = (nodeId: string): boolean => {
    const node = nodesById.get(nodeId);
    if (!node) return true;
    const state = stateOf(node);
    switch (state.status) {
      case "success":
      case "missing":
        return true;
      case "error":
        return !canRetry(node);
      case "reserved":
      case "queued":
      case "running":
        return false;
      default:
        state satisfies never;
        throw new Error(`Unknown DAG node state: ${JSON.stringify(state)}`);
    }
  };

  const actions: DagAction[] = [];
  for (const node of dag.nodes) {
    const state = stateOf(node);
    switch (state.status) {
      case "queued": {
        if (state.deferred) break;
        const succeeded = (id: string) => {
          const dependency = nodesById.get(id);
          return !!dependency && stateOf(dependency).status === "success";
        };
        const startsWhenFinished = node.startsWhenDependencies === "finished";
        if (node.dependsOn.every(startsWhenFinished ? isFinished : succeeded)) {
          actions.push({ type: "start", nodeId: node.id });
        } else if (
          !startsWhenFinished &&
          node.dependsOn.some((id) => isFinished(id) && !succeeded(id))
        ) {
          // A dependency ended without succeeding, so this can never start
          actions.push({ type: "drop", nodeId: node.id });
        }
        break;
      }
      case "reserved":
        // Resume this retry even when it is the last attempt allowed: it was
        // counted against maxAttempts when it was reserved.
        actions.push({ type: "retry", nodeId: node.id });
        break;
      case "error":
        if (canRetry(node)) actions.push({ type: "retry", nodeId: node.id });
        break;
      case "running":
        // Whoever started it: nothing else ends a run that never got going
        if (state.stalled) {
          actions.push({ type: "fail-stalled", nodeId: node.id });
        }
        break;
      case "success":
      case "missing":
        break;
      default:
        state satisfies never;
        throw new Error(`Unknown DAG node state: ${JSON.stringify(state)}`);
    }
  }

  if (dag.nodes.every((node) => isFinished(node.id))) {
    actions.push({ type: "done" });
  }
  return actions;
}

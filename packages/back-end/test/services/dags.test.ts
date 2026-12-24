import { DagNode } from "shared/validators";
import {
  assertValidDagNodes,
  DagNodeState,
  getDagActions,
  getDagNodeState,
} from "back-end/src/services/dags";

const node = (id: string, overrides: Partial<DagNode> = {}): DagNode => ({
  id,
  dependsOn: id === "main" ? [] : ["main"],
  type: "experiment-snapshot",
  targetId: `snp_${id}`,
  previousTargetIds: [],
  maxAttempts: id === "main" ? 1 : 3,
  ...overrides,
});

const actions = (
  states: Record<string, DagNodeState>,
  nodes: DagNode[] = [node("main"), node("a"), node("b")],
) =>
  getDagActions({ nodes }, (n) => {
    const state = states[n.id];
    if (!state) throw new Error(`The test gave no state for node ${n.id}`);
    return state;
  });

const running: DagNodeState = { status: "running", stalled: false };
const queued: DagNodeState = { status: "queued", deferred: false };
const success: DagNodeState = { status: "success" };
const missing: DagNodeState = { status: "missing" };
const error = (retryable = true): DagNodeState => ({
  status: "error",
  retryable,
});

describe("getDagNodeState", () => {
  const now = new Date("2026-01-01T12:00:00Z");
  const createdAgo = (age: number) => ({
    status: "queued" as const,
    createdAt: new Date(now.getTime() - age),
  });

  it.each([
    [1, 10_000],
    [2, 30_000],
    [3, 45_000],
    [4, 45_000],
  ])("holds retry %i for exactly %i ms", (retryNumber, delay) => {
    const retry = node("a", {
      previousTargetIds: Array.from(
        { length: retryNumber },
        (_, i) => `snp_prior_${i}`,
      ),
    });
    expect(getDagNodeState(retry, createdAgo(delay - 1), now)).toEqual({
      status: "queued",
      deferred: true,
    });
    expect(getDagNodeState(retry, createdAgo(delay), now)).toEqual(queued);
  });

  it("does not hold a first attempt", () => {
    expect(getDagNodeState(node("a"), createdAgo(0), now)).toEqual(queued);
  });

  it("tells a retry that was reserved but not stored from a missing target", () => {
    expect(getDagNodeState(node("a"), undefined, now)).toEqual(missing);
    expect(
      getDagNodeState(node("a", { retryPending: true }), undefined, now),
    ).toEqual({ status: "reserved" });
  });
});

describe("getDagActions", () => {
  it("waits while a dependency is still running", () => {
    expect(actions({ main: running, a: queued, b: queued })).toEqual([]);
  });

  it("starts queued nodes once every dependency succeeded", () => {
    expect(actions({ main: success, a: queued, b: running })).toEqual([
      { type: "start", nodeId: "a" },
    ]);
  });

  it("keeps a deferred node queued even when its dependencies succeeded", () => {
    expect(
      actions({ main: success, a: { ...queued, deferred: true }, b: success }),
    ).toEqual([]);
  });

  it("waits for every dependency, not just one", () => {
    const nodes = [
      node("main"),
      node("a"),
      node("c", { dependsOn: ["main", "a"] }),
    ];
    expect(actions({ main: success, a: running, c: queued }, nodes)).toEqual(
      [],
    );
    expect(actions({ main: success, a: success, c: queued }, nodes)).toEqual([
      { type: "start", nodeId: "c" },
    ]);
  });

  it("drops queued nodes when a dependency failed for good or is missing", () => {
    const drops = [
      { type: "drop", nodeId: "a" },
      { type: "drop", nodeId: "b" },
    ];
    // The main node has a single attempt, so its failure is final
    expect(actions({ main: error(), a: queued, b: queued })).toEqual(drops);
    expect(actions({ main: missing, a: queued, b: queued })).toEqual(drops);
  });

  it("drops a queued node whose dependency is not a node of the DAG", () => {
    expect(
      actions({ a: queued }, [node("a", { dependsOn: ["ghost"] })]),
    ).toEqual([{ type: "drop", nodeId: "a" }]);
  });

  describe("a node that starts when its dependencies are finished", () => {
    const nodes = [
      node("main"),
      node("a"),
      node("cleanup", {
        dependsOn: ["main", "a"],
        startsWhenDependencies: "finished",
      }),
    ];
    const start = { type: "start", nodeId: "cleanup" };

    it("starts however its dependencies ended", () => {
      expect(
        actions({ main: success, a: error(false), cleanup: queued }, nodes),
      ).toEqual([start]);
      // The main node has a single attempt, so its failure is final
      expect(
        actions({ main: error(), a: missing, cleanup: queued }, nodes),
      ).toEqual([start]);
    });

    it("waits for a dependency that is not finished, and is never dropped", () => {
      expect(
        actions({ main: success, a: running, cleanup: queued }, nodes),
      ).toEqual([]);
      expect(
        actions({ main: success, a: error(), cleanup: queued }, nodes),
      ).toEqual([{ type: "retry", nodeId: "a" }]);
      expect(
        actions({ main: error(), a: queued, cleanup: queued }, nodes),
      ).toEqual([{ type: "drop", nodeId: "a" }]);
    });
  });

  it("resumes a reserved retry even when it is the last attempt", () => {
    const last = node("a", {
      targetId: "snp_a_3",
      previousTargetIds: ["snp_a_1", "snp_a_2"],
      retryPending: true,
    });
    expect(
      actions({ main: success, a: { status: "reserved" } }, [
        node("main"),
        last,
      ]),
    ).toEqual([{ type: "retry", nodeId: "a" }]);
  });

  it("does not drop a node whose failed dependency will be retried", () => {
    const nodes = [node("main"), node("a"), node("c", { dependsOn: ["a"] })];
    expect(actions({ main: success, a: error(), c: queued }, nodes)).toEqual([
      { type: "retry", nodeId: "a" },
    ]);
  });

  it("retries a failed node until its attempts run out", () => {
    const secondAttempt = node("a", { previousTargetIds: ["snp_1"] });
    const lastAttempt = node("a", { previousTargetIds: ["snp_1", "snp_2"] });

    expect(
      actions({ main: success, a: error() }, [node("main"), secondAttempt]),
    ).toEqual([{ type: "retry", nodeId: "a" }]);
    expect(
      actions({ main: success, a: error() }, [node("main"), lastAttempt]),
    ).toEqual([{ type: "done" }]);
  });

  it("does not retry a non-retryable failure or a missing node", () => {
    expect(actions({ main: success, a: error(false), b: success })).toEqual([
      { type: "done" },
    ]);
    expect(actions({ main: success, a: missing, b: success })).toEqual([
      { type: "done" },
    ]);
  });

  it("keeps the DAG open for the siblings of a missing node", () => {
    expect(actions({ main: success, a: missing, b: queued })).toEqual([
      { type: "start", nodeId: "b" },
    ]);
    expect(actions({ main: success, a: missing, b: running })).toEqual([]);
    expect(actions({ main: success, a: missing, b: error() })).toEqual([
      { type: "retry", nodeId: "b" },
    ]);
  });

  it("fails a stalled run, whether its creator or the DAG started it", () => {
    const stalled: DagNodeState = { status: "running", stalled: true };
    expect(actions({ main: stalled, a: queued, b: queued })).toEqual([
      { type: "fail-stalled", nodeId: "main" },
    ]);
    expect(actions({ main: success, a: stalled, b: running })).toEqual([
      { type: "fail-stalled", nodeId: "a" },
    ]);
    // A retried node without dependencies, which the DAG started
    const retried = node("main", { maxAttempts: 3, previousTargetIds: ["x"] });
    expect(actions({ main: stalled }, [retried])).toEqual([
      { type: "fail-stalled", nodeId: "main" },
    ]);
  });

  it("is done only when every node is finished", () => {
    expect(actions({ main: success, a: success, b: running })).toEqual([]);
    expect(actions({ main: success, a: success, b: success })).toEqual([
      { type: "done" },
    ]);
    expect(actions({ main: success }, [node("main")])).toEqual([
      { type: "done" },
    ]);
  });
});

describe("assertValidDagNodes", () => {
  it("accepts a chain and a diamond", () => {
    expect(() =>
      assertValidDagNodes([
        node("main"),
        node("a"),
        node("b", { dependsOn: ["main", "a"] }),
      ]),
    ).not.toThrow();
    expect(() => assertValidDagNodes([])).not.toThrow();
  });

  it("rejects duplicate node IDs", () => {
    expect(() =>
      assertValidDagNodes([node("main"), node("a"), node("a")]),
    ).toThrow("unique");
  });

  it("rejects a dependency that is not a node of the DAG", () => {
    expect(() => assertValidDagNodes([node("a")])).toThrow("same DAG");
  });

  it("rejects a node that depends on itself, directly or through others", () => {
    expect(() =>
      assertValidDagNodes([node("a", { dependsOn: ["a"] })]),
    ).toThrow("cycle");
    expect(() =>
      assertValidDagNodes([
        node("main"),
        node("a", { dependsOn: ["main", "b"] }),
        node("b", { dependsOn: ["a"] }),
      ]),
    ).toThrow("cycle");
  });
});

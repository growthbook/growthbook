import type { FeatureInterface } from "shared/types/feature";
import type { Context } from "back-end/src/models/BaseModel";
import { onFeatureUpdate } from "back-end/src/models/FeatureModel";
import { withBufferedPayloadRefreshes } from "back-end/src/revisions/landingSequence";

const FEATURE_ID = "feat_straggler";
// What a restore reports and what an event is tagged with — keyed by type and id,
// since bare ids collide across collections.
const FEATURE_KEY = `feature:${FEATURE_ID}`;
const EMIT_PROBE = "emit-probe: live emit branch was taken";

function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function ctx(
  getAllProjectIds: () => Promise<string[]>,
  emitAttempted: jest.Mock,
): Context {
  return {
    org: {
      id: "org_straggler",
      settings: { environments: [{ id: "production", description: "" }] },
      isVercelIntegration: false,
    },
    // The first lookup is `onFeatureUpdate`'s; the next is the live emit's.
    getAllProjectIds: jest
      .fn()
      .mockImplementationOnce(getAllProjectIds)
      .mockImplementation(async () => {
        emitAttempted();
        throw new Error(EMIT_PROBE);
      }),
    sdkPayloadRefreshBuffer: null,
    bulkPublishDeferredEvents: null,
  } as unknown as Context;
}

const before = {
  id: FEATURE_ID,
  organization: "org_straggler",
  version: 1,
  valueType: "boolean",
  defaultValue: "false",
  description: "before",
  owner: "",
  tags: [],
  project: "",
  rules: [],
  environmentSettings: { production: { enabled: true, rules: [] } },
  dateCreated: new Date(0),
  dateUpdated: new Date(0),
} as unknown as FeatureInterface;
const after = { ...before, description: "after" } as FeatureInterface;

/**
 * `onFeatureUpdate` fired fire-and-forget and suspended on its project lookup: the
 * landing must wait for it, so its event is judged by that landing, never a later one.
 *
 * No module mocks. The seam is the second `getAllProjectIds` call, which
 * `logFeatureUpdatedEvent` awaits as its first statement, so a throw there marks the
 * live-emit branch as taken without reaching mongoose.
 */
describe("onFeatureUpdate suspended inside a landing", () => {
  it("holds the landing open and emits once it stands", async () => {
    const projectIds = gate<string[]>();
    const emitAttempted = jest.fn();
    const context = ctx(() => projectIds.promise, emitAttempted);
    let settled = false;

    const landing = withBufferedPayloadRefreshes(
      context,
      "landing",
      async () => {
        onFeatureUpdate(context, before, after).catch(() => undefined);
      },
    ).then(() => (settled = true));

    await new Promise((r) => setTimeout(r, 10));
    expect(settled).toBe(false);
    projectIds.resolve([]);
    await landing;

    expect(emitAttempted).toHaveBeenCalledTimes(1);
  });

  it("stays silent when the landing rolls the feature back", async () => {
    const projectIds = gate<string[]>();
    const emitAttempted = jest.fn();
    const context = ctx(() => projectIds.promise, emitAttempted);

    await expect(
      withBufferedPayloadRefreshes(context, "landing", async () => {
        onFeatureUpdate(context, before, after).catch(() => undefined);
        context.bulkPublishRestoredEntities?.add(FEATURE_KEY);
        setTimeout(() => projectIds.resolve([]), 10);
        throw new Error("landing failed");
      }),
    ).rejects.toThrow("landing failed");

    expect(emitAttempted).not.toHaveBeenCalled();
  });
});

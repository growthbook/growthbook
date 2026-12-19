import request from "supertest";
import mongoose from "mongoose";
import type { Request } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { setupApp } from "./api.setup";

// Commit-phase failure coverage for POST /api/v1/releases/publish-revisions:
// inject a fault into the FEATURE apply (after the constant already applied)
// and assert the full compensation contract — pre-images restored, revisions
// reopened, zero success-side signals, revision.publishFailed emitted per
// item with the shared correlation token.

// Fault injection at the cleanest seam: the bulk adapter registry. The
// feature adapter's applyPrecomputed throws AFTER the constant item already
// applied, so compensation must restore a committed entity write, release
// both claims, and suppress all success-side signals. The lazy Proxy defers
// requireActual to first property access, dodging model-module import cycles.
let mockFailFeatureApply = false;
let mockFailConstantRestore = false;
let mockFailConstantReleaseClaim = false;
let mockFeatureClaimConflict = false;
let mockFeatureReleaseNoop = false;
let mockConstantAppliedNothing = false;
let mockFailConstantApply = false;
let mockFeatureSafeRolloutPoison: unknown = null;
let mockFeatureCreatedRampScheduleIds: string[] | null = null;
let mockBeforeFeatureApply: (() => Promise<void>) | null = null;
// The no-op self-heal replay: a real durable write, and a way to make a later one
// throw so the run aborts after that write has landed.
let mockConstantNoOpReplay: ((context: unknown) => Promise<void>) | null = null;
let mockFailConstantNoOpMerge = false;
jest.mock("back-end/src/revisions/bulkPublish/registry", () => {
  return new Proxy(
    {},
    {
      get(_target, prop: string) {
        const actual = jest.requireActual(
          "back-end/src/revisions/bulkPublish/registry",
        );
        if (prop !== "getBulkAdapter") return actual[prop];
        return (type: string) => {
          const adapter = actual.getBulkAdapter(type);
          if (type === "feature") {
            return {
              ...adapter,
              claim: async (...args: unknown[]) => {
                // Simulate a lost claim CAS (concurrent edit since plan).
                if (mockFeatureClaimConflict) return false;
                return adapter.claim(...args);
              },
              applyPrecomputed: async (...args: unknown[]) => {
                if (mockBeforeFeatureApply) await mockBeforeFeatureApply();
                if (mockFailFeatureApply) {
                  throw new Error("simulated infra failure");
                }
                const r = await adapter.applyPrecomputed(...args);
                // Inject a satellite whose reversal will fail, to exercise the
                // "leave the feature whole at published" gate in compensation.
                if (mockFeatureSafeRolloutPoison) {
                  const ds = args[3] as { safeRollouts?: unknown[] };
                  ds.safeRollouts = [
                    ...(ds.safeRollouts ?? []),
                    mockFeatureSafeRolloutPoison,
                  ];
                }
                if (mockFeatureCreatedRampScheduleIds) {
                  (
                    args[3] as { createdRampScheduleIds?: string[] }
                  ).createdRampScheduleIds = mockFeatureCreatedRampScheduleIds;
                }
                return r;
              },
              releaseClaim: async (...args: unknown[]) => {
                // Simulate a no-op reopen (concurrent publish re-stamped, so
                // the claimStamp filter matches nothing): revision stays merged.
                if (mockFeatureReleaseNoop) return false;
                return adapter.releaseClaim(...args);
              },
            };
          }
          if (type === "constant") {
            return {
              ...adapter,
              applyPrecomputed: async (...args: unknown[]) => {
                if (mockFailConstantApply) {
                  throw new Error("simulated constant apply failure");
                }
                // Simulate an apply that fails BEFORE its entity write: the
                // adapter reports what it persisted at the write itself, so
                // "no baseline" now means nothing of ours is live.
                if (mockConstantAppliedNothing) {
                  throw new Error("simulated failure before the entity write");
                }
                return await adapter.applyPrecomputed(...args);
              },
              restorePreImage: async (...args: unknown[]) => {
                if (mockFailConstantRestore) {
                  throw new Error("simulated restore failure");
                }
                return adapter.restorePreImage(...args);
              },
              releaseClaim: async (...args: unknown[]) => {
                if (mockFailConstantReleaseClaim) {
                  throw new Error("simulated release-claim failure");
                }
                return adapter.releaseClaim(...args);
              },
              prepareNoOpMerge: async (...args: unknown[]) => {
                if (mockFailConstantNoOpMerge) {
                  throw new Error("simulated no-op self-heal failure");
                }
                if (mockConstantNoOpReplay) {
                  await mockConstantNoOpReplay(args[0]);
                  return;
                }
                return adapter.prepareNoOpMerge?.(...args);
              },
            };
          }
          return adapter;
        };
      },
    },
  );
});

// A Constant or Config update logs its `.updated` event from a fire-and-forget payload
// refresh, so it can land after the request returns — and after the shared cleanup,
// inside the next test. Track those refreshes so they can be awaited.
const mockPendingRefreshes = new Set<Promise<unknown>>();
jest.mock("back-end/src/services/constants", () => {
  const actual = jest.requireActual("back-end/src/services/constants");
  return {
    ...actual,
    resolvableValueChanged: (...args: unknown[]) => {
      const p = actual.resolvableValueChanged(...args);
      mockPendingRefreshes.add(p);
      p.finally(() => mockPendingRefreshes.delete(p)).catch(() => {});
      return p;
    },
  };
});

async function settleRefreshes() {
  while (mockPendingRefreshes.size) {
    await Promise.allSettled([...mockPendingRefreshes]);
  }
}

// `updateFeature` logs `feature.updated` from its own fire-and-forget `onFeatureUpdate`,
// a same-module call the mock above can't see, so wait for the event itself.
async function waitForEvent(filter: Record<string, unknown>) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const found = await mongoose.connection
      .collection("events")
      .findOne({ organizationId: ORG_ID, ...filter });
    if (found) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timed out waiting for event ${JSON.stringify(filter)}`);
}

const ORG_ID = "org_publish_failure";

const org = {
  id: ORG_ID,
  name: "Publish Failure",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  members: [],
  settings: {},
} as unknown as OrganizationInterface;

function makeContext(): ReqContextClass {
  const context = new ReqContextClass({
    org,
    auditUser: { type: "api_key", apiKey: "key_test" },
    role: "admin",
    req: { query: {}, headers: {}, body: {} } as unknown as Request,
  });
  context.hasPremiumFeature = () => true;
  return context;
}

const { app, setReqContext } = setupApp();

describe("POST /api/v1/releases/publish-revisions — commit failure", () => {
  // Runs before the shared cleanup, so no Constant or Config event outlives its test.
  afterEach(async () => {
    await settleRefreshes();
    mockConstantNoOpReplay = null;
    mockFailConstantNoOpMerge = false;
    mockFailFeatureApply = false;
    mockFailConstantRestore = false;
    mockFailConstantReleaseClaim = false;
    mockFeatureClaimConflict = false;
    mockFeatureReleaseNoop = false;
    mockConstantAppliedNothing = false;
    mockFailConstantApply = false;
    mockFeatureSafeRolloutPoison = null;
    mockFeatureCreatedRampScheduleIds = null;
    mockBeforeFeatureApply = null;
  });

  it("rolls back applied entities, reopens revisions, and emits only publishFailed", async () => {
    setReqContext(makeContext());
    const now = new Date();

    await mongoose.connection.collection("constants").insertOne({
      id: "const_fail-const",
      organization: ORG_ID,
      key: "fail-const",
      name: "fail-const",
      owner: "",
      type: "string",
      value: "before",
      dateCreated: now,
      dateUpdated: now,
    });
    const stageRes = await request(app)
      .put(`/api/v1/constants-revisions/fail-const/new/value`)
      .send({ value: "after" })
      .set("Authorization", "Bearer foo");
    expect(stageRes.status).toBe(200);
    const constVersion = stageRes.body.revision.version;

    await mongoose.connection.collection("features").insertOne({
      id: "fail-feat",
      organization: ORG_ID,
      owner: "",
      valueType: "string",
      defaultValue: "live",
      version: 1,
      environmentSettings: {},
      dateCreated: now,
      dateUpdated: now,
    });
    await mongoose.connection.collection("featurerevisions").insertMany([
      {
        organization: ORG_ID,
        featureId: "fail-feat",
        version: 1,
        baseVersion: 0,
        status: "published",
        defaultValue: "live",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
        datePublished: now,
      },
      {
        organization: ORG_ID,
        featureId: "fail-feat",
        version: 2,
        baseVersion: 1,
        status: "draft",
        defaultValue: "new-value",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
      },
    ]);

    mockFailFeatureApply = true;
    // Constant first: it fully applies before the feature apply throws, so
    // compensation must restore an already-committed entity write.
    const res = await request(app)
      .post("/api/v1/releases/publish-revisions")
      .send({
        revisions: [
          { entityType: "constant", key: "fail-const", version: constVersion },
          { entityType: "feature", id: "fail-feat", version: 2 },
        ],
      })
      .set("Authorization", "Bearer foo");
    expect(res.status).toBe(500);
    expect(res.body.message).toMatch(/rolled back/);

    // Pre-images restored on both entities.
    const constant = await mongoose.connection
      .collection("constants")
      .findOne({ organization: ORG_ID, key: "fail-const" });
    expect(constant?.value).toBe("before");
    const feature = await mongoose.connection
      .collection("features")
      .findOne({ organization: ORG_ID, id: "fail-feat" });
    expect(feature?.defaultValue).toBe("live");
    expect(feature?.version).toBe(1);

    // Claims released: both revisions are open again, not merged/published.
    const constRevision = await mongoose.connection
      .collection("revisions")
      .findOne({
        organization: ORG_ID,
        "target.type": "constant",
        version: constVersion,
      });
    expect(constRevision?.status).not.toBe("merged");
    const featRevision = await mongoose.connection
      .collection("featurerevisions")
      .findOne({ organization: ORG_ID, featureId: "fail-feat", version: 2 });
    expect(featRevision?.status).toBe("draft");

    // No success-side signals for the aborted release; publishFailed per item
    // with the shared per-attempt token.
    const events = await mongoose.connection
      .collection("events")
      .find({ organizationId: ORG_ID })
      .toArray();
    const names = events.map((e) => e.event);
    expect(names).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/revision\.published/)]),
    );
    expect(names).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/\.updated$/)]),
    );
    const failed = events.filter((e) =>
      /revision\.publishFailed/.test(e.event),
    );
    expect(failed.length).toBe(2);
    // Raw-doc path: the Mongo doc's `data` column holds the delivery payload,
    // whose Stripe-style `data.object` is the resource — consumers read
    // `data.object.bulkPublishId`; only raw reads see the double nesting.
    const tokens = failed.map(
      (e) => e.data?.data?.object?.bulkPublishId as string,
    );
    expect(tokens[0]).toMatch(/^pub_/);
    expect(new Set(tokens).size).toBe(1);
    for (const e of failed) {
      expect(e.data?.data?.object?.failureReason).toMatch(
        /simulated infra failure/,
      );
    }
  });

  it("reopens a behind-live draft with its own base after a failed release, so the retry keeps the newer live changes", async () => {
    setReqContext(makeContext());
    const now = new Date();
    const rule = (id: string) => ({
      id,
      type: "force",
      description: "",
      value: "true",
      enabled: true,
      allEnvironments: true,
    });
    const ruleIds = (doc: { rules?: { id: string }[] } | null) =>
      (doc?.rules ?? []).map((r) => r.id).sort();
    const revisionDoc = (
      version: number,
      baseVersion: number,
      status: string,
      rules: object[],
    ) => ({
      organization: ORG_ID,
      featureId: "behind-live",
      version,
      baseVersion,
      status,
      defaultValue: "false",
      rules,
      dateCreated: now,
      dateUpdated: now,
      ...(status === "published" ? { datePublished: now } : {}),
    });
    // Live is v2 (bob's rule); the draft v3 was based on v1 (alice's rule).
    await mongoose.connection.collection("features").insertOne({
      id: "behind-live",
      organization: ORG_ID,
      owner: "",
      valueType: "boolean",
      defaultValue: "false",
      version: 2,
      rules: [rule("fr_bob")],
      environmentSettings: {},
      dateCreated: now,
      dateUpdated: now,
    });
    await mongoose.connection
      .collection("featurerevisions")
      .insertMany([
        revisionDoc(1, 0, "published", []),
        revisionDoc(2, 1, "published", [rule("fr_bob")]),
        revisionDoc(3, 1, "draft", [rule("fr_alice")]),
      ]);
    const publish = () =>
      request(app)
        .post("/api/v1/releases/publish-revisions")
        .send({
          revisions: [{ entityType: "feature", id: "behind-live", version: 3 }],
        })
        .set("Authorization", "Bearer foo");

    mockFailFeatureApply = true;
    expect((await publish()).status).toBe(500);
    const reopened = await mongoose.connection
      .collection("featurerevisions")
      .findOne({ organization: ORG_ID, featureId: "behind-live", version: 3 });
    expect(reopened).toMatchObject({ status: "draft", baseVersion: 1 });
    expect(ruleIds(reopened)).toEqual(["fr_alice"]);
    expect(reopened?.environmentsEnabled).toBeUndefined();
    expect(reopened?.metadata).toBeUndefined();

    mockFailFeatureApply = false;
    expect((await publish()).status).toBe(200);
    const feature = await mongoose.connection
      .collection("features")
      .findOne({ organization: ORG_ID, id: "behind-live" });
    expect(feature?.version).toBe(3);
    expect(ruleIds(feature)).toEqual(["fr_alice", "fr_bob"]);
  });

  it("keeps a restore-failed item published and says so in its publishFailed event", async () => {
    setReqContext(makeContext());
    const now = new Date();

    await mongoose.connection.collection("constants").insertOne({
      id: "const_stuck-const",
      organization: ORG_ID,
      key: "stuck-const",
      name: "stuck-const",
      owner: "",
      type: "string",
      value: "before",
      dateCreated: now,
      dateUpdated: now,
    });
    const stageRes = await request(app)
      .put(`/api/v1/constants-revisions/stuck-const/new/value`)
      .send({ value: "after" })
      .set("Authorization", "Bearer foo");
    expect(stageRes.status).toBe(200);
    const constVersion = stageRes.body.revision.version;

    await mongoose.connection.collection("features").insertOne({
      id: "stuck-feat",
      organization: ORG_ID,
      owner: "",
      valueType: "string",
      defaultValue: "live",
      version: 1,
      environmentSettings: {},
      dateCreated: now,
      dateUpdated: now,
    });
    await mongoose.connection.collection("featurerevisions").insertMany([
      {
        organization: ORG_ID,
        featureId: "stuck-feat",
        version: 1,
        baseVersion: 0,
        status: "published",
        defaultValue: "live",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
        datePublished: now,
      },
      {
        organization: ORG_ID,
        featureId: "stuck-feat",
        version: 2,
        baseVersion: 1,
        status: "draft",
        defaultValue: "new-value",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
      },
    ]);

    // Constant applies, feature apply throws, then the constant's restore
    // ALSO fails: the constant must stay published (entity + revision) with
    // no contradictory publishFailed webhook, while the feature rolls back
    // and gets one.
    mockFailFeatureApply = true;
    mockFailConstantRestore = true;
    const res = await request(app)
      .post("/api/v1/releases/publish-revisions")
      .send({
        revisions: [
          { entityType: "constant", key: "stuck-const", version: constVersion },
          { entityType: "feature", id: "stuck-feat", version: 2 },
        ],
      })
      .set("Authorization", "Bearer foo");
    expect(res.status).toBe(500);
    expect(res.body.message).toMatch(/could not be fully rolled back/);

    // Per-item outcomes name the stuck entity — flat rows speaking the
    // caller's identifier vocabulary (config/constant keys, not internal ids).
    const byId = Object.fromEntries(
      (res.body.items as { id: string; status: string }[]).map((item) => [
        item.id,
        item.status,
      ]),
    );
    expect(byId["stuck-const"]).toBe("published");
    expect(byId["stuck-feat"]).toBe("rolled-back");

    // The stuck constant keeps the release state on both entity and revision.
    const constant = await mongoose.connection
      .collection("constants")
      .findOne({ organization: ORG_ID, key: "stuck-const" });
    expect(constant?.value).toBe("after");
    const constRevision = await mongoose.connection
      .collection("revisions")
      .findOne({
        organization: ORG_ID,
        "target.type": "constant",
        version: constVersion,
      });
    expect(constRevision?.status).toBe("merged");

    // The feature rolled back cleanly.
    const feature = await mongoose.connection
      .collection("features")
      .findOne({ organization: ORG_ID, id: "stuck-feat" });
    expect(feature?.defaultValue).toBe("live");
    const featRevision = await mongoose.connection
      .collection("featurerevisions")
      .findOne({ organization: ORG_ID, featureId: "stuck-feat", version: 2 });
    expect(featRevision?.status).toBe("draft");

    // The rolled-back feature and the still-published constant both notify;
    // the constant's reason says it was not rolled back.
    const failed = await mongoose.connection
      .collection("events")
      .find({ organizationId: ORG_ID, event: /revision\.publishFailed/ })
      .toArray();
    const reason = (
      match: (o: Record<string, { id?: string; key?: string }>) => boolean,
    ) =>
      failed.find((e) => match(e.data?.data?.object ?? {}))?.data?.data?.object
        ?.failureReason;
    expect(reason((o) => o.feature?.id === "stuck-feat")).toContain(
      "was rolled back",
    );
    expect(reason((o) => o.constant?.key === "stuck-const")).toContain(
      "could NOT be rolled back",
    );
  });

  it("reports an item whose reopen fails as published, not rolled-back", async () => {
    setReqContext(makeContext());
    const now = new Date();

    await mongoose.connection.collection("constants").insertOne({
      id: "const_reopen-fail",
      organization: ORG_ID,
      key: "reopen-fail",
      name: "reopen-fail",
      owner: "",
      type: "string",
      value: "before",
      dateCreated: now,
      dateUpdated: now,
    });
    const stageRes = await request(app)
      .put(`/api/v1/constants-revisions/reopen-fail/new/value`)
      .send({ value: "after" })
      .set("Authorization", "Bearer foo");
    expect(stageRes.status).toBe(200);
    const constVersion = stageRes.body.revision.version;

    await mongoose.connection.collection("features").insertOne({
      id: "reopen-feat",
      organization: ORG_ID,
      owner: "",
      valueType: "string",
      defaultValue: "live",
      version: 1,
      environmentSettings: {},
      dateCreated: now,
      dateUpdated: now,
    });
    await mongoose.connection.collection("featurerevisions").insertMany([
      {
        organization: ORG_ID,
        featureId: "reopen-feat",
        version: 1,
        baseVersion: 0,
        status: "published",
        defaultValue: "live",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
        datePublished: now,
      },
      {
        organization: ORG_ID,
        featureId: "reopen-feat",
        version: 2,
        baseVersion: 1,
        status: "draft",
        defaultValue: "new-value",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
      },
    ]);

    // Constant applies and its entity restore succeeds, but reopening its
    // revision (releaseClaim) throws: the entity is back at pre-image while
    // the revision stays merged, so the item must be reported "published"
    // (not "rolled-back") with no contradictory publishFailed event.
    mockFailFeatureApply = true;
    mockFailConstantReleaseClaim = true;
    const res = await request(app)
      .post("/api/v1/releases/publish-revisions")
      .send({
        revisions: [
          { entityType: "constant", key: "reopen-fail", version: constVersion },
          { entityType: "feature", id: "reopen-feat", version: 2 },
        ],
      })
      .set("Authorization", "Bearer foo");
    expect(res.status).toBe(500);

    const byId = Object.fromEntries(
      (res.body.items as { id: string; status: string }[]).map((item) => [
        item.id,
        item.status,
      ]),
    );
    // Entity restored (rolled back) but revision reopen failed → published.
    expect(byId["reopen-fail"]).toBe("published");
    expect(byId["reopen-feat"]).toBe("rolled-back");

    // The constant's entity IS back at its pre-image despite the stuck claim.
    const constant = await mongoose.connection
      .collection("constants")
      .findOne({ organization: ORG_ID, key: "reopen-fail" });
    expect(constant?.value).toBe("before");

    // The still-merged constant's notice says it was not rolled back.
    const failed = await mongoose.connection
      .collection("events")
      .find({ organizationId: ORG_ID, event: /revision\.publishFailed/ })
      .toArray();
    const constantNotice = failed.find(
      (e) => e.data?.data?.object?.constant?.key === "reopen-fail",
    );
    expect(constantNotice?.data?.data?.object?.failureReason).toContain(
      "could NOT be rolled back",
    );
  });

  it("surfaces a stuck claim when a pre-apply abort fails to reopen it", async () => {
    setReqContext(makeContext());
    const now = new Date();

    // Constant claims cleanly; the feature's claim loses its CAS (concurrent
    // edit), triggering a pre-apply abort. Reopening the constant then fails,
    // so its revision is stuck merged with no entity write — this must surface
    // as a 500 with items, not a clean retryable 409.
    await mongoose.connection.collection("constants").insertOne({
      id: "const_abort-stuck",
      organization: ORG_ID,
      key: "abort-stuck",
      name: "abort-stuck",
      owner: "",
      type: "string",
      value: "before",
      dateCreated: now,
      dateUpdated: now,
    });
    const stageRes = await request(app)
      .put(`/api/v1/constants-revisions/abort-stuck/new/value`)
      .send({ value: "after" })
      .set("Authorization", "Bearer foo");
    expect(stageRes.status).toBe(200);
    const constVersion = stageRes.body.revision.version;

    await mongoose.connection.collection("features").insertOne({
      id: "abort-feat",
      organization: ORG_ID,
      owner: "",
      valueType: "string",
      defaultValue: "live",
      version: 1,
      environmentSettings: {},
      dateCreated: now,
      dateUpdated: now,
    });
    await mongoose.connection.collection("featurerevisions").insertMany([
      {
        organization: ORG_ID,
        featureId: "abort-feat",
        version: 1,
        baseVersion: 0,
        status: "published",
        defaultValue: "live",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
        datePublished: now,
      },
      {
        organization: ORG_ID,
        featureId: "abort-feat",
        version: 2,
        baseVersion: 1,
        status: "draft",
        defaultValue: "new-value",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
      },
    ]);

    mockFeatureClaimConflict = true;
    mockFailConstantReleaseClaim = true;
    const res = await request(app)
      .post("/api/v1/releases/publish-revisions")
      .send({
        revisions: [
          { entityType: "constant", key: "abort-stuck", version: constVersion },
          { entityType: "feature", id: "abort-feat", version: 2 },
        ],
      })
      .set("Authorization", "Bearer foo");
    // Not a clean 409 — the failed reopen escalates to a 500 with items.
    expect(res.status).toBe(500);

    const byId = Object.fromEntries(
      (res.body.items as { id: string; status: string }[]).map((item) => [
        item.id,
        item.status,
      ]),
    );
    expect(byId["abort-stuck"]).toBe("published");
    expect(byId["abort-feat"]).toBe("not-applied");

    // No entity was ever written — the constant is still at its pre-image.
    const constant = await mongoose.connection
      .collection("constants")
      .findOne({ organization: ORG_ID, key: "abort-stuck" });
    expect(constant?.value).toBe("before");

    // A pre-apply abort emits no publishFailed events (nothing was applied).
    const failed = await mongoose.connection
      .collection("events")
      .find({ organizationId: ORG_ID, event: /revision\.publishFailed/ })
      .toArray();
    const forThisRelease = failed.filter(
      (e) =>
        e.data?.data?.object?.feature?.id === "abort-feat" ||
        e.data?.data?.object?.constant?.key === "abort-stuck",
    );
    expect(forThisRelease.length).toBe(0);
  });

  it("reports a no-op feature reopen as published, not rolled-back", async () => {
    setReqContext(makeContext());
    const now = new Date();

    // Constant applies and rolls back cleanly; the feature applies, then its
    // apply throws, so compensation restores its pre-image and reopens its
    // revision — but the reopen is a NO-OP (concurrent publish re-stamped, so
    // the claimStamp filter matches nothing). The revision stays published, so
    // the item must be reported "published", not a clean rollback, with no
    // contradictory publishFailed event.
    await mongoose.connection.collection("constants").insertOne({
      id: "const_noop-reopen",
      organization: ORG_ID,
      key: "noop-reopen",
      name: "noop-reopen",
      owner: "",
      type: "string",
      value: "before",
      dateCreated: now,
      dateUpdated: now,
    });
    const stageRes = await request(app)
      .put(`/api/v1/constants-revisions/noop-reopen/new/value`)
      .send({ value: "after" })
      .set("Authorization", "Bearer foo");
    expect(stageRes.status).toBe(200);
    const constVersion = stageRes.body.revision.version;

    await mongoose.connection.collection("features").insertOne({
      id: "noop-feat",
      organization: ORG_ID,
      owner: "",
      valueType: "string",
      defaultValue: "live",
      version: 1,
      environmentSettings: {},
      dateCreated: now,
      dateUpdated: now,
    });
    await mongoose.connection.collection("featurerevisions").insertMany([
      {
        organization: ORG_ID,
        featureId: "noop-feat",
        version: 1,
        baseVersion: 0,
        status: "published",
        defaultValue: "live",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
        datePublished: now,
      },
      {
        organization: ORG_ID,
        featureId: "noop-feat",
        version: 2,
        baseVersion: 1,
        status: "draft",
        defaultValue: "new-value",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
      },
    ]);

    mockFailFeatureApply = true;
    mockFeatureReleaseNoop = true;
    const res = await request(app)
      .post("/api/v1/releases/publish-revisions")
      .send({
        revisions: [
          { entityType: "constant", key: "noop-reopen", version: constVersion },
          { entityType: "feature", id: "noop-feat", version: 2 },
        ],
      })
      .set("Authorization", "Bearer foo");
    expect(res.status).toBe(500);

    const byId = Object.fromEntries(
      (res.body.items as { id: string; status: string }[]).map((item) => [
        item.id,
        item.status,
      ]),
    );
    // Feature revision stayed merged (no-op reopen) → published, not rolled-back.
    expect(byId["noop-feat"]).toBe("published");
    expect(byId["noop-reopen"]).toBe("rolled-back");

    // BOTH items notify, and the stuck one says so. It used to emit nothing at
    // all, which made the single incident-worthy outcome the only silent one while
    // its cleanly-reverted neighbour notified. The reason distinguishes them, so no
    // new event type is needed — and the single-entity path already re-emits for
    // this situation, so the two publish surfaces now agree.
    const failed = await mongoose.connection
      .collection("events")
      .find({ organizationId: ORG_ID, event: /revision\.publishFailed/ })
      .toArray();
    expect(failed.length).toBe(2);
    const stuck = failed.find(
      (e) => e.data?.data?.object?.feature?.id === "noop-feat",
    );
    expect(stuck).toBeDefined();
    // Not the plain "rolled back" reason — its state is the opposite.
    expect(JSON.stringify(stuck)).toContain("could NOT be rolled back");
  });

  it("does not clobber a generic revision re-published concurrently during compensation", async () => {
    // The GENERIC fingerprint end-to-end, through the real releaseClaim +
    // reopenAfterFailedApply (releaseClaim is NOT mocked here): the constant
    // claims and applies, then during the feature apply a concurrent actor
    // reopens and re-publishes the constant's revision (a fresh merge → new
    // merge date, status still "merged"). When the feature apply throws,
    // compensation's fingerprinted reopen must MISS — leaving the concurrent
    // publish intact and reporting the item still-published, rather than
    // clobbering it back open.
    setReqContext(makeContext());
    const now = new Date();

    await mongoose.connection.collection("constants").insertOne({
      id: "const_restamp",
      organization: ORG_ID,
      key: "restamp",
      name: "restamp",
      owner: "",
      type: "string",
      value: "before",
      dateCreated: now,
      dateUpdated: now,
    });
    const stageRes = await request(app)
      .put(`/api/v1/constants-revisions/restamp/new/value`)
      .send({ value: "after" })
      .set("Authorization", "Bearer foo");
    expect(stageRes.status).toBe(200);
    const constVersion = stageRes.body.revision.version;

    await mongoose.connection.collection("features").insertOne({
      id: "restamp-feat",
      organization: ORG_ID,
      owner: "",
      valueType: "string",
      defaultValue: "live",
      version: 1,
      environmentSettings: {},
      dateCreated: now,
      dateUpdated: now,
    });
    await mongoose.connection.collection("featurerevisions").insertMany([
      {
        organization: ORG_ID,
        featureId: "restamp-feat",
        version: 1,
        baseVersion: 0,
        status: "published",
        defaultValue: "live",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
        datePublished: now,
      },
      {
        organization: ORG_ID,
        featureId: "restamp-feat",
        version: 2,
        baseVersion: 1,
        status: "draft",
        defaultValue: "new-value",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
      },
    ]);

    // The concurrent re-publish: a fresh merge of our published constant
    // revision (scoped to its version — a constant has other, base revisions)
    // writes a new merge date while it stays "merged", so our claim no longer
    // matches.
    const restampedAt = new Date(now.getTime() + 999999);
    mockFailFeatureApply = true;
    mockBeforeFeatureApply = async () => {
      await mongoose.connection.collection("revisions").updateOne(
        {
          organization: ORG_ID,
          "target.type": "constant",
          version: constVersion,
        },
        {
          $set: {
            dateUpdated: restampedAt,
            "resolution.dateCreated": restampedAt,
          },
        },
      );
    };

    const res = await request(app)
      .post("/api/v1/releases/publish-revisions")
      .send({
        revisions: [
          { entityType: "constant", key: "restamp", version: constVersion },
          { entityType: "feature", id: "restamp-feat", version: 2 },
        ],
      })
      .set("Authorization", "Bearer foo");
    expect(res.status).toBe(500);

    const byId = Object.fromEntries(
      (res.body.items as { id: string; status: string }[]).map((item) => [
        item.id,
        item.status,
      ]),
    );
    // Fingerprint miss → the real releaseClaim returns false → still published.
    expect(byId["restamp"]).toBe("published");
    expect(byId["restamp-feat"]).toBe("rolled-back");

    // The concurrent publisher's revision is untouched: still merged, still
    // carrying the re-stamped merge date (compensation did NOT reopen it).
    const constRevision = await mongoose.connection
      .collection("revisions")
      .findOne({
        organization: ORG_ID,
        "target.type": "constant",
        version: constVersion,
      });
    expect(constRevision?.status).toBe("merged");
    expect(constRevision?.resolution?.dateCreated?.getTime()).toBe(
      restampedAt.getTime(),
    );

    // The still-merged constant's notice says it was not rolled back.
    const failed = await mongoose.connection
      .collection("events")
      .find({ organizationId: ORG_ID, event: /revision\.publishFailed/ })
      .toArray();
    const constantNotice = failed.find(
      (e) => e.data?.data?.object?.constant?.key === "restamp",
    );
    expect(constantNotice?.data?.data?.object?.failureReason).toContain(
      "could NOT be rolled back",
    );
  });

  describe("a write to the claimed generic revision during compensation", () => {
    // A constant and a feature released together; the feature apply throws
    // after `during` has written to the constant's claimed revision.
    async function releaseWithFailingFeature(
      key: string,
      during: (revisionFilter: Record<string, unknown>) => Promise<void>,
      // Runs on the staged draft, before the release.
      before?: (revisionFilter: Record<string, unknown>) => Promise<void>,
    ) {
      setReqContext(makeContext());
      const now = new Date();
      await mongoose.connection.collection("constants").insertOne({
        id: `const_${key}`,
        organization: ORG_ID,
        key,
        name: key,
        owner: "",
        type: "string",
        value: "before",
        dateCreated: now,
        dateUpdated: now,
      });
      const stageRes = await request(app)
        .put(`/api/v1/constants-revisions/${key}/new/value`)
        .send({ value: "after" })
        .set("Authorization", "Bearer foo");
      expect(stageRes.status).toBe(200);
      const revisionFilter = {
        organization: ORG_ID,
        "target.type": "constant",
        "target.id": `const_${key}`,
        version: stageRes.body.revision.version,
      };

      await mongoose.connection.collection("features").insertOne({
        id: `${key}-feat`,
        organization: ORG_ID,
        owner: "",
        valueType: "string",
        defaultValue: "live",
        version: 1,
        environmentSettings: {},
        dateCreated: now,
        dateUpdated: now,
      });
      await mongoose.connection.collection("featurerevisions").insertMany([
        {
          organization: ORG_ID,
          featureId: `${key}-feat`,
          version: 1,
          baseVersion: 0,
          status: "published",
          defaultValue: "live",
          rules: [],
          dateCreated: now,
          dateUpdated: now,
          datePublished: now,
        },
        {
          organization: ORG_ID,
          featureId: `${key}-feat`,
          version: 2,
          baseVersion: 1,
          status: "draft",
          defaultValue: "new-value",
          rules: [],
          dateCreated: now,
          dateUpdated: now,
        },
      ]);

      await before?.(revisionFilter);
      mockFailFeatureApply = true;
      mockBeforeFeatureApply = () => during(revisionFilter);
      const res = await request(app)
        .post("/api/v1/releases/publish-revisions")
        .send({
          revisions: [
            { entityType: "constant", key, version: revisionFilter.version },
            { entityType: "feature", id: `${key}-feat`, version: 2 },
          ],
        })
        .set("Authorization", "Bearer foo");
      expect(res.status).toBe(500);
      const items = Object.fromEntries(
        (res.body.items as { id: string; status: string }[]).map((item) => [
          item.id,
          item.status,
        ]),
      );
      const revision = await mongoose.connection
        .collection("revisions")
        .findOne(revisionFilter);
      const constant = await mongoose.connection
        .collection("constants")
        .findOne({ organization: ORG_ID, key });
      return { status: items[key], revision, constant };
    }

    it("still rolls back after a comment, which moves only dateUpdated", async () => {
      const { status, revision, constant } = await releaseWithFailingFeature(
        "commented",
        async (revisionFilter) => {
          const at = new Date(Date.now() + 1000);
          await mongoose.connection
            .collection("revisions")
            .updateOne(revisionFilter, {
              $set: { dateUpdated: at },
              $push: {
                reviews: {
                  id: "rev_comment",
                  userId: "u_reviewer",
                  decision: "comment",
                  comment: "Looks fine",
                  dateCreated: at,
                },
                activityLog: {
                  id: "act_comment",
                  userId: "u_reviewer",
                  action: "commented",
                  description: "Looks fine",
                  dateCreated: at,
                },
              },
            } as Record<string, unknown>);
        },
      );
      expect(status).toBe("rolled-back");
      expect(constant?.value).toBe("before");
      expect(revision?.status).not.toBe("merged");
      expect(revision?.resolution).toBeUndefined();
      expect(
        (revision?.reviews as { id: string }[]).map((r) => r.id),
      ).toContain("rev_comment");
    });

    it("stays merged when a recovery claimed the merge", async () => {
      const { status, revision } = await releaseWithFailingFeature(
        "recovered",
        async (revisionFilter) => {
          const at = new Date(Date.now() + 1000);
          await mongoose.connection
            .collection("revisions")
            .updateOne(revisionFilter, {
              $set: { dateUpdated: at },
              $push: {
                activityLog: {
                  id: "rvl_recovery",
                  userId: "u_operator",
                  action: "merge-recovered",
                  description: "Re-published a merge that never landed",
                  dateCreated: at,
                },
              },
            } as Record<string, unknown>);
        },
      );
      expect(status).toBe("published");
      expect(revision?.status).toBe("merged");
    });

    it("still rolls back when the draft kept a lease from an earlier merge", async () => {
      const { status, revision } = await releaseWithFailingFeature(
        "old-lease",
        async () => undefined,
        // A recovery read an earlier merge, which then rolled back, and its
        // claim landed on the draft.
        async (revisionFilter) => {
          await mongoose.connection
            .collection("revisions")
            .updateOne(revisionFilter, {
              $push: {
                activityLog: {
                  id: "rvl_earlier",
                  userId: "u_operator",
                  action: "merge-recovered",
                  description: "Re-published a merge that never landed",
                  dateCreated: new Date(),
                },
              },
            } as Record<string, unknown>);
        },
      );
      expect(status).toBe("rolled-back");
      expect(revision?.status).not.toBe("merged");
    });
  });

  it("reports a generic item not-applied when its apply wrote nothing", async () => {
    // The apply fails before its entity write, so it reports no persisted doc.
    // That is now unambiguous — the adapter reports AT the write — so there is
    // nothing of ours live to restore and the item rolls back cleanly. (The old
    // "unavailable baseline" state came from re-reading after the failure, which
    // could observe a concurrent writer; the report replaced it.)
    setReqContext(makeContext());
    const now = new Date();

    await mongoose.connection.collection("constants").insertOne({
      id: "const_nobaseline",
      organization: ORG_ID,
      key: "nobaseline",
      name: "nobaseline",
      owner: "",
      type: "string",
      value: "before",
      dateCreated: now,
      dateUpdated: now,
    });
    const stageRes = await request(app)
      .put(`/api/v1/constants-revisions/nobaseline/new/value`)
      .send({ value: "after" })
      .set("Authorization", "Bearer foo");
    expect(stageRes.status).toBe(200);
    const constVersion = stageRes.body.revision.version;

    await mongoose.connection.collection("features").insertOne({
      id: "nobaseline-feat",
      organization: ORG_ID,
      owner: "",
      valueType: "string",
      defaultValue: "live",
      version: 1,
      environmentSettings: {},
      dateCreated: now,
      dateUpdated: now,
    });
    await mongoose.connection.collection("featurerevisions").insertMany([
      {
        organization: ORG_ID,
        featureId: "nobaseline-feat",
        version: 1,
        baseVersion: 0,
        status: "published",
        defaultValue: "live",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
        datePublished: now,
      },
      {
        organization: ORG_ID,
        featureId: "nobaseline-feat",
        version: 2,
        baseVersion: 1,
        status: "draft",
        defaultValue: "new-value",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
      },
    ]);

    mockConstantAppliedNothing = true;
    mockFailFeatureApply = true;
    const res = await request(app)
      .post("/api/v1/releases/publish-revisions")
      .send({
        revisions: [
          { entityType: "constant", key: "nobaseline", version: constVersion },
          { entityType: "feature", id: "nobaseline-feat", version: 2 },
        ],
      })
      .set("Authorization", "Bearer foo");
    expect(res.status).toBe(500);

    const byId = Object.fromEntries(
      (res.body.items as { id: string; status: string }[]).map((item) => [
        item.id,
        item.status,
      ]),
    );
    // Neither item is left "published", which is the property that matters: the
    // constant's apply threw before writing, so its compensation had nothing to
    // undo and completes cleanly, and the feature behind it never applied at all.
    expect(byId["nobaseline"]).toBe("rolled-back");
    expect(byId["nobaseline-feat"]).toBe("not-applied");

    // Live state never moved off the pre-image.
    const constant = await mongoose.connection
      .collection("constants")
      .findOne({ organization: ORG_ID, key: "nobaseline" });
    expect(constant?.value).toBe("before");
  });

  it("leaves a feature whole at published when a satellite reversal fails", async () => {
    // The feature applies to v2 and starts a safe rollout; a second item then
    // fails → compensation. The rollout's reversal can't complete (missing
    // post-apply baseline), so the feature doc must be left WHOLE at the
    // published state (version 2, not reverted to 1) — reverting the rules
    // beside a still-running rollout would be an inconsistent state falsely
    // reported rolled-back.
    setReqContext(makeContext());
    const now = new Date();

    await mongoose.connection.collection("features").insertOne({
      id: "sat-feat",
      organization: ORG_ID,
      owner: "",
      valueType: "string",
      defaultValue: "live",
      version: 1,
      environmentSettings: {},
      dateCreated: now,
      dateUpdated: now,
    });
    await mongoose.connection.collection("featurerevisions").insertMany([
      {
        organization: ORG_ID,
        featureId: "sat-feat",
        version: 1,
        baseVersion: 0,
        status: "published",
        defaultValue: "live",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
        datePublished: now,
      },
      {
        organization: ORG_ID,
        featureId: "sat-feat",
        version: 2,
        baseVersion: 1,
        status: "draft",
        defaultValue: "new-value",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
      },
    ]);
    // A real running safe rollout so its reversal reaches the missing-baseline
    // throw (status matches the "written" status; startedAt is set).
    await mongoose.connection.collection("saferollout").insertOne({
      id: "sr_sat",
      organization: ORG_ID,
      featureId: "sat-feat",
      datasourceId: "ds",
      exposureQueryId: "eq",
      guardrailMetricIds: ["m1"],
      maxDuration: { amount: 1, unit: "weeks" },
      autoRollback: false,
      autoSnapshots: true,
      status: "running",
      startedAt: now,
      rampUpSchedule: {
        enabled: false,
        step: 0,
        steps: [],
        rampUpCompleted: false,
      },
      dateCreated: now,
      dateUpdated: now,
    });

    await mongoose.connection.collection("constants").insertOne({
      id: "const_sat",
      organization: ORG_ID,
      key: "sat-const",
      name: "sat-const",
      owner: "",
      type: "string",
      value: "before",
      dateCreated: now,
      dateUpdated: now,
    });
    const stageRes = await request(app)
      .put(`/api/v1/constants-revisions/sat-const/new/value`)
      .send({ value: "after" })
      .set("Authorization", "Bearer foo");
    expect(stageRes.status).toBe(200);
    const constVersion = stageRes.body.revision.version;

    // A ramp schedule this apply "created" — it must SURVIVE the leave-whole
    // path (the published feature keeps it so the poller can activate it).
    await mongoose.connection.collection("rampschedules").insertOne({
      id: "rs_sat",
      organization: ORG_ID,
      featureId: "sat-feat",
      dateCreated: now,
      dateUpdated: now,
    });

    // The rollout was started by the apply (pre.startedAt null, writtenStatus
    // running) and its post-apply snapshot is missing (post undefined) → its
    // reversal throws.
    mockFeatureSafeRolloutPoison = {
      pre: { id: "sr_sat", status: "rolled-back", startedAt: null },
      writtenStatus: "running",
      post: undefined,
    };
    mockFeatureCreatedRampScheduleIds = ["rs_sat"];
    mockFailConstantApply = true;

    const res = await request(app)
      .post("/api/v1/releases/publish-revisions")
      .send({
        revisions: [
          { entityType: "feature", id: "sat-feat", version: 2 },
          { entityType: "constant", key: "sat-const", version: constVersion },
        ],
      })
      .set("Authorization", "Bearer foo");
    expect(res.status).toBe(500);

    const byId = Object.fromEntries(
      (res.body.items as { id: string; status: string }[]).map((item) => [
        item.id,
        item.status,
      ]),
    );
    // Satellite reversal failed → feature left whole, reported published.
    expect(byId["sat-feat"]).toBe("published");

    // The feature doc was NOT reverted — still at the published version 2.
    const feature = await mongoose.connection
      .collection("features")
      .findOne({ organization: ORG_ID, id: "sat-feat" });
    expect(feature?.version).toBe(2);

    // The rollout was left untouched (reversal refused, not half-applied).
    const rollout = await mongoose.connection
      .collection("saferollout")
      .findOne({ organization: ORG_ID, id: "sr_sat" });
    expect(rollout?.status).toBe("running");

    // The created ramp schedule was NOT deleted — the published feature keeps
    // it (the cleanup runs only on a real revert, not leave-whole).
    const rampSchedule = await mongoose.connection
      .collection("rampschedules")
      .findOne({ organization: ORG_ID, id: "rs_sat" });
    expect(rampSchedule).not.toBeNull();

    // The POSITIVE direction of event ownership, which nothing else pins: this
    // feature is durably published, so its `feature.updated` has to survive
    // compensation. Dropping every deferred event — the behaviour before ownership
    // was tracked — leaves consumers permanently behind live state, and passed the
    // whole suite. The constant rolled back, so its event must NOT appear.
    await waitForEvent({ event: "feature.updated", objectId: "sat-feat" });
    await settleRefreshes();
    const events = await mongoose.connection
      .collection("events")
      .find({ organizationId: ORG_ID })
      .toArray();
    const updated = events.filter((e) => /\.updated$/.test(e.event));
    expect(updated.map((e) => e.event)).toEqual(["feature.updated"]);
  });

  // A cleanly rolled-back FEATURE must not announce the value it just took back.
  //
  // The feature adapter restores through its own path rather than the generic funnel,
  // so it has to record the restore itself; without that every feature looked durable
  // and its apply-phase event was emitted over a document holding its pre-image — with
  // no corrective event ever following, because restore-phase events are dropped.
  it("emits nothing for a feature that rolled back cleanly", async () => {
    setReqContext(makeContext());
    const now = new Date();

    await mongoose.connection.collection("constants").insertOne({
      id: "const_clean-const",
      organization: ORG_ID,
      key: "clean-const",
      name: "clean-const",
      owner: "",
      type: "string",
      value: "before",
      dateCreated: now,
      dateUpdated: now,
    });
    const staged = await request(app)
      .put(`/api/v1/constants-revisions/clean-const/new/value`)
      .send({ value: "after" })
      .set("Authorization", "Bearer foo");
    expect(staged.status).toBe(200);
    const constVersion = staged.body.revision.version;

    await mongoose.connection.collection("features").insertOne({
      id: "clean-feat",
      organization: ORG_ID,
      owner: "",
      valueType: "string",
      defaultValue: "live",
      version: 1,
      environmentSettings: {},
      dateCreated: now,
      dateUpdated: now,
    });
    await mongoose.connection.collection("featurerevisions").insertMany([
      {
        organization: ORG_ID,
        featureId: "clean-feat",
        version: 1,
        baseVersion: 0,
        status: "published",
        defaultValue: "live",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
        datePublished: now,
      },
      {
        organization: ORG_ID,
        featureId: "clean-feat",
        version: 2,
        baseVersion: 1,
        status: "draft",
        defaultValue: "new-value",
        rules: [],
        dateCreated: now,
        dateUpdated: now,
      },
    ]);

    // FEATURE FIRST so its apply really lands and defers an event; the constant then
    // fails, and compensation restores the feature in full.
    mockFailConstantApply = true;
    const res = await request(app)
      .post("/api/v1/releases/publish-revisions")
      .send({
        revisions: [
          { entityType: "feature", id: "clean-feat", version: 2 },
          { entityType: "constant", key: "clean-const", version: constVersion },
        ],
      })
      .set("Authorization", "Bearer foo");
    expect(res.status).toBe(500);

    // The feature really did go back.
    const feature = await mongoose.connection
      .collection("features")
      .findOne({ organization: ORG_ID, id: "clean-feat" });
    expect(feature?.defaultValue).toBe("live");
    expect(feature?.version).toBe(1);
    const byId = Object.fromEntries(
      (res.body.items as { id: string; status: string }[]).map((item) => [
        item.id,
        item.status,
      ]),
    );
    expect(byId["clean-feat"]).toBe("rolled-back");

    // So nothing may have been announced about it.
    const events = await mongoose.connection
      .collection("events")
      .find({ organizationId: ORG_ID })
      .toArray();
    expect(events.filter((e) => /\.updated$/.test(e.event))).toEqual([]);
  });

  // The context must not carry a release's buffers past the request, whichever way the
  // release ended. An OPEN buffer surviving is the worst case: capture hands it out,
  // every later event is pushed somewhere nobody will flush, and the leaked refresh
  // buffer stops the next landing installing its own to recover.
  //
  // This pins the END STATE, which is what consumers of the context depend on. It does
  // not distinguish the two mechanisms that produce it: removing the `finally`
  // backstop alone leaves this green, because the terminals are exhaustive on every
  // reachable path today — that is exactly what makes it a backstop. Removing a
  // terminal clear turns it red, which is the regression it is here to catch.
  it.each([
    ["a rolled-back release", true],
    ["a release that stood", false],
  ])(
    "leaves no buffers on the context after %s",
    async (_label, shouldFail) => {
      // Held by reference: the harness mutates the context in place, so assertions after
      // the request see what the release left behind.
      const context = makeContext();
      setReqContext(context);
      const now = new Date();

      await mongoose.connection.collection("constants").insertOne({
        id: "const_leak",
        organization: ORG_ID,
        key: "leak-const",
        name: "leak-const",
        owner: "",
        type: "string",
        value: "before",
        dateCreated: now,
        dateUpdated: now,
      });
      const staged = await request(app)
        .put(`/api/v1/constants-revisions/leak-const/new/value`)
        .send({ value: "after" })
        .set("Authorization", "Bearer foo");
      expect(staged.status).toBe(200);

      mockFailConstantRestore = shouldFail;
      mockFailConstantApply = shouldFail;
      await request(app)
        .post("/api/v1/releases/publish-revisions")
        .send({
          revisions: [
            {
              entityType: "constant",
              key: "leak-const",
              version: staged.body.revision.version,
            },
          ],
        })
        .set("Authorization", "Bearer foo");

      expect(context.bulkPublishDeferredEvents ?? null).toBeNull();
      expect(context.bulkPublishRestoredEntities ?? null).toBeNull();
      expect(context.sdkPayloadRefreshBuffer ?? null).toBeNull();
    },
  );

  // The ABORT path's durable emission, which had no coverage: a no-op item's self-heal
  // replay is a real live write that nothing later restores, so its event must survive
  // an abort that happens after it. Dropping the whole buffer there was silent.
  it("emits a self-heal replay's event when a later item aborts the release", async () => {
    setReqContext(makeContext());
    const now = new Date();

    // Two no-op revisions: staging the value the constant already has means the
    // release reaches the no-op branch, which is where the replay runs.
    const keys = ["noop-a", "noop-b"];
    const versions: number[] = [];
    for (const key of keys) {
      await mongoose.connection.collection("constants").insertOne({
        id: `const_${key}`,
        organization: ORG_ID,
        key,
        name: key,
        owner: "",
        type: "string",
        value: "same",
        dateCreated: now,
        dateUpdated: now,
      });
      const staged = await request(app)
        .put(`/api/v1/constants-revisions/${key}/new/value`)
        .send({ value: "same" })
        .set("Authorization", "Bearer foo");
      expect(staged.status).toBe(200);
      versions.push(staged.body.revision.version);
    }

    // The document the replay heals — a stand-in for the descendant a Config cascade
    // reconciles. It is never entered into `applied`, so nothing restores it.
    await mongoose.connection.collection("constants").insertOne({
      id: "const_healed",
      organization: ORG_ID,
      key: "healed",
      name: "healed",
      owner: "",
      type: "string",
      value: "stale",
      dateCreated: now,
      dateUpdated: now,
    });

    let replayCalls = 0;
    mockConstantNoOpReplay = async (context) => {
      replayCalls++;
      if (replayCalls > 1) {
        // The second item aborts the release, after the first one's write landed.
        throw new Error("simulated no-op self-heal failure");
      }
      const ctx = context as ReqContextClass;
      const healed = await ctx.models.constants.getByKey("healed");
      if (!healed) throw new Error("fixture: healed constant missing");
      await ctx.models.constants.update(healed, { value: "healed" });
    };

    const res = await request(app)
      .post("/api/v1/releases/publish-revisions")
      .send({
        revisions: keys.map((key, i) => ({
          entityType: "constant",
          key,
          version: versions[i],
        })),
      })
      .set("Authorization", "Bearer foo");
    expect(res.status).not.toBe(200);
    expect(replayCalls).toBe(2);

    // The heal is live and nothing rolled it back.
    const healed = await mongoose.connection
      .collection("constants")
      .findOne({ organization: ORG_ID, key: "healed" });
    expect(healed?.value).toBe("healed");

    // So its event has to reach consumers. Dropping the buffer wholesale on abort —
    // the behaviour before this — left a durable change permanently unannounced.
    await settleRefreshes();
    const events = await mongoose.connection
      .collection("events")
      .find({ organizationId: ORG_ID })
      .toArray();
    expect(events.filter((e) => /\.updated$/.test(e.event)).length).toBe(1);
  });
});

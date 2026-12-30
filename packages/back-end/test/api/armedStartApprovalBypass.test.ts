import request from "supertest";
import mongoose from "mongoose";
import type { NextFunction, Request, Response } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import type { ApiKeyInterface } from "shared/types/apikey";
import {
  autoMerge,
  fillRevisionFromFeature,
  liveRevisionFromFeature,
} from "shared/util";
import { ReqContextClass } from "back-end/src/services/context";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { maybePublishScheduledRevision } from "back-end/src/api/features/autoPublishOnApproval";
import { getFeature } from "back-end/src/models/FeatureModel";
import { getRevision } from "back-end/src/models/FeatureRevisionModel";
import { logger } from "back-end/src/util/logger";
import {
  applyExperimentStarts,
  planExperimentStarts,
} from "back-end/src/services/experimentStartsOnPublish";
import { postApproveScheduledExperimentStart } from "back-end/src/controllers/experiments";
import { getLiveAndBaseRevisionsForFeature } from "back-end/src/services/features";
import {
  postFeaturePublish,
  postFeatureScheduledPublish,
  postFeatureToggleAutoPublish,
} from "back-end/src/controllers/features";
import {
  asKey,
  asUser,
  auditContext,
  checklistRefusal,
  dashboardReq,
  EXP_ID,
  experiments,
  fire,
  HOUR,
  insertExperiment,
  insertFlag,
  keyDoc,
  org,
  ORG_ID,
  organizations,
  resSpy,
  revisions,
  seedOrg,
  staged,
  status,
} from "./scheduledStart.fixture";
import { setupApp } from "./api.setup";

const FLAG = "flag_bypass";

const reviewOrg = {
  ...org,
  settings: {
    ...org.settings,
    requireReviews: [
      {
        requireReviewOn: true,
        resetReviewOnChange: true,
        autopublishOnApproval: true,
        environments: [],
        projects: [],
      },
    ],
  },
} as unknown as OrganizationInterface;

const adminKey = keyDoc("key_admin", "admin");
const experimenterKey = keyDoc("key_exp", "experimenter");
const heldKey = keyDoc("key_held", "admin", {
  confirmRules: [{ actions: ["override.bypassApproval"] }],
} as Partial<ApiKeyInterface>);

const arms = [
  { variationId: "0", value: "false" },
  { variationId: "1", value: "true" },
];
const expRule = {
  type: "experiment-ref",
  id: "fr_exp",
  description: "",
  experimentId: EXP_ID,
  enabled: true,
  allEnvironments: true,
  variations: arms,
};
const forceRule = {
  type: "force",
  description: "",
  value: "true",
  enabled: true,
  allEnvironments: true,
};

// The flag's draft (version 2) and a draft experiment it's queued on.
async function seed({
  draftStatus = "pending-review",
  draftRules = [expRule] as object[],
  schedule = true,
  orgDoc = reviewOrg,
  flagProject = "",
}: {
  draftStatus?: string;
  draftRules?: object[];
  schedule?: boolean;
  orgDoc?: OrganizationInterface;
  flagProject?: string;
} = {}) {
  await seedOrg(orgDoc);
  await mongoose.connection
    .collection("apikeys")
    .insertMany([adminKey, experimenterKey, heldKey].map((k) => ({ ...k })));
  await insertFlag(FLAG, draftStatus, draftRules, flagProject);
  await insertExperiment({
    linkedFeatures: [FLAG],
    pendingFeatureDrafts: draftRules.includes(expRule)
      ? [{ featureId: FLAG, revisionVersion: 2 }]
      : [],
    ...(schedule
      ? { statusUpdateSchedule: { startAt: new Date(Date.now() + HOUR) } }
      : {}),
  });
}

const draftQuery = { organization: ORG_ID, featureId: FLAG, version: 2 };
const draft = async () => revisions().findOne(draftQuery);
const updateDraft = (fields: Record<string, unknown>) =>
  revisions().updateOne(draftQuery, { $set: fields });
// Arms the draft to publish at `at`, as its owner did.
const armDraft = (at: Date, fields: Record<string, unknown> = {}) =>
  updateDraft({
    autoPublishOnApproval: true,
    autoPublishEnabledBy: "u_owner",
    scheduledPublishAt: at,
    ...fields,
  });

type ApproveReq = Parameters<typeof postApproveScheduledExperimentStart>[0];
const approve = async (userId: string, body: Record<string, unknown>) => {
  const { res, captured } = resSpy();
  const req = dashboardReq<ApproveReq>(body, { userId, orgDoc: reviewOrg });
  await postApproveScheduledExperimentStart(req, res);
  return { captured, req };
};
const refusedOnApproval = (featureId: string) =>
  checklistRefusal(`pendingApproval:${featureId}`);
// Fires the armed start and expects it held back for a retry on featureId's approval.
async function fireRefusedOnApproval(featureId: string) {
  const errors = jest.spyOn(logger, "error").mockImplementation();

  await fire();

  expect(await status()).toBe("draft");
  expect((await draft())?.status).toBe("pending-review");
  expect(await staged()).toMatchObject({ type: "start", failedAttempts: 1 });
  expect(errors).toHaveBeenCalledWith(
    expect.objectContaining(refusedOnApproval(featureId)),
    expect.stringContaining("Failed to update experiment status"),
  );
}

const { app, isReady, setReqContext } = setupApp();
const auth = (req: request.Test) => req.set("Authorization", "Bearer foo");

// Production builds the context from the real request, which a confirmation
// hold reads; give the harness's prebuilt context that request too.
beforeAll(async () => {
  await isReady;
  const mocked = jest.requireMock<{ default: jest.Mock }>(
    "back-end/src/middleware/authenticateApiRequestMiddleware",
  ).default;
  const inner = mocked.getMockImplementation();
  mocked.mockImplementation(
    (
      req: Request & { context: ReqContextClass },
      res: Response,
      next: NextFunction,
    ) =>
      inner?.(req, res, () => {
        req.context.req = req;
        next();
      }),
  );
});

// Approvals and schedules are paid features, including for the contexts the
// jobs build for themselves.
beforeEach(() => {
  jest
    .spyOn(ReqContextClass.prototype, "hasPremiumFeature")
    .mockReturnValue(true);
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe("a dashboard scheduled start armed past its flag draft's approval", () => {
  it("is refused without the bypass, and to an experimenter who asks for it", async () => {
    await seed();

    await expect(
      approve("u_owner", { skipChecklist: true }),
    ).rejects.toMatchObject(refusedOnApproval(FLAG));
    await expect(
      approve("u_exp", { skipChecklist: true, bypassApproval: true }),
    ).rejects.toMatchObject(refusedOnApproval(FLAG));
    expect(await staged()).toBeFalsy();
  });

  it("arms an admin's bypass with the draft pinned, and publishes the draft when it fires", async () => {
    await seed();
    const pinned = (await draft())?.dateUpdated;

    const { captured, req } = await approve("u_owner", {
      skipChecklist: true,
      bypassApproval: true,
    });
    expect(captured.status).toBe(200);
    expect(await staged()).toMatchObject({
      type: "start",
      scheduledBy: "u_owner",
      bypassApproval: true,
      pinnedDrafts: [
        { featureId: FLAG, revisionVersion: 2, dateUpdated: pinned },
      ],
    });
    expect(auditContext(req)).toMatchObject({ bypassLockdown: true });

    await fire();

    expect(await status()).toBe("running");
    expect((await draft())?.status).toBe("published");
  });

  it("needs the approval after all once the pinned draft changes", async () => {
    await seed();
    await approve("u_owner", { skipChecklist: true, bypassApproval: true });
    await updateDraft({ dateUpdated: new Date(Date.now() + 1000) });

    await fireRefusedOnApproval(FLAG);
  });

  it("needs the approval after all for a draft queued after it was armed", async () => {
    await seed();
    await approve("u_owner", { skipChecklist: true, bypassApproval: true });
    await insertFlag("flag_later", "pending-review", [expRule]);
    await experiments().updateOne({ id: EXP_ID }, {
      $push: {
        linkedFeatures: "flag_later",
        pendingFeatureDrafts: { featureId: "flag_later", revisionVersion: 2 },
      },
    } as object);

    await fireRefusedOnApproval("flag_later");
  });

  it("needs the approval after all once the armer can't bypass on the experiment", async () => {
    // Still an admin in the flag's project, so only the experiment's own
    // permission stands in the way.
    await seed({ flagProject: "proj_flag" });
    await approve("u_owner", { skipChecklist: true, bypassApproval: true });
    await organizations().updateOne(
      { id: ORG_ID, "members.id": "u_owner" },
      {
        $set: {
          "members.$.role": "experimenter",
          "members.$.projectRoles": [
            {
              project: "proj_flag",
              role: "admin",
              environments: [],
              limitAccessByEnvironment: false,
            },
          ],
        },
      },
    );

    await fireRefusedOnApproval(FLAG);
  });
});

describe("a REST scheduled start past a flag draft's approval", () => {
  const start = () =>
    auth(request(app).post(`/api/v1/experiments/${EXP_ID}/start`)).send({
      skipChecklist: true,
    });

  it("arms an admin key by its authority, and fires as the key", async () => {
    await seed();
    setReqContext(asKey(adminKey, reviewOrg));

    expect((await start()).status).toBe(200);
    expect(await staged()).toMatchObject({
      scheduledByApiKey: "key_admin",
      bypassApproval: true,
      pinnedDrafts: [expect.objectContaining({ featureId: FLAG })],
    });

    await fire();

    expect(await status()).toBe("running");
    expect((await draft())?.status).toBe("published");
  });

  it("reports what a start now bypassed and published", async () => {
    await seed({ schedule: false });
    setReqContext(asKey(adminKey, reviewOrg));

    const res = await start();

    expect(res.status).toBe(200);
    expect(res.body.bypassedGates).toContainEqual({
      key: `pendingApproval:${FLAG}`,
      type: "approval-required",
      outcome: "bypassed",
      via: "bypassApprovalPermission",
    });
    expect(res.body.publishedFeatureDrafts).toEqual([
      expect.objectContaining({ featureId: FLAG }),
    ]);
  });

  it("refuses a key without bypass authority", async () => {
    await seed();
    setReqContext(asKey(experimenterKey, reviewOrg));

    const refused = await start();
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "checklist_incomplete" });
    expect(await staged()).toBeNull();
  });

  it.each([
    { kind: "scheduled", schedule: true },
    { kind: "immediate", schedule: false },
  ])(
    "holds a $kind start that waives an approval as an approval bypass",
    async ({ schedule }) => {
      await seed({ schedule });
      setReqContext(asKey(heldKey, reviewOrg));

      const held = await start();

      expect(held.status).toBe(202);
      expect(
        held.body.confirmation.actions.map(
          ({ action }: { action: string }) => action,
        ),
      ).toContain("override.bypassApproval");
      expect(await status()).toBe("draft");
      expect(await staged()).toBeNull();
    },
  );

  it("doesn't hold as a bypass when no approval is waiting", async () => {
    await seed({ orgDoc: org });
    setReqContext(asKey(heldKey, org));

    expect((await start()).status).toBe(200);
    expect(await staged()).toMatchObject({ scheduledByApiKey: "key_held" });
  });
});

describe("a flag draft that would take a draft experiment live", () => {
  const later = () => new Date(Date.now() + HOUR).toISOString();
  const launchRefusal = /draft experiment "Checkout test"/;

  it("can't be armed to publish later from REST", async () => {
    await seed({ draftStatus: "draft" });
    setReqContext(asKey(adminKey, reviewOrg));

    const scheduled = await auth(
      request(app).post(
        `/api/v2/features/${FLAG}/revisions/2/schedule-publish`,
      ),
    ).send({ scheduledPublishAt: later(), bypassApproval: true });
    expect(scheduled.status).toBe(400);
    expect(scheduled.body.message).toMatch(launchRefusal);

    const reviewed = await auth(
      request(app).post(`/api/v2/features/${FLAG}/revisions/2/request-review`),
    ).send({ autoPublishOnApproval: true });
    expect(reviewed.status).toBe(400);
    expect(reviewed.body.message).toMatch(launchRefusal);

    expect(await draft()).toMatchObject({ status: "draft" });
    expect((await draft())?.autoPublishOnApproval).toBeFalsy();
  });

  it("can't be armed to publish later from the dashboard", async () => {
    await seed();
    const params = { id: FLAG, version: "2" };
    type ScheduleReq = Parameters<typeof postFeatureScheduledPublish>[0];
    type ToggleReq = Parameters<typeof postFeatureToggleAutoPublish>[0];

    await expect(
      postFeatureScheduledPublish(
        dashboardReq<ScheduleReq>(
          { scheduledPublishAt: later(), bypassApproval: true },
          { orgDoc: reviewOrg, params },
        ),
        resSpy().res,
      ),
    ).rejects.toThrow(launchRefusal);
    await expect(
      postFeatureToggleAutoPublish(
        dashboardReq<ToggleReq>(
          { enabled: true },
          { orgDoc: reviewOrg, params },
        ),
        resSpy().res,
      ),
    ).rejects.toThrow(launchRefusal);
    expect((await draft())?.autoPublishOnApproval).toBeFalsy();
  });

  it("disarms an armed draft when an edit adds the experiment's rule", async () => {
    await seed({ draftStatus: "draft", draftRules: [] });
    await armDraft(new Date(Date.now() + HOUR));
    setReqContext(asUser("u_owner", reviewOrg));

    const added = await auth(
      request(app).post(`/api/v2/features/${FLAG}/revisions/2/rules`),
    ).send({
      rule: {
        type: "experiment-ref",
        experimentId: EXP_ID,
        variations: arms,
        allEnvironments: true,
      },
    });

    expect(added.status).toBe(200);
    const after = await draft();
    expect(after?.autoPublishOnApproval).toBe(false);
    expect(after?.scheduledPublishAt).toBeUndefined();
  });

  it("fails an armed publish for good when it fires, even with the admin bypass", async () => {
    await seed({ draftStatus: "draft" });
    await armDraft(new Date(Date.now() - 1000), {
      scheduledPublishBypassApproval: true,
    });
    const context = await getContextForAgendaJobByOrgId(ORG_ID);
    const feature = await getFeature(context, FLAG);
    const revision = await getRevision({
      context,
      organization: ORG_ID,
      featureId: FLAG,
      feature: feature ?? undefined,
      version: 2,
    });

    await maybePublishScheduledRevision(context, feature!, revision!);

    const after = await draft();
    expect(after?.status).toBe("draft");
    expect(after?.scheduledPublishGaveUpAt).toBeInstanceOf(Date);
    expect(after?.scheduledPublishLastError).toMatch(launchRefusal);
    expect(await status()).toBe("draft");
  });
});

describe("a gated edit to a flag draft armed with the admin bypass", () => {
  it("drops the bypass and keeps the schedule", async () => {
    await seed({ draftStatus: "draft", draftRules: [] });
    const at = new Date(Date.now() + HOUR);
    await armDraft(at, { scheduledPublishBypassApproval: true });
    setReqContext(asUser("u_owner", reviewOrg));

    const added = await auth(
      request(app).post(`/api/v2/features/${FLAG}/revisions/2/rules`),
    ).send({ rule: forceRule });

    expect(added.status).toBe(200);
    const after = await draft();
    expect(after?.scheduledPublishBypassApproval).toBeUndefined();
    expect(after?.autoPublishOnApproval).toBe(true);
    expect(after?.scheduledPublishAt).toEqual(at);
  });
});

describe("a flag draft set to start its experiment when it publishes", () => {
  const engineerKey = keyDoc("key_eng", "engineer");
  const startPath = `/api/v2/features/${FLAG}/revisions/2/experiments/${EXP_ID}/start-on-publish`;
  const starts = [{ mode: "start", experimentId: EXP_ID }];
  const publish = () =>
    auth(
      request(app).post(`/api/v2/features/${FLAG}/revisions/2/publish`),
    ).send({});
  const warnings = () =>
    mongoose.connection
      .collection("events")
      .find({ event: "experiment.warning" })
      .toArray();
  // The seeded experiment has checklist items left.
  const seedStart = async ({
    skipChecklist = true,
    ...options
  }: Parameters<typeof seed>[0] & { skipChecklist?: boolean } = {}) => {
    await seed({ draftStatus: "approved", schedule: false, ...options });
    await updateDraft({
      experimentActions: starts.map((a) => ({ ...a, skipChecklist })),
    });
  };
  const load = async () => {
    const context = await getContextForAgendaJobByOrgId(ORG_ID);
    const feature = await getFeature(context, FLAG);
    const revision = await getRevision({
      context,
      organization: ORG_ID,
      featureId: FLAG,
      feature: feature ?? undefined,
      version: 2,
    });
    return { context, feature: feature!, revision: revision! };
  };
  const fireDraft = async () => {
    const { context, feature, revision } = await load();
    await maybePublishScheduledRevision(context, feature, revision);
  };

  it("can be set and unset after approval without resetting it", async () => {
    await seed({ draftStatus: "approved", schedule: false });
    setReqContext(asKey(adminKey, reviewOrg));

    const set = await auth(request(app).put(startPath)).send({});
    expect(set.status).toBe(200);
    expect(set.body.revision.experimentActions).toEqual(starts);
    expect(await draft()).toMatchObject({
      status: "approved",
      experimentActions: starts,
    });

    const skipping = await auth(request(app).put(startPath)).send({
      skipChecklist: true,
    });
    expect(skipping.body.revision.experimentActions).toEqual([
      { ...starts[0], skipChecklist: true },
    ]);

    const unset = await auth(request(app).delete(startPath)).send({});
    expect(unset.status).toBe(200);
    expect(await draft()).toMatchObject({
      status: "approved",
      experimentActions: [],
    });
  });

  it("leaves a reviewer who sets it free to approve", async () => {
    const [rule] = reviewOrg.settings?.requireReviews as object[];
    const orgDoc = {
      ...reviewOrg,
      settings: {
        ...reviewOrg.settings,
        requireReviews: [{ ...rule, blockSelfApproval: true }],
      },
    } as OrganizationInterface;
    await seed({ schedule: false, orgDoc });
    setReqContext(asUser("u_exp", orgDoc));
    expect((await auth(request(app).put(startPath)).send({})).status).toBe(200);

    const approval = await auth(
      request(app).post(`/api/v2/features/${FLAG}/revisions/2/submit-review`),
    ).send({ action: "approve" });

    expect(approval.body.message).toBeUndefined();
    expect(await draft()).toMatchObject({
      status: "approved",
      experimentActions: starts,
    });
  });

  it("lets only someone who can start it skip its checklist", async () => {
    await seed({ draftStatus: "approved", schedule: false });
    setReqContext(asKey(engineerKey, reviewOrg));
    expect((await auth(request(app).put(startPath)).send({})).status).toBe(200);
    const skipping = await auth(request(app).put(startPath)).send({
      skipChecklist: true,
    });
    expect(skipping.status).toBe(403);
    expect((await draft())?.experimentActions).toEqual(starts);
  });

  it("can be unset once its experiment is gone", async () => {
    await seedStart();
    await experiments().deleteMany({});
    setReqContext(asKey(adminKey, reviewOrg));
    const unset = await auth(request(app).delete(startPath)).send({});
    expect(unset.status).toBe(200);
    expect((await draft())?.experimentActions).toEqual([]);
  });

  it("keeps both choices when two are made at once", async () => {
    const other = "exp_other";
    await seed({
      draftStatus: "approved",
      schedule: false,
      draftRules: [
        expRule,
        { ...expRule, id: "fr_other", experimentId: other },
      ],
    });
    await insertExperiment({
      id: other,
      trackingKey: other,
      linkedFeatures: [FLAG],
    });
    setReqContext(asKey(adminKey, reviewOrg));

    const saved = await Promise.all(
      [startPath, startPath.replace(EXP_ID, other)].map((path) =>
        auth(request(app).put(path)).send({}),
      ),
    );

    expect(saved.map((r) => r.status)).toEqual([200, 200]);
    const ids = (await draft())?.experimentActions.map(
      (a: { experimentId: string }) => a.experimentId,
    );
    expect(ids.sort()).toEqual([other, EXP_ID].sort());
  });

  it("can't be set for an experiment the draft doesn't put live, or without draft access", async () => {
    await seed({ draftStatus: "draft", draftRules: [], schedule: false });
    setReqContext(asKey(adminKey, reviewOrg));
    expect((await auth(request(app).put(startPath)).send({})).status).toBe(400);

    await updateDraft({ rules: [expRule] });
    setReqContext(asUser("u_collab", reviewOrg));
    expect((await auth(request(app).put(startPath)).send({})).status).toBe(403);
    expect((await draft())?.experimentActions ?? []).toEqual([]);
  });

  it("starts the experiment on a REST publish", async () => {
    await seedStart();
    setReqContext(asKey(adminKey, reviewOrg));

    const res = await publish();

    expect(res.status).toBe(200);
    expect(res.body.experimentStarts).toEqual({
      started: [EXP_ID],
      scheduled: [],
      skipped: [],
    });
    expect(await status()).toBe("running");
  });

  it("stages the experiment's scheduled end when it starts it", async () => {
    await seedStart();
    await experiments().updateOne(
      { id: EXP_ID },
      {
        $set: {
          statusUpdateSchedule: { stopAfter: { value: 7, unit: "days" } },
        },
      },
    );
    setReqContext(asKey(adminKey, reviewOrg));

    await publish();

    const started = await experiments().findOne({ id: EXP_ID });
    expect(started?.status).toBe("running");
    expect(started?.statusUpdateSchedule).toEqual({
      stopAt: expect.any(Date),
    });
    expect(await staged()).toMatchObject({
      type: "stop",
      date: started?.statusUpdateSchedule.stopAt,
    });
  });

  it("plans the start for a rule in an environment only the draft's targeting brings in", async () => {
    await seedStart({
      flagProject: "prj_a",
      draftRules: [
        { ...expRule, allEnvironments: false, environments: ["staging"] },
      ],
      orgDoc: {
        ...reviewOrg,
        settings: {
          ...reviewOrg.settings,
          environments: [
            { id: "production" },
            { id: "staging", projects: ["prj_b"] },
          ],
        },
      } as OrganizationInterface,
    });
    await updateDraft({ metadata: { targetingProjects: ["prj_b"] } });
    const { context, feature, revision } = await load();
    const plan = await planExperimentStarts(context, feature, revision, {
      bypassApproval: true,
    });
    expect(plan.startNow.map((e) => e.id)).toEqual([EXP_ID]);
  });

  it("judges the checklist again when it starts the experiment", async () => {
    await seedStart();
    const { context, feature, revision } = await load();
    const plan = await planExperimentStarts(context, feature, revision, {
      bypassApproval: true,
    });
    expect(plan.startNow.map((e) => e.id)).toEqual([EXP_ID]);
    // As if the skip were dropped and an item unchecked mid-publish.
    plan.gates.skipChecklist = [];
    const { skipped, started } = await applyExperimentStarts({
      context,
      feature,
      revision,
      plan,
      adminBypass: true,
      audit: async () => undefined,
    });
    expect(started).toEqual([]);
    expect(skipped[0].reason).toMatch(/launch checklist isn't finished/);
    expect(await status()).toBe("draft");
  });

  it("needs every variation's value from the draft it publishes", async () => {
    await seedStart({ skipChecklist: false });
    await experiments().updateOne(
      { id: EXP_ID },
      {
        $set: {
          datasource: "ds_1",
          exposureQueryId: "q",
          goalMetrics: ["met_1"],
        },
      },
    );
    const reasonWith = async (variations: object[], others: object[] = []) => {
      await updateDraft({ rules: [{ ...expRule, variations }, ...others] });
      const { context, feature, revision } = await load();
      const plan = await planExperimentStarts(context, feature, revision, {
        bypassApproval: true,
      });
      return plan.skipped[0]?.reason ?? null;
    };
    expect(await reasonWith(arms.slice(0, 1))).toMatch(
      /missing variation values/,
    );
    expect(await reasonWith(arms)).not.toMatch(/missing variation values/);

    // A disabled rule serves nobody, whatever it's missing.
    const off = { ...expRule, id: "fr_off", enabled: false };
    expect(
      await reasonWith(arms, [{ ...off, variations: arms.slice(0, 1) }]),
    ).not.toMatch(/missing variation values/);

    // A newer draft of the flag, which this publish leaves alone.
    const addNewer = async (variations: object[]) => {
      await revisions().deleteMany({ ...draftQuery, version: 3 });
      await revisions().insertOne({
        ...(await draft()),
        _id: undefined,
        id: "frev_newer",
        version: 3,
        rules: [{ ...expRule, variations }],
      } as object);
    };
    await addNewer(arms.slice(0, 1));
    expect(await reasonWith(arms)).not.toMatch(/missing variation values/);
    await addNewer(arms.map((a) => ({ ...a, value: "true" })));
    expect(await reasonWith(arms.slice(0, 1))).toMatch(
      /missing variation values/,
    );
  });

  it("leaves the flag's other draft unpublished", async () => {
    await seedStart();
    const second = await draft();
    await revisions().insertOne({
      ...second,
      _id: undefined,
      id: "frev_other",
      version: 3,
      experimentActions: [],
      rules: [
        { ...expRule, variations: arms.map((a) => ({ ...a, value: "true" })) },
      ],
    } as object);
    await experiments().updateOne({ id: EXP_ID }, {
      $push: { pendingFeatureDrafts: { featureId: FLAG, revisionVersion: 3 } },
    } as object);
    setReqContext(asKey(adminKey, reviewOrg));

    const res = await publish();

    expect(res.body.experimentStarts.started).toEqual([EXP_ID]);
    expect(await status()).toBe("running");
    const other = await revisions().findOne({ ...draftQuery, version: 3 });
    expect(other?.status).toBe("approved");
  });

  it("starts the experiment as it is once the draft is live", async () => {
    await seedStart({ schedule: false });
    const { context, feature, revision } = await load();
    const plan = await planExperimentStarts(context, feature, revision, {
      bypassApproval: true,
    });
    expect(plan.startNow.map((e) => e.id)).toEqual([EXP_ID]);
    const apply = () =>
      applyExperimentStarts({
        context,
        feature,
        revision,
        plan,
        adminBypass: true,
        audit: async () => undefined,
      });
    const stopAt = new Date(Date.now() + 48 * HOUR);
    const set = (statusUpdateSchedule: Record<string, Date>) =>
      experiments().updateOne(
        { id: EXP_ID },
        { $set: { statusUpdateSchedule } },
      );

    await set({ startAt: new Date(Date.now() + HOUR) });
    expect((await apply()).skipped).toEqual([
      {
        experimentId: EXP_ID,
        reason: "It changed while this draft was publishing",
      },
    ]);
    expect(await status()).toBe("draft");

    await set({ stopAt });
    const canRun = jest
      .spyOn(context.permissions, "canRunExperiment")
      .mockReturnValue(false);
    expect((await apply()).skipped).toEqual([
      { experimentId: EXP_ID, reason: "The publisher can't start it" },
    ]);
    canRun.mockRestore();
    expect((await apply()).started).toEqual([EXP_ID]);
    expect(await experiments().findOne({ id: EXP_ID })).toMatchObject({
      status: "running",
      nextScheduledStatusUpdate: { type: "stop", date: stopAt },
    });

    // As another Feature Flag in the same bulk publish would find it.
    expect(await apply()).toEqual({
      started: [EXP_ID],
      scheduled: [],
      skipped: [],
    });
  });

  it("starts the experiment on a dashboard publish", async () => {
    await seedStart({ orgDoc: org });
    const { context, feature, revision } = await load();
    const { live, base } = await getLiveAndBaseRevisionsForFeature({
      context,
      feature,
      revision,
    });
    const mergeResult = autoMerge(
      liveRevisionFromFeature(live, feature),
      fillRevisionFromFeature(base, feature),
      revision,
      ["production"],
      {},
    );
    const { res, captured } = resSpy();
    type PublishReq = Parameters<typeof postFeaturePublish>[0];

    await postFeaturePublish(
      dashboardReq<PublishReq>(
        { comment: "", mergeResultSerialized: JSON.stringify(mergeResult) },
        { params: { id: FLAG, version: "2" } },
      ),
      res,
    );

    expect(captured.body).toMatchObject({
      experimentStarts: { started: [EXP_ID] },
    });
    expect(await status()).toBe("running");
  });

  it("approves the scheduled start of an experiment with a start date", async () => {
    await seedStart({ schedule: true });
    setReqContext(asUser("u_owner", reviewOrg));

    const res = await publish();

    expect(res.body.experimentStarts).toMatchObject({ scheduled: [EXP_ID] });
    expect(await status()).toBe("draft");
    expect(await staged()).toMatchObject({ type: "start" });
  });

  it("publishes without a start that no longer applies, and says nothing", async () => {
    await seedStart();
    await experiments().updateOne({ id: EXP_ID }, { $set: { archived: true } });
    setReqContext(asKey(adminKey, reviewOrg));

    const res = await publish();

    expect(res.status).toBe(200);
    expect(res.body.experimentStarts.skipped).toHaveLength(1);
    expect((await draft())?.status).toBe("published");
    expect(await status()).toBe("draft");
    expect(await warnings()).toHaveLength(0);
  });

  it("publishes without a start the publisher can't make, and warns", async () => {
    await seedStart({ orgDoc: org });
    setReqContext(asKey(engineerKey, org));

    const res = await publish();

    expect(res.status).toBe(200);
    expect(res.body.experimentStarts).toMatchObject({
      started: [],
      skipped: [{ experimentId: EXP_ID }],
    });
    expect((await draft())?.status).toBe("published");
    expect(await status()).toBe("draft");
    const [warning] = await warnings();
    expect(JSON.stringify(warning)).toContain("start-on-publish-skipped");
  });

  it("leaves out a start with checklist items left, and warns", async () => {
    await seedStart({ skipChecklist: false });
    setReqContext(asKey(adminKey, reviewOrg));

    const left = await publish();
    expect(left.status).toBe(200);
    expect(left.body.experimentStarts.skipped[0].reason).toMatch(/checklist/);
    expect(await status()).toBe("draft");
    expect(await warnings()).toHaveLength(1);
  });

  it("starts past the checklist when the publish says to", async () => {
    await seedStart({ skipChecklist: false });
    setReqContext(asKey(adminKey, reviewOrg));

    const skipped = await auth(
      request(app).post(`/api/v2/features/${FLAG}/revisions/2/publish`),
    ).send({ skipChecklist: true });
    expect(skipped.body.experimentStarts.started).toEqual([EXP_ID]);
  });

  it("starts the experiment when an armed publish fires", async () => {
    await seedStart({ orgDoc: org });
    await armDraft(new Date(Date.now() - 1000));

    await fireDraft();

    expect((await draft())?.status).toBe("published");
    expect(await status()).toBe("running");
  });

  it("can be armed only by someone who can start the experiment", async () => {
    await seedStart();
    const arm = () =>
      auth(
        request(app).post(
          `/api/v2/features/${FLAG}/revisions/2/schedule-publish`,
        ),
      ).send({ scheduledPublishAt: new Date(Date.now() + HOUR).toISOString() });
    const engineerOrg = {
      ...reviewOrg,
      members: reviewOrg.members.map((m) =>
        m.id === "u_exp" ? { ...m, role: "engineer" } : m,
      ),
    } as OrganizationInterface;

    setReqContext(asUser("u_exp", engineerOrg));
    const refused = await arm();
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/permission to start it/);

    setReqContext(asUser("u_owner", reviewOrg));
    expect((await arm()).status).toBe(200);
  });

  it("is disarmed when the start is taken off", async () => {
    await seedStart();
    await armDraft(new Date(Date.now() + HOUR));
    setReqContext(asUser("u_owner", reviewOrg));

    expect((await auth(request(app).delete(startPath)).send({})).status).toBe(
      200,
    );
    expect((await draft())?.autoPublishOnApproval).toBe(false);
  });
});

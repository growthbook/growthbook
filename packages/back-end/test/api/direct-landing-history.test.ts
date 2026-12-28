import request from "supertest";
import mongoose from "mongoose";
import type { Request, Response } from "express";
import type { ApiKeyInterface } from "shared/types/apikey";
import type { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { CasConflictError } from "back-end/src/models/BaseModel";
import {
  putConfig,
  setConfigScopedOverrides,
} from "back-end/src/routers/config/config.controller";
import { putConstant } from "back-end/src/routers/constant/constant.controller";
import {
  postSavedGroupAddItems,
  putSavedGroup,
} from "back-end/src/routers/saved-group/saved-group.controller";
import { setupApp } from "./api.setup";

/**
 * Direct REST landings are RECORDED and GUARDED for every org — not only those
 * with approval requirements.
 *
 * These endpoints used to fork: with approvals, an update or archive was
 * recorded as a merged revision and rolled back on failure; without them it was
 * a plain model write — last-write-wins, invisible in history, no webhook. The
 * org here has NO approval requirements, so every assertion below is pinning
 * the previously-missing half of the fork.
 */

const ORG_ID = "org_direct_landing";

const org = {
  id: ORG_ID,
  name: "Direct Landing",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  members: [],
  settings: {
    attributeSchema: [{ property: "id", datatype: "string" }],
  },
} as unknown as OrganizationInterface;

describe("direct REST landings without approval requirements", () => {
  const { app, setReqContext } = setupApp();
  const auth = { Authorization: "Bearer foo" };
  let context: ReqContextClass;

  beforeEach(() => {
    context = new ReqContextClass({
      org,
      auditUser: { type: "api_key", apiKey: "key_test" },
      role: "admin",
      req: { query: {}, headers: {} } as unknown as Request,
    });
    // Configs are commercial; the suite tests landing mechanics, not licensing.
    context.hasPremiumFeature = () => true;
    setReqContext(context);
  });

  async function mergedRevisionsFor(entityType: string, id: string) {
    return mongoose.connection
      .collection("revisions")
      .find({
        organization: ORG_ID,
        "target.type": entityType,
        "target.id": id,
        status: "merged",
      })
      .sort({ version: 1 })
      .toArray();
  }

  describe.each([
    {
      label: "Constants",
      base: "constants",
      entityType: "constant",
      create: () => ({
        key: "landing-const",
        name: "Landing",
        type: "string",
        value: "v1",
      }),
      update: { value: "v2" },
      updatedPath: "/value",
      pathId: "landing-const",
    },
    {
      label: "Configs",
      base: "configs",
      entityType: "config",
      create: () => ({
        key: "landing-config",
        name: "Landing",
        value: { timeout: 1 },
      }),
      update: { value: { timeout: 2 } },
      updatedPath: "/value",
      pathId: "landing-config",
    },
  ])("$label", ({ base, entityType, create, update, updatedPath, pathId }) => {
    it("records an update as a merged revision, then archives as another", async () => {
      await mongoose.connection
        .collection("revisions")
        .deleteMany({ organization: ORG_ID });

      const created = await request(app)
        .post(`/api/v1/${base}`)
        .send(create())
        .set(auth);
      expect(created.status).toBe(200);
      const id = (Object.values(created.body)[0] as { id: string }).id;

      const updated = await request(app)
        .post(`/api/v1/${base}/${pathId}`)
        .send(update)
        .set(auth);
      expect(updated.status).toBe(200);

      // The backfilled live revision plus the update's own record.
      let merged = await mergedRevisionsFor(entityType, id);
      expect(merged).toHaveLength(2);
      const record = merged[1];
      // No approval requirement existed, so none was bypassed.
      expect(record.bypass ?? false).toBe(false);
      expect(
        (record.target.proposedChanges as { path: string }[]).map(
          (op) => op.path,
        ),
      ).toContain(updatedPath);

      const archived = await request(app)
        .post(`/api/v1/${base}/${pathId}/archive`)
        .send({})
        .set(auth);
      expect(archived.status).toBe(200);

      merged = await mergedRevisionsFor(entityType, id);
      expect(merged).toHaveLength(3);
      expect(
        (merged[2].target.proposedChanges as { path: string }[]).map(
          (op) => op.path,
        ),
      ).toEqual(["/archived"]);
    });
  });

  it("records a Saved Group update the same way", async () => {
    await mongoose.connection
      .collection("revisions")
      .deleteMany({ organization: ORG_ID });
    await mongoose.connection
      .collection("savedgroups")
      .deleteMany({ organization: ORG_ID });

    const created = await request(app)
      .post(`/api/v1/saved-groups`)
      .send({
        name: "landing-group",
        values: ["a"],
        attributeKey: "id",
        owner: "",
      })
      .set(auth);
    expect(created.status).toBe(200);
    const id = created.body.savedGroup.id as string;

    const updated = await request(app)
      .post(`/api/v1/saved-groups/${id}`)
      .send({ values: ["a", "b"] })
      .set(auth);
    expect(updated.status).toBe(200);

    const merged = await mongoose.connection
      .collection("revisions")
      .find({
        organization: ORG_ID,
        "target.type": "saved-group",
        "target.id": id,
        status: "merged",
      })
      .sort({ version: 1 })
      .toArray();
    expect(merged).toHaveLength(2);
    expect(merged[1].bypass ?? false).toBe(false);
  });

  // The primitive every landing's write now rests on: a stale pre-image must
  // refuse rather than overwrite. Exercised directly because two HTTP requests
  // cannot be made to interleave deterministically.
  it("updateIfUnchanged refuses a write computed from a stale read", async () => {
    await mongoose.connection
      .collection("constants")
      .deleteMany({ organization: ORG_ID });
    await mongoose.connection.collection("constants").insertOne({
      id: "const_stale",
      organization: ORG_ID,
      key: "stale-check",
      name: "Stale",
      type: "string",
      value: "v1",
      owner: "",
      dateCreated: new Date(Date.now() - 60_000),
      // Backdated: the guard compares dateUpdated at millisecond precision, and
      // a same-millisecond seed + write would make the stale stamp equal the
      // fresh one. Real landings never hit this — a pre-image is read before the
      // work that precedes a write, not in the same millisecond as the rival's.
      dateUpdated: new Date(Date.now() - 60_000),
    });

    const preImage = await context.models.constants.getById("const_stale");
    if (!preImage) throw new Error("seed missing");

    // Another writer lands first.
    await context.models.constants.update(preImage, { value: "theirs" });

    // A write computed from the stale read must refuse...
    await expect(
      context.models.constants.updateIfUnchanged(preImage, { value: "ours" }),
    ).rejects.toBeInstanceOf(CasConflictError);
    // ...leaving the winner's value in place.
    const after = await context.models.constants.getById("const_stale");
    expect(after?.value).toBe("theirs");

    // And a fresh read writes normally.
    const fresh = await context.models.constants.getById("const_stale");
    if (!fresh) throw new Error("row missing");
    await context.models.constants.updateIfUnchanged(fresh, { value: "ours" });
    expect((await context.models.constants.getById("const_stale"))?.value).toBe(
      "ours",
    );
  });

  describe("while another draft's schedule locks other drafts", () => {
    const entities = [
      {
        entityType: "constant",
        base: "constants",
        create: {
          key: "locked-const",
          name: "Locked",
          type: "string",
          value: "v1",
        },
        update: { value: "v2" },
        appSave: putConstant,
      },
      {
        entityType: "config",
        base: "configs",
        create: { key: "locked-config", name: "Locked", value: { timeout: 1 } },
        update: { value: { timeout: 2 } },
        appSave: putConfig,
      },
      {
        entityType: "saved-group",
        base: "saved-groups",
        create: { name: "locked-group", values: ["a"], attributeKey: "id" },
        update: { values: ["a", "b"] },
        appSave: putSavedGroup,
      },
    ];

    beforeEach(async () => {
      for (const c of ["revisions", "constants", "configs", "savedgroups"]) {
        await mongoose.connection
          .collection(c)
          .deleteMany({ organization: ORG_ID });
      }
    });

    const actAs = (role: string, confirm: string[] = []) => {
      context = new ReqContextClass({
        org,
        auditUser: { type: "api_key", apiKey: "key_test" },
        role,
        apiKeyData: {
          role,
          confirmRules: [{ actions: confirm }],
        } as unknown as ApiKeyInterface,
        req: { query: {}, headers: {} } as unknown as Request,
      });
      context.hasPremiumFeature = () => true;
      setReqContext(context);
    };

    async function seedLocked({ entityType, base, create }) {
      const created = await request(app)
        .post(`/api/v1/${base}`)
        .send(create)
        .set(auth);
      expect(created.status).toBe(200);
      const { id, key } = Object.values(created.body)[0] as {
        id: string;
        key?: string;
      };
      await mongoose.connection.collection("revisions").insertOne({
        id: `rev_lock_${entityType}`,
        organization: ORG_ID,
        target: { type: entityType, id, snapshot: {}, proposedChanges: [] },
        status: "draft",
        authorId: "u_scheduler",
        autoPublishOnApproval: true,
        scheduledPublishAt: new Date(Date.now() + 86_400_000),
        scheduledPublishLockOthers: true,
      });
      return { id, pathId: key ?? id };
    }

    async function callApp(
      handler: (req: never, res: never) => Promise<unknown>,
      role: string,
      id: string,
      body: Record<string, unknown>,
    ) {
      const res = { status: () => res, json: () => res } as unknown as Response;
      await handler(
        {
          params: { id },
          body,
          query: {},
          organization: {
            ...org,
            members: [
              {
                id: "u_member",
                role,
                limitAccessByEnvironment: false,
                environments: [],
              },
            ],
          },
          userId: "u_member",
          email: "member@test.com",
          name: "Member",
          headers: {},
        } as never,
        res as never,
      );
    }

    const LOCKED = /scheduled publish that locks other drafts/;

    it.each(entities)(
      "refuses a direct $entityType write from a caller who can't bypass approval",
      async (entity) => {
        const { id, pathId } = await seedLocked(entity);
        const { base, entityType, update, appSave } = entity;
        const before = await mergedRevisionsFor(entityType, id);
        // Held inside the archive handlers, so the lock has to come first.
        actAs("engineer", [
          "config.archive",
          "constant.archive",
          "savedGroup.archive",
        ]);

        for (const [path, body] of [
          [`/api/v1/${base}/${pathId}`, update],
          [`/api/v1/${base}/${pathId}/archive`, {}],
        ] as const) {
          const res = await request(app).post(path).send(body).set(auth);
          expect(res.body.message).toMatch(LOCKED);
        }
        const appUpdate =
          entityType === "config" ? { value: '{"timeout":2}' } : update;
        await expect(
          callApp(appSave as never, "engineer", id, appUpdate),
        ).rejects.toThrow(LOCKED);

        expect(await mergedRevisionsFor(entityType, id)).toHaveLength(
          before.length,
        );
      },
    );

    it("refuses a Config update before writing its scoped overrides", async () => {
      await seedLocked(entities[1]);
      const override = await request(app)
        .post("/api/v1/configs")
        .send({
          key: "locked-config-prod",
          name: "Production",
          parent: "locked-config",
          value: {},
        })
        .set(auth);
      expect(override.status).toBe(200);
      const stored = () =>
        mongoose.connection
          .collection("configs")
          .find({ organization: ORG_ID })
          .sort({ key: 1 })
          .toArray();
      const before = await stored();

      const update = {
        value: { timeout: 2 },
        scopedOverrides: [
          { config: "locked-config-prod", environments: ["production"] },
        ],
      };
      const send = () =>
        request(app)
          .post("/api/v1/configs/locked-config")
          .send(update)
          .set(auth);
      const admin = context;
      actAs("engineer");
      expect((await send()).body.message).toMatch(LOCKED);
      expect(await stored()).toEqual(before);

      setReqContext(admin);
      expect((await send()).body.config.scopedOverrides).toEqual(
        update.scopedOverrides,
      );
    });

    it("refuses an overrides-only change that alters served values", async () => {
      const { id } = await seedLocked(entities[1]);
      for (const [key, value] of [
        ["locked-config-empty", {}],
        ["locked-config-prod", { timeout: 9 }],
      ] as const) {
        const created = await request(app)
          .post("/api/v1/configs")
          .send({ key, name: key, parent: "locked-config", value })
          .set(auth);
        expect(created.status).toBe(200);
      }
      const overrides = async () =>
        (
          await mongoose.connection
            .collection("configs")
            .findOne({ organization: ORG_ID, id })
        )?.scopedOverrides ?? [];
      const sendRest = (scopedOverrides: object[]) =>
        request(app)
          .post("/api/v1/configs/locked-config")
          .send({ scopedOverrides })
          .set(auth);
      const empty = [
        { config: "locked-config-empty", environments: ["production"] },
      ];
      const serving = [
        { config: "locked-config-prod", environments: ["production"] },
      ];

      const admin = context;
      actAs("engineer");
      expect((await sendRest(serving)).body.message).toMatch(LOCKED);
      await expect(
        callApp(setConfigScopedOverrides as never, "engineer", id, {
          scopedOverrides: serving,
        }),
      ).rejects.toThrow(LOCKED);
      expect(await overrides()).toEqual([]);

      // The app attaches an empty override before its value is drafted.
      expect((await sendRest(empty)).status).toBe(200);
      expect(await overrides()).toEqual(empty);

      setReqContext(admin);
      expect((await sendRest(serving)).status).toBe(200);
      expect(await overrides()).toEqual(serving);

      actAs("engineer");
      expect((await sendRest([])).body.message).toMatch(LOCKED);
      context.org = {
        ...org,
        settings: { ...org.settings, restApiBypassesReviews: true },
      };
      expect((await sendRest([])).status).toBe(200);
      expect(await overrides()).toEqual([]);
    });

    it("refuses a revert before asking to confirm it", async () => {
      const { pathId } = await seedLocked(entities[0]);
      const updated = await request(app)
        .post(`/api/v1/constants/${pathId}`)
        .send({ value: "v2" })
        .set(auth);
      expect(updated.status).toBe(200);

      const versions = await mongoose.connection
        .collection("revisions")
        .find({ organization: ORG_ID, status: "merged" })
        .sort({ version: 1 })
        .toArray();
      actAs("engineer", ["constant.publish"]);
      const res = await request(app)
        .post(
          `/api/v1/constants-revisions/${pathId}/${versions[0].version}/revert`,
        )
        .send({ strategy: "publish" })
        .set(auth);
      expect(res.body.message).toMatch(LOCKED);
    });

    it("refuses adding items to a Saved Group", async () => {
      const { id } = await seedLocked(entities[2]);
      await expect(
        callApp(postSavedGroupAddItems as never, "engineer", id, {
          items: ["c"],
        }),
      ).rejects.toThrow(LOCKED);
    });

    it.each(entities)(
      "lets a $entityType write through for a caller who can bypass approval",
      async (entity) => {
        const { id, pathId } = await seedLocked(entity);
        const { base, entityType, update } = entity;
        const before = await mergedRevisionsFor(entityType, id);
        const res = await request(app)
          .post(`/api/v1/${base}/${pathId}`)
          .send(update)
          .set(auth);
        expect(res.status).toBe(200);
        expect(await mergedRevisionsFor(entityType, id)).toHaveLength(
          before.length + 1,
        );
      },
    );
  });
});

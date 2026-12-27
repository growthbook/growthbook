import request from "supertest";
import mongoose from "mongoose";
import type { Request, Response } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import { getFeatureDraftStates } from "back-end/src/controllers/features";
import { insertAudit } from "back-end/src/models/AuditModel";
import { getActivityFeed } from "back-end/src/routers/organizations/organizations.controller";
import { getSDKConnections } from "back-end/src/routers/sdk-connection/sdk-connection.controller";
import {
  auditDetailsDelete,
  auditDetailsUpdate,
} from "back-end/src/services/audit";
import { ReqContextClass } from "back-end/src/services/context";
import { factTableFactory } from "back-end/test/factories/FactTable.factory";
import { sdkConnectionFactory } from "back-end/test/factories/SdkConnection.factory";
import { setupApp } from "./api.setup";

const ORG_ID = "org_project_read";
const OPEN = "prj_open";
const HIDDEN = "prj_hidden";

const member = (id: string, role: string, projectRole: string) => ({
  id,
  role,
  limitAccessByEnvironment: false,
  environments: [],
  projectRoles: [
    {
      project: OPEN,
      role: projectRole,
      limitAccessByEnvironment: false,
      environments: [],
    },
  ],
});

const org = {
  id: ORG_ID,
  name: "Project Read",
  ownerEmail: "t@t.co",
  url: "",
  dateCreated: new Date(),
  members: [
    member("u_viewer", "noaccess", "readonly"),
    member("u_analyst", "noaccess", "analyst"),
    member("u_admin", "admin", "admin"),
  ],
  settings: { environments: [{ id: "production", description: "" }] },
} as unknown as OrganizationInterface;

describe("a member who can read only one project", () => {
  const { app, setReqContext } = setupApp();
  const collection = (name: string) => mongoose.connection.collection(name);

  // Not all of these are Mongoose collections, which setupApp clears itself.
  beforeEach(async () => {
    for (const name of ["features", "projects", "segments", "watches"]) {
      await collection(name).deleteMany({ organization: ORG_ID });
    }
    await collection("projects").insertMany(
      [OPEN, HIDDEN].map((id) => ({
        id,
        organization: ORG_ID,
        name: id,
        dateCreated: new Date(),
        dateUpdated: new Date(),
      })),
    );
  });

  const contextFor = (userId: string) =>
    new ReqContextClass({
      org,
      auditUser: { type: "dashboard", id: userId, email: "", name: "" },
      user: { id: userId, email: `${userId}@test.com`, name: userId },
      teams: [],
    });

  async function call<T>(
    handler: (req: never, res: never) => Promise<unknown>,
    userId: string,
  ): Promise<T> {
    let body: unknown;
    const res = {
      status: () => res,
      json: (payload: unknown) => {
        body = payload;
        return res;
      },
    } as unknown as Response;
    await handler(
      {
        organization: org,
        userId,
        email: `${userId}@test.com`,
        name: userId,
        teams: [],
        query: {},
        params: {},
        headers: {},
      } as never,
      res as never,
    );
    return body as T;
  }

  const seedFeature = (id: string, project: string) =>
    collection("features").insertOne({
      id,
      organization: ORG_ID,
      project,
      valueType: "boolean",
      defaultValue: "false",
      version: 1,
      environmentSettings: {},
      rules: [],
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });

  it("gets draft states only for Feature Flags they can read", async () => {
    for (const [id, project] of [
      ["flag.open", OPEN],
      ["flag.hidden", HIDDEN],
    ]) {
      await seedFeature(id, project);
      await collection("featurerevisions").insertOne({
        organization: ORG_ID,
        featureId: id,
        version: 2,
        status: "draft",
      });
    }

    const drafts = async (userId: string) =>
      (
        await call<{ features: Record<string, unknown> }>(
          getFeatureDraftStates as never,
          userId,
        )
      ).features;
    expect(await drafts("u_viewer")).toEqual({ "flag.open": { draft: 1 } });
    expect(Object.keys(await drafts("u_admin")).sort()).toEqual([
      "flag.hidden",
      "flag.open",
    ]);
  });

  it("gets activity only for watched items they can still read", async () => {
    await seedFeature("open", OPEN);
    await seedFeature("hidden", HIDDEN);
    await seedFeature("reused", OPEN);
    await collection("experiments").insertMany(
      [OPEN, HIDDEN].map((project) => ({
        id: `exp_${project}`,
        organization: ORG_ID,
        name: project,
        project,
      })),
    );
    await collection("watches").insertOne({
      organization: ORG_ID,
      userId: "u_viewer",
      features: ["open", "hidden", "reused", "deleted-open", "deleted-hidden"],
      experiments: [`exp_${OPEN}`, `exp_${HIDDEN}`],
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
    const audit = (
      object: "feature" | "experiment",
      id: string,
      event: string,
      details?: string,
      dateCreated = new Date(),
    ) =>
      insertAudit({
        organization: ORG_ID,
        user: { id: "u_admin", email: "", name: "" },
        event,
        entity: { object, id },
        dateCreated,
        ...(details && { details }),
      } as Parameters<typeof insertAudit>[0]);
    for (const project of [OPEN, HIDDEN]) {
      const name = project === OPEN ? "open" : "hidden";
      await audit("feature", name, "feature.update");
      await audit("experiment", `exp_${project}`, "experiment.start");
      await audit(
        "feature",
        `deleted-${name}`,
        "feature.delete",
        auditDetailsDelete({ id: `deleted-${name}`, project }),
      );
    }

    // From an earlier Feature Flag with the same key, in the other Project.
    const old = { id: "reused", project: HIDDEN };
    const hourAgo = new Date(Date.now() - 3_600_000);
    const change = auditDetailsUpdate(old, old);
    await audit("feature", "reused", "feature.update", change, hourAgo);
    const removal = auditDetailsDelete(old);
    await audit("feature", "reused", "feature.delete", removal, hourAgo);
    await audit("feature", "reused", "feature.create");

    const { events } = await call<{
      events: { event: string; entity: { id: string } }[];
    }>(getActivityFeed as never, "u_viewer");
    expect(events.map((e) => `${e.entity.id} ${e.event}`).sort()).toEqual([
      "deleted-open feature.delete",
      `exp_${OPEN} experiment.start`,
      "open feature.update",
      "reused feature.create",
    ]);
  });

  it("can't build a Segment on a Fact Table they can't read", async () => {
    await collection("facttables").insertMany([
      factTableFactory.build({
        id: "ft_open",
        organization: ORG_ID,
        datasource: "ds_1",
        projects: [OPEN],
      }),
      factTableFactory.build({
        id: "ft_hidden",
        organization: ORG_ID,
        datasource: "ds_1",
        projects: [HIDDEN],
      }),
      factTableFactory.build({
        id: "ft_other_datasource",
        organization: ORG_ID,
        datasource: "ds_2",
        projects: [OPEN],
      }),
    ]);
    const { segments } = contextFor("u_analyst").models;
    const segment = {
      name: "Segment",
      owner: "",
      description: "",
      datasource: "ds_1",
      userIdType: "user_id",
      projects: [OPEN],
    };
    const fact = { ...segment, type: "FACT" as const, filters: [] };

    await expect(
      segments.create({ ...fact, factTableId: "ft_hidden" }),
    ).rejects.toThrow("Fact Table not found");
    await expect(
      segments.create({ ...fact, factTableId: "ft_other_datasource" }),
    ).rejects.toThrow("must use the same Data Source");

    const created = await segments.create({ ...fact, factTableId: "ft_open" });
    await expect(
      segments.updateById(created.id, { factTableId: "ft_hidden" }),
    ).rejects.toThrow("Fact Table not found");

    const staged = await segments.create({
      ...segment,
      type: "SQL",
      sql: "SELECT user_id, date FROM events",
      factTableId: "ft_hidden",
    });
    await expect(
      segments.updateById(staged.id, { type: "FACT" }),
    ).rejects.toThrow("Fact Table not found");
  });

  it("can still edit a Segment whose Fact Table they can't read", async () => {
    await collection("segments").insertOne({
      id: "seg_existing",
      organization: ORG_ID,
      name: "Existing",
      owner: "",
      description: "",
      datasource: "ds_1",
      userIdType: "user_id",
      projects: [OPEN],
      type: "FACT",
      factTableId: "ft_hidden",
      filters: [],
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
    const { segments } = contextFor("u_analyst").models;
    await segments.updateById("seg_existing", { name: "Renamed" });
    expect((await segments.getById("seg_existing"))?.name).toBe("Renamed");
  });

  describe("proxy signing key", () => {
    beforeEach(async () => {
      const connection = sdkConnectionFactory.build({
        id: "sdk_1",
        key: "sdk-key",
        organization: ORG_ID,
        environment: "production",
        projects: [OPEN],
      });
      await collection("sdkconnections").insertOne({
        ...connection,
        proxy: { ...connection.proxy, enabled: true, signingKey: "secret" },
      });
    });

    it("is blank in the app for members who can't edit the connection", async () => {
      const keys = async (userId: string) =>
        (
          await call<{ connections: { proxy: { signingKey: string } }[] }>(
            getSDKConnections as never,
            userId,
          )
        ).connections.map((c) => c.proxy.signingKey);
      expect(await keys("u_viewer")).toEqual([""]);
      expect(await keys("u_admin")).toEqual(["secret"]);
    });

    const restKeys = async () => {
      const get = async (path: string) =>
        (
          await request(app)
            .get(`/api/v1/${path}`)
            .set("Authorization", "Bearer foo")
        ).body;
      return [
        (await get("sdk-connections")).connections[0],
        (await get("sdk-connections/sdk_1")).sdkConnection,
        (await get("sdk-connections/lookup/sdk-key")).sdkConnection,
      ].map((c) => c.proxySigningKey);
    };

    it("is blank over REST for a token acting as such a member", async () => {
      const context = contextFor("u_viewer");
      context.auditUser = { type: "api_key", apiKey: "pat_1", id: "u_viewer" };
      setReqContext(context);
      expect(await restKeys()).toEqual(["", "", ""]);
    });

    it("is returned over REST to a read-only organization key", async () => {
      setReqContext(
        new ReqContextClass({
          org,
          auditUser: { type: "api_key", apiKey: "key_1" },
          role: "readonly",
          req: { query: {}, headers: {} } as unknown as Request,
        }),
      );
      expect(await restKeys()).toEqual(["secret", "secret", "secret"]);
    });
  });
});

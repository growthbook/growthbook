import type { Request } from "express";
import mongoose from "mongoose";
import request from "supertest";
import type { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { setupApp } from "../api.setup";
import { makePersonaContext } from "../permission-personas.fixture";

const org = {
  id: "org_hook_context_permission",
  name: "Hook Context Permission",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  customRoles: [
    {
      id: "hook_admin",
      description: "",
      policies: ["ReadData", "FlagsEditDrafts", "CustomHooksFullAccess"],
    },
  ],
  members: [
    {
      id: "u_hooks_in_a",
      role: "noaccess",
      limitAccessByEnvironment: false,
      environments: [],
      projectRoles: [
        {
          project: "prj_a",
          role: "hook_admin",
          limitAccessByEnvironment: false,
          environments: [],
        },
      ],
    },
    {
      id: "u_hooks_except_b",
      role: "hook_admin",
      limitAccessByEnvironment: false,
      environments: [],
      projectRoles: [
        {
          project: "prj_b",
          role: "noaccess",
          limitAccessByEnvironment: false,
          environments: [],
        },
      ],
    },
    {
      id: "u_admin",
      role: "admin",
      limitAccessByEnvironment: false,
      environments: [],
      projectRoles: [
        {
          project: "prj_b",
          role: "noaccess",
          limitAccessByEnvironment: false,
          environments: [],
        },
      ],
    },
    {
      id: "u_hooks_everywhere",
      role: "hook_admin",
      limitAccessByEnvironment: false,
      environments: [],
    },
  ],
  settings: { environments: [{ id: "production" }] },
} as unknown as OrganizationInterface;

const READS_CONTEXT = "throw new Error(JSON.stringify(dependents));";
const READS_FLAG = "if (!feature.prerequisites) throw new Error('none');";

describe("writing a hook that reads flag context", () => {
  const { app, setReqContext } = setupApp();

  const actAs = (role: string) => {
    const context = new ReqContextClass({
      org,
      auditUser: { type: "api_key", apiKey: "key_test" },
      role,
      req: { query: {}, headers: {}, body: {} } as unknown as Request,
    });
    context.hasPremiumFeature = () => true;
    setReqContext(context);
    return context;
  };

  beforeEach(async () => {
    await mongoose.connection.collection("projects").insertOne({
      id: "prj_a",
      organization: org.id,
      name: "A",
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
    for (const id of ["flag_a", "flag_b"]) {
      await mongoose.connection.collection("features").insertOne({
        id,
        organization: org.id,
        owner: "",
        valueType: "boolean",
        defaultValue: "false",
        version: 1,
        rules: [],
        project: "prj_a",
        environmentSettings: {},
        dateCreated: new Date(),
        dateUpdated: new Date(),
      });
    }
  });

  const create = (code: string) =>
    request(app)
      .post("/api/v1/custom-hooks")
      .set("Authorization", "Bearer foo")
      .send({
        name: "hook",
        hook: "validateFeature",
        code,
        entityType: "feature",
        entityId: "flag_a",
      });

  const createForProject = (code: string, hook = "validateFeature") =>
    request(app)
      .post("/api/v1/custom-hooks")
      .set("Authorization", "Bearer foo")
      .send({ name: "hook", hook, code, projects: ["prj_a"] });

  const actAsMember = (id: string, role: string) =>
    setReqContext(makePersonaContext(org, role, id));

  const update = (id: string, body: Record<string, unknown>) =>
    request(app)
      .post(`/api/v1/custom-hooks/${id}`)
      .set("Authorization", "Bearer foo")
      .send(body);

  it("blocks a flag editor from creating one", async () => {
    actAs("engineer");
    const res = await create(READS_CONTEXT);
    expect(res.body.message).toMatch(
      /dependents.*Custom Hooks Full Access permission/,
    );
    expect(res.status).toBe(403);
    expect(
      await mongoose.connection.collection("customhooks").countDocuments(),
    ).toBe(0);
  });

  it("lets a flag editor write a hook on the flag alone, but not add context to it", async () => {
    actAs("engineer");
    const res = await create(READS_FLAG);
    expect(res.status).toBe(200);
    const { id } = res.body.customHook;
    expect((await update(id, { code: READS_CONTEXT })).status).toBe(403);
  });

  it("lets a flag editor rename or turn off an existing one, but not retarget, edit or revert to it", async () => {
    actAs("admin");
    const res = await create(READS_CONTEXT);
    expect(res.status).toBe(200);
    const { id } = res.body.customHook;

    const editor = actAs("engineer");
    expect((await update(id, { name: "renamed" })).status).toBe(200);
    expect((await update(id, { enabled: false })).status).toBe(200);
    expect((await update(id, { entityId: "flag_b" })).status).toBe(403);
    expect((await update(id, { code: `${READS_CONTEXT}//` })).status).toBe(403);

    expect((await update(id, { code: READS_FLAG })).status).toBe(200);
    const hook = await editor.models.customHooks.getById(id);
    if (!hook) throw new Error("hook missing");
    await expect(
      editor.models.customHooks.revertUpdate(hook, { code: READS_CONTEXT }),
    ).rejects.toThrow(/Custom Hooks Full Access permission/);
  });

  it("blocks someone whose Custom Hooks permission covers one Project, on a flag or Project hook", async () => {
    actAsMember("u_hooks_in_a", "noaccess");
    for (const res of [
      await create(READS_CONTEXT),
      await createForProject(READS_CONTEXT),
    ]) {
      expect(res.body.message).toMatch(
        /Custom Hooks Full Access permission for all/,
      );
      expect(res.status).toBe(403);
    }

    const res = await createForProject(READS_FLAG);
    expect(res.status).toBe(200);
    const { id } = res.body.customHook;
    expect((await update(id, { code: READS_CONTEXT })).status).toBe(403);

    // These names mean nothing to a hook on another entity.
    expect(
      (await createForProject(READS_CONTEXT, "validateConfig")).status,
    ).toBe(200);
  });

  it("blocks someone whose role in one Project takes the permission away", async () => {
    actAsMember("u_hooks_except_b", "hook_admin");
    expect((await create(READS_CONTEXT)).status).toBe(403);
    expect((await createForProject(READS_CONTEXT)).status).toBe(403);
    expect((await createForProject(READS_FLAG)).status).toBe(200);
  });

  it("allows it with the Custom Hooks permission for all Projects", async () => {
    // An Admin's Project roles have no effect.
    actAsMember("u_admin", "admin");
    expect((await create(READS_CONTEXT)).status).toBe(200);
    actAsMember("u_hooks_everywhere", "hook_admin");
    expect((await create(READS_CONTEXT)).status).toBe(200);
    expect((await createForProject(READS_CONTEXT)).status).toBe(200);
  });
});

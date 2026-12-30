import mongoose from "mongoose";
import request from "supertest";
import { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { setupApp } from "./api.setup";

// Templates need a paid plan, and the license check is external
jest.mock("back-end/src/enterprise", () => ({
  ...jest.requireActual("back-end/src/enterprise"),
  orgHasPremiumFeature: () => true,
}));

const ORG_ID = "org_experiment_templates";
const { app, setReqContext } = setupApp();

function useOrgDefault(excludeInProgressConversionsByDefault?: boolean) {
  setReqContext(
    new ReqContextClass({
      org: {
        id: ORG_ID,
        name: "Experiment Templates",
        ownerEmail: "owner@example.com",
        url: "",
        dateCreated: new Date("2026-01-01"),
        members: [],
        invites: [],
        settings: { excludeInProgressConversionsByDefault },
      } as OrganizationInterface,
      auditUser: { type: "api_key", apiKey: "key_admin" },
      role: "admin",
    }),
  );
}

const post = (path: string, body: Record<string, unknown>) =>
  request(app).post(path).send(body).set("Authorization", "Bearer key");

const templateBody = {
  templateMetadata: { name: "Checkout test" },
  type: "standard",
  datasource: "ds_templates",
  exposureQuery: { id: "user_id" },
  statsEngine: "bayesian",
  targeting: { coverage: 1, condition: "{}" },
};

describe("experiment template in-progress conversions", () => {
  beforeEach(async () => {
    await mongoose.connection.collection("datasources").insertOne({
      id: "ds_templates",
      organization: ORG_ID,
      name: "Templates",
      type: "postgres",
      params: "",
      projects: [],
      settings: {
        userIdTypes: [{ userIdType: "user_id", description: "" }],
        queries: {
          exposure: [
            {
              id: "user_id",
              name: "Logged-in Users",
              userIdType: "user_id",
              query: "SELECT 1",
              dimensions: [],
            },
          ],
        },
      },
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
  });

  it.each([
    { orgDefault: undefined, sent: undefined, stored: false },
    { orgDefault: true, sent: undefined, stored: true },
    { orgDefault: true, sent: false, stored: false },
    { orgDefault: false, sent: true, stored: true },
  ])(
    "stores $stored when the org default is $orgDefault and $sent is sent",
    async ({ orgDefault, sent, stored }) => {
      useOrgDefault(orgDefault);
      const res = await post("/api/v1/experiment-templates", {
        ...templateBody,
        skipPartialData: sent,
      });
      expect(res.body.message).toBeUndefined();
      expect(res.body.experimentTemplate.skipPartialData).toBe(stored);
    },
  );

  it("keeps an imported template's value when the org default changes", async () => {
    const importTemplate = () =>
      post("/api/v1/experiment-templates/bulk-import", {
        templates: [{ id: "tmplt__imported", data: templateBody }],
      });
    useOrgDefault(false);
    expect((await importTemplate()).body).toEqual({ added: 1, updated: 0 });

    useOrgDefault(true);
    expect((await importTemplate()).body).toEqual({ added: 0, updated: 1 });

    const res = await request(app)
      .get("/api/v1/experiment-templates/tmplt__imported")
      .set("Authorization", "Bearer key");
    expect(res.body.experimentTemplate.skipPartialData).toBe(false);
  });
});

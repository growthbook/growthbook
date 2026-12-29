import mongoose from "mongoose";
import type { Response } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import { postSafeRolloutSnapshot } from "back-end/src/routers/safe-rollout/safe-rollout.controller";
import { setupApp } from "./api.setup";

const ORG_ID = "org_safe_rollout_snapshots";
const org = {
  id: ORG_ID,
  name: "Safe Rollout Snapshots",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  members: [
    {
      id: "u_analyst",
      role: "readonly",
      limitAccessByEnvironment: false,
      environments: [],
      projectRoles: [
        {
          project: "prj_mine",
          role: "analyst",
          limitAccessByEnvironment: false,
          environments: [],
        },
      ],
    },
  ],
  settings: { environments: [{ id: "production" }] },
} as unknown as OrganizationInterface;

describe("postSafeRolloutSnapshot", () => {
  const { isReady } = setupApp();
  const collection = (name: string) => mongoose.connection.collection(name);

  const refresh = async (datasourceProject: string) => {
    await isReady;
    const dates = { dateCreated: new Date(), dateUpdated: new Date() };
    await collection("saferollout").deleteMany({ organization: ORG_ID });
    await collection("features").insertOne({
      id: "flag",
      organization: ORG_ID,
      valueType: "boolean",
      defaultValue: "false",
      version: 1,
      environmentSettings: {},
      rules: [],
      ...dates,
    });
    // The missing identifier stops an allowed refresh before it runs a query.
    await collection("datasources").insertOne({
      id: "ds_1",
      organization: ORG_ID,
      name: "Warehouse",
      type: "postgres",
      params: "",
      projects: [datasourceProject],
      settings: {
        queries: {
          exposure: [
            {
              id: "exposure_1",
              name: "Legacy",
              userIdType: "anonymous_id",
              userIdTypes: ["user_id"],
              query: "",
              dimensions: [],
            },
          ],
        },
      },
      ...dates,
    });
    await collection("saferollout").insertOne({
      id: "sr_1",
      organization: ORG_ID,
      featureId: "flag",
      trackingKey: "flag",
      datasourceId: "ds_1",
      exposureQueryId: "exposure_1",
      guardrailMetricIds: [],
      status: "running",
      autoSnapshots: true,
      maxDuration: { amount: 7, unit: "days" },
      startedAt: new Date(),
      ...dates,
    });

    const res = { status: () => res, json: () => res };
    return postSafeRolloutSnapshot(
      {
        organization: org,
        userId: "u_analyst",
        email: "analyst@example.test",
        name: "Analyst",
        teams: [],
        params: { id: "sr_1" },
        query: {},
        headers: {},
      } as unknown as Parameters<typeof postSafeRolloutSnapshot>[0],
      res as unknown as Response,
    );
  };
  const attempted = async () =>
    !!(await collection("saferollout").findOne({ id: "sr_1" }))
      ?.lastSnapshotAttempt;

  it("refuses a Data Source the member can read but not query", async () => {
    await expect(refresh("prj_other")).rejects.toThrow("permission");
    expect(await attempted()).toBe(false);
  });

  it("allows a Data Source the member can query", async () => {
    await expect(refresh("prj_mine")).rejects.toThrow("no longer declares");
    expect(await attempted()).toBe(true);
  });
});

import mongoose from "mongoose";
import { OrganizationInterface } from "shared/types/organization";
import { DataSourceInterface } from "shared/types/datasource";
import { QueryType } from "shared/types/query";
import type { Job } from "agenda";
import { ReqContextClass } from "back-end/src/services/context";
import {
  createNewQuery,
  getQueriesByIds,
} from "back-end/src/models/QueryModel";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import { findAuditByEntity } from "back-end/src/models/AuditModel";
import {
  BATCH_SIZE,
  RetentionJobData,
  run,
} from "back-end/src/jobs/expireRetainedData";
import { getBackendFeatureValue } from "back-end/src/services/growthbook";
import { getConfigOrganizationSettings } from "back-end/src/init/config";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

// The flags come from GrowthBook's CDN, an external service
jest.mock("back-end/src/services/growthbook", () => ({
  ...jest.requireActual("back-end/src/services/growthbook"),
  getBackendFeatureValue: jest.fn(),
}));
const flagMock = getBackendFeatureValue as jest.Mock;

// config.yml is read from disk on self-hosted installs
jest.mock("back-end/src/init/config", () => ({
  ...jest.requireActual("back-end/src/init/config"),
  getConfigOrganizationSettings: jest.fn(() => ({})),
}));
const configSettingsMock = getConfigOrganizationSettings as jest.Mock;
function setFlags(flags: Record<string, unknown>) {
  flagMock.mockImplementation((key: string, fallback: unknown) =>
    key in flags ? flags[key] : fallback,
  );
}

const DAY_MS = 24 * 3600 * 1000;
const OLD = () => new Date(Date.now() - 31 * DAY_MS);
const RECENT = () => new Date(Date.now() - 29 * DAY_MS);

const org: OrganizationInterface = {
  id: "org_1",
  url: "",
  dateCreated: new Date(),
  name: "Test org",
  ownerEmail: "test@test.com",
  members: [],
  invites: [],
  settings: { productAnalyticsResultRetentionEnabled: true },
};
// Has not opted in to retention
const otherOrg: OrganizationInterface = {
  ...org,
  id: "org_2",
  settings: {},
};

let context: ReqContextClass;

const collection = (name: string) => mongoose.connection.db!.collection(name);

async function seedQuery(
  queryType: QueryType,
  createdAt: Date,
  withChunks = true,
): Promise<string> {
  const { id } = await createNewQuery({
    organization: org.id,
    datasource: "ds_1",
    language: "sql",
    query: "SELECT email FROM users",
    dependencies: [],
    running: false,
    queryType,
  });
  await collection("queries").updateOne(
    { id },
    { $set: { createdAt, hasChunkedResults: withChunks } },
  );
  if (withChunks) {
    await context.models.sqlResultChunks.createFromResults(id, [
      { email: "person@example.com" },
    ]);
  }
  return id;
}

const queryExists = async (id: string) =>
  !!(await collection("queries").findOne({ id }));
const chunkCount = (queryId: string) =>
  collection("sqlresultchunks").countDocuments({ queryId });

async function seedSavedQuery(dateLastRan: Date) {
  const savedQuery = await context.models.savedQueries.create({
    name: "Emails",
    sql: "SELECT email FROM users",
    datasourceId: "ds_1",
    dateLastRan,
    results: {
      results: [{ email: "person@example.com" }],
      sql: "SELECT email FROM users",
    },
    dataVizConfig: [],
  });
  return savedQuery;
}

describe("expireRetainedData", () => {
  beforeAll(async () => {
    await connectTestMongo();
    context = new ReqContextClass({
      org,
      auditUser: { type: "api_key", apiKey: "key_test" },
      role: "admin",
    });
    context.foreignRefs.datasource.set("ds_1", {
      id: "ds_1",
      projects: [],
    } as unknown as DataSourceInterface);
    await collection("organizations").insertMany([
      { id: org.id, settings: org.settings },
      { id: otherOrg.id, settings: otherOrg.settings },
    ]);
    await waitForIndexes();
  }, 60000);

  afterAll(disconnectTestMongo);

  beforeEach(() => {
    setFlags({});
    configSettingsMock.mockReturnValue({});
  });

  afterEach(async () => {
    await Promise.all(
      [
        "queries",
        "sqlresultchunks",
        "savedqueries",
        "audits",
        "analyticsexploration",
      ].map((c) => collection(c).deleteMany({})),
    );
  });

  it("deletes only expired product analytics queries and their rows", async () => {
    const oldExploration = await seedQuery(
      "productAnalyticsExploration",
      OLD(),
    );
    const oldAgent = await seedQuery("askDataAgentQuery", OLD());
    const recentExploration = await seedQuery(
      "productAnalyticsExploration",
      RECENT(),
    );
    const oldExperiment = await seedQuery("experimentMetric", OLD());

    await run();

    expect(await queryExists(oldExploration)).toBe(false);
    expect(await chunkCount(oldExploration)).toBe(0);
    expect(await queryExists(oldAgent)).toBe(false);
    expect(await chunkCount(oldAgent)).toBe(0);

    expect(await queryExists(recentExploration)).toBe(true);
    expect(await chunkCount(recentExploration)).toBe(1);
    expect(await queryExists(oldExperiment)).toBe(true);
    expect(await chunkCount(oldExperiment)).toBe(1);
  });

  it("deletes only expired explorations and reports the oldest one left", async () => {
    await collection("analyticsexploration").insertMany([
      { id: "ae_old", organization: org.id, dateCreated: OLD() },
      { id: "ae_old_2", organization: org.id, dateCreated: OLD() },
      { id: "ae_recent", organization: org.id, dateCreated: RECENT() },
    ]);

    const results = await run();

    const explorations = results.find((r) => r.name === "explorations");
    expect(explorations).toMatchObject({ outcome: "drained", deleted: 2 });
    // The recent one, 29 days old, is the oldest left
    expect(explorations?.oldestAgeDays).toBeCloseTo(29, 0);

    const ids = (await collection("analyticsexploration").find().toArray()).map(
      (d) => d.id,
    );
    expect(ids).toEqual(["ae_recent"]);
  });

  it("leaves every result of an org that has not opted in", async () => {
    await collection("analyticsexploration").insertMany([
      { id: "ae_opted_in", organization: org.id, dateCreated: OLD() },
      { id: "ae_other", organization: otherOrg.id, dateCreated: OLD() },
    ]);
    await collection("queries").insertOne({
      id: "qry_other",
      organization: otherOrg.id,
      datasource: "ds_1",
      queryType: "productAnalyticsExploration",
      status: "succeeded",
      createdAt: OLD(),
    });
    await collection("savedqueries").insertOne({
      id: "sq_other",
      organization: otherOrg.id,
      dateLastRan: OLD(),
      results: { results: [{ email: "person@example.com" }] },
    });

    await run();

    const ids = (await collection("analyticsexploration").find().toArray()).map(
      (d) => d.id,
    );
    expect(ids).toEqual(["ae_other"]);
    expect(await queryExists("qry_other")).toBe(true);
    const savedQuery = await collection("savedqueries").findOne({
      id: "sq_other",
    });
    expect(savedQuery?.results.results).toHaveLength(1);
    expect(savedQuery?.resultsExpiredAt).toBeUndefined();
  });

  it("follows a retention setting in config.yml over each org's stored one", async () => {
    await collection("analyticsexploration").insertMany([
      { id: "ae_opted_in", organization: org.id, dateCreated: OLD() },
      { id: "ae_other", organization: otherOrg.id, dateCreated: OLD() },
    ]);
    const remaining = async () =>
      (await collection("analyticsexploration").find().toArray()).map(
        (d) => d.id,
      );

    configSettingsMock.mockReturnValue({
      productAnalyticsResultRetentionEnabled: false,
    });
    await run();
    expect(await remaining()).toEqual(["ae_opted_in", "ae_other"]);

    configSettingsMock.mockReturnValue({
      productAnalyticsResultRetentionEnabled: true,
    });
    await run();
    expect(await remaining()).toEqual([]);
  });

  it("shows old results to an org that has not opted in", async () => {
    const otherContext = new ReqContextClass({
      org: otherOrg,
      auditUser: { type: "api_key", apiKey: "key_other" },
      role: "admin",
    });
    otherContext.foreignRefs.datasource.set("ds_1", {
      id: "ds_1",
      projects: [],
    } as unknown as DataSourceInterface);
    const savedQuery = await otherContext.models.savedQueries.create({
      name: "Emails",
      sql: "SELECT email FROM users",
      datasourceId: "ds_1",
      dateLastRan: OLD(),
      results: { results: [{ email: "person@example.com" }] },
      dataVizConfig: [],
    });
    const { id: queryId } = await createNewQuery({
      organization: otherOrg.id,
      datasource: "ds_1",
      language: "sql",
      query: "SELECT email FROM users",
      dependencies: [],
      running: false,
      queryType: "productAnalyticsExploration",
    });
    await collection("queries").updateOne(
      { id: queryId },
      { $set: { createdAt: OLD(), hasChunkedResults: true } },
    );
    await otherContext.models.sqlResultChunks.createFromResults(queryId, [
      { email: "person@example.com" },
    ]);

    const read = await otherContext.models.savedQueries.getById(savedQuery.id);
    expect(read?.results.results).toHaveLength(1);
    expect(read?.resultsExpiredAt).toBeUndefined();
    const [query] = await getQueriesByIds(otherContext, [queryId]);
    expect(query.rawResult).toHaveLength(1);
  });

  it("deletes nothing when the kill switch is off", async () => {
    setFlags({ "data-retention-job": false });
    await collection("analyticsexploration").insertOne({
      id: "ae_old",
      organization: org.id,
      dateCreated: OLD(),
    });
    const query = await seedQuery("productAnalyticsExploration", OLD());

    const results = await run();

    expect(results.every((r) => r.outcome === "disabled")).toBe(true);
    expect(await collection("analyticsexploration").countDocuments({})).toBe(1);
    expect(await queryExists(query)).toBe(true);
    expect(await chunkCount(query)).toBe(1);
  });

  it("stops a step at the remote batch cap", async () => {
    setFlags({ "data-retention-job-max-batches": 1 });
    const createdAt = OLD();
    await collection("queries").insertMany(
      Array.from({ length: BATCH_SIZE + 5 }, (_, i) => ({
        id: `qry_cap_${i}`,
        organization: org.id,
        datasource: "ds_1",
        queryType: "productAnalyticsExploration",
        status: "succeeded",
        createdAt,
      })),
    );

    const results = await run();

    expect(results.find((r) => r.name === "queries")?.outcome).toBe("capped");
    expect(await collection("queries").countDocuments({})).toBe(5);
  }, 30000);

  it("sweeps more than one batch in a run", async () => {
    const createdAt = OLD();
    const docs = Array.from({ length: BATCH_SIZE + 5 }, (_, i) => ({
      id: `qry_bulk_${i}`,
      organization: org.id,
      datasource: "ds_1",
      queryType: "productAnalyticsExploration",
      status: "succeeded",
      createdAt,
    }));
    await collection("queries").insertMany(docs);

    await run();

    expect(
      await collection("queries").countDocuments({
        queryType: "productAnalyticsExploration",
      }),
    ).toBe(0);
  }, 30000);

  it("empties old saved query results without an audit entry", async () => {
    const old = await seedSavedQuery(OLD());
    const recent = await seedSavedQuery(RECENT());
    const before = await collection("savedqueries").findOne({ id: old.id });
    const auditsBefore = await collection("audits").countDocuments({});

    await run();

    const cleared = await collection("savedqueries").findOne({ id: old.id });
    expect(cleared?.results.results).toEqual([]);
    expect(cleared?.resultsExpiredAt).toBeInstanceOf(Date);
    expect(cleared?.name).toBe(before?.name);
    expect(cleared?.sql).toBe(before?.sql);
    expect(cleared?.dataVizConfig).toEqual(before?.dataVizConfig);
    expect(cleared?.dateUpdated).toEqual(before?.dateUpdated);
    expect(await collection("audits").countDocuments({})).toBe(auditsBefore);

    const untouched = await collection("savedqueries").findOne({
      id: recent.id,
    });
    expect(untouched?.results.results).toHaveLength(1);
    expect(untouched?.resultsExpiredAt).toBeUndefined();

    // A cleared doc still passes the strict validator on the next update
    const reloaded = await context.models.savedQueries.getById(old.id);
    await context.models.savedQueries.update(reloaded!, {
      results: { results: [{ email: "x@example.com" }] },
      dateLastRan: new Date(),
      resultsExpiredAt: null,
    });
    const rerun = await collection("savedqueries").findOne({ id: old.id });
    expect(rerun?.resultsExpiredAt).toBeNull();
  });

  it("keeps saved query result rows out of audit entries", async () => {
    const savedQuery = await seedSavedQuery(RECENT());
    await context.models.savedQueries.update(savedQuery, { name: "Renamed" });

    const audits = await collection("audits")
      .find({ "entity.id": savedQuery.id })
      .toArray();
    expect(audits.map((a) => a.event).sort()).toEqual([
      "savedQuery.create",
      "savedQuery.update",
    ]);
    for (const audit of audits) {
      expect(audit.details).not.toContain("person@example.com");
    }
  });

  it("audits a results-only saved query update without the rows", async () => {
    const savedQuery = await seedSavedQuery(RECENT());
    await context.models.savedQueries.update(savedQuery, {
      results: { results: [{ email: "other@example.com" }] },
    });

    const updates = await collection("audits")
      .find({ "entity.id": savedQuery.id, event: "savedQuery.update" })
      .toArray();
    expect(updates).toHaveLength(1);
    expect(updates[0].details).not.toContain("other@example.com");
  });

  it("hides expired rows on read before the job has run", async () => {
    const oldQuery = await seedQuery("productAnalyticsExploration", OLD());
    const recentQuery = await seedQuery(
      "productAnalyticsExploration",
      RECENT(),
    );
    const oldExperiment = await seedQuery("experimentMetric", OLD());
    const savedQuery = await seedSavedQuery(OLD());

    const byId = Object.fromEntries(
      (
        await getQueriesByIds(context, [oldQuery, recentQuery, oldExperiment])
      ).map((q) => [q.id, q]),
    );
    expect(byId[oldQuery].rawResult).toBeUndefined();
    expect(byId[recentQuery].rawResult).toHaveLength(1);
    expect(byId[oldExperiment].rawResult).toHaveLength(1);

    const read = await context.models.savedQueries.getById(savedQuery.id);
    expect(read?.results.results).toEqual([]);
    expect(read?.resultsExpiredAt).toBeInstanceOf(Date);
  });

  it("drops stored rows when an expired saved query reruns with none", async () => {
    const savedQuery = await seedSavedQuery(OLD());

    // Equal to the masked read view, so a plain diff would skip writing it
    await context.models.savedQueries.updateById(savedQuery.id, {
      results: { results: [], sql: "SELECT email FROM users" },
      dateLastRan: new Date(),
      resultsExpiredAt: null,
    });

    const stored = await collection("savedqueries").findOne({
      id: savedQuery.id,
    });
    expect(stored?.results.results).toEqual([]);
    const read = await context.models.savedQueries.getById(savedQuery.id);
    expect(read?.results.results).toEqual([]);
  });

  it("keeps the expired marker when an expired saved query is edited without a run", async () => {
    const savedQuery = await seedSavedQuery(OLD());

    // What the modal sends on a plain save: the masked rows, the old date
    await context.models.savedQueries.updateById(savedQuery.id, {
      name: "Renamed",
      results: { results: [], sql: "SELECT email FROM users" },
    });

    const stored = await collection("savedqueries").findOne({
      id: savedQuery.id,
    });
    expect(stored?.results.results).toEqual([]);
    expect(stored?.resultsExpiredAt).toBeInstanceOf(Date);
    const read = await context.models.savedQueries.getById(savedQuery.id);
    expect(read?.resultsExpiredAt).toBeInstanceOf(Date);
  });

  it("leaves stored rows alone when a save over expired rows is rejected", async () => {
    const savedQuery = await seedSavedQuery(OLD());
    const readonlyContext = new ReqContextClass({
      org,
      auditUser: { type: "api_key", apiKey: "key_readonly" },
      role: "readonly",
    });
    readonlyContext.foreignRefs.datasource.set("ds_1", {
      id: "ds_1",
      projects: [],
    } as unknown as DataSourceInterface);

    await expect(
      readonlyContext.models.savedQueries.updateById(savedQuery.id, {
        results: { results: [], sql: "SELECT email FROM users" },
      }),
    ).rejects.toThrow();

    const stored = await collection("savedqueries").findOne({
      id: savedQuery.id,
    });
    expect(stored?.results.results).toHaveLength(1);
  });

  it("saves both of two overlapping runs of an expired saved query", async () => {
    const savedQuery = await seedSavedQuery(OLD());
    // Both runs read the expired doc before either finishes
    const [firstRead, secondRead] = await Promise.all([
      context.models.savedQueries.getById(savedQuery.id),
      context.models.savedQueries.getById(savedQuery.id),
    ]);
    const run = (read: typeof firstRead, n: number) =>
      context.models.savedQueries.update(read!, {
        results: { results: [{ n }], sql: "SELECT 1 AS n" },
        dateLastRan: new Date(),
        resultsExpiredAt: null,
      });

    await run(firstRead, 1);
    await run(secondRead, 2);

    const stored = await collection("savedqueries").findOne({
      id: savedQuery.id,
    });
    expect(stored?.results.results).toEqual([{ n: 2 }]);
    expect(stored?.resultsExpiredAt).toBeNull();
  });

  it("does not overwrite a newer run with a save based on the expired read", async () => {
    const savedQuery = await seedSavedQuery(OLD());
    const staleRead = await context.models.savedQueries.getById(savedQuery.id);
    const freshRows = { results: [{ n: 1 }], sql: "SELECT 1 AS n" };
    await collection("savedqueries").updateOne(
      { id: savedQuery.id },
      { $set: { results: freshRows, dateLastRan: new Date() } },
    );

    await expect(
      context.models.savedQueries.update(staleRead!, {
        name: "Renamed",
        results: staleRead!.results,
      }),
    ).rejects.toThrow();

    const stored = await collection("savedqueries").findOne({
      id: savedQuery.id,
    });
    expect(stored?.results).toEqual(freshRows);
    expect(stored?.resultsExpiredAt).toBeUndefined();
  });

  it("sweeps stored audit entries once, keeping its place between runs", async () => {
    await collection("audits").insertOne({
      id: "aud_legacy_once",
      organization: org.id,
      event: "savedQuery.update",
      entity: { object: "savedQuery", id: "sq_once" },
      details: JSON.stringify({
        post: { results: { results: [{ email: "person@example.com" }] } },
      }),
      dateCreated: OLD(),
    });
    const job = {
      attrs: { data: {} as RetentionJobData },
      save: jest.fn(),
    } as unknown as Job<RetentionJobData>;

    await run(job);

    expect(job.attrs.data.auditSweptOrgs).toEqual([org.id]);
    expect(job.attrs.data.auditSweep).toBeNull();
    expect(job.save).toHaveBeenCalled();
    const stored = await collection("audits").findOne({
      id: "aud_legacy_once",
    });
    expect(stored?.details).not.toContain("person@example.com");

    const second = await run(job);
    expect(second.map((r) => r.name)).not.toContain("savedQueryAudits");
  });

  it("cleans an org's stored audit entries only once it opts in", async () => {
    const legacyEntry = (id: string, organization: string) => ({
      id,
      organization,
      event: "savedQuery.update",
      entity: { object: "savedQuery", id: `sq_${id}` },
      details: JSON.stringify({
        post: { results: { results: [{ email: "person@example.com" }] } },
      }),
      dateCreated: OLD(),
    });
    await collection("audits").insertMany([
      legacyEntry("aud_opted_in", org.id),
      legacyEntry("aud_not_opted_in", otherOrg.id),
    ]);
    const job = {
      attrs: { data: {} as RetentionJobData },
      save: jest.fn(),
    } as unknown as Job<RetentionJobData>;
    const details = async (id: string) =>
      (await collection("audits").findOne({ id }))?.details;

    await run(job);

    expect(await details("aud_opted_in")).not.toContain("person@example.com");
    expect(await details("aud_not_opted_in")).toContain("person@example.com");

    await collection("organizations").updateOne(
      { id: otherOrg.id },
      { $set: { "settings.productAnalyticsResultRetentionEnabled": true } },
    );
    try {
      await run(job);
    } finally {
      await collection("organizations").updateOne(
        { id: otherOrg.id },
        { $set: { settings: {} } },
      );
    }

    expect(await details("aud_not_opted_in")).not.toContain(
      "person@example.com",
    );
    expect(job.attrs.data.auditSweptOrgs).toEqual([org.id, otherOrg.id]);
  });

  it("removes result rows from saved query audit entries stored before the change", async () => {
    const legacyDoc = {
      id: "sq_legacy",
      name: 'Has "results": in its name',
      results: { results: [{ email: "person@example.com" }] },
    };
    await collection("audits").insertMany([
      {
        id: "aud_legacy",
        organization: org.id,
        event: "savedQuery.update",
        entity: { object: "savedQuery", id: "sq_legacy" },
        details: JSON.stringify({
          pre: legacyDoc,
          post: legacyDoc,
          context: {},
        }),
        dateCreated: OLD(),
      },
      {
        id: "aud_other",
        organization: org.id,
        event: "experiment.update",
        entity: { object: "experiment", id: "exp_1" },
        details: JSON.stringify({ post: { results: [1] } }),
        dateCreated: OLD(),
      },
    ]);

    // Hidden on read before the job has run
    const [read] = await findAuditByEntity(org.id, "savedQuery", "sq_legacy");
    expect(read.details).not.toContain("person@example.com");

    await run();

    const stored = await collection("audits").findOne({ id: "aud_legacy" });
    expect(stored?.details).not.toContain("person@example.com");
    expect(JSON.parse(stored?.details).post.name).toBe(legacyDoc.name);
    const other = await collection("audits").findOne({ id: "aud_other" });
    expect(JSON.parse(other?.details).post.results).toEqual([1]);
  });
});

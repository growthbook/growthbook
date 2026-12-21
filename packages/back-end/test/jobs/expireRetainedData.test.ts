import mongoose from "mongoose";
import { OrganizationInterface } from "shared/types/organization";
import { DataSourceInterface } from "shared/types/datasource";
import { QueryType } from "shared/types/query";
import type { Job } from "agenda";
import { ReqContextClass } from "back-end/src/services/context";
import { createNewQuery } from "back-end/src/models/QueryModel";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import {
  AuditSweepCursor,
  dangerousScrubStoredSavedQueryAuditResults,
  findAuditByEntity,
} from "back-end/src/models/AuditModel";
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

  it("sweeps an org's stored audit entries only once", async () => {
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

  it("gives an org that opted out mid-sweep a full pass when it opts back in", async () => {
    const legacyEntry = (id: string, organization: string, date: Date) => ({
      id,
      organization,
      event: "savedQuery.update",
      entity: { object: "savedQuery", id: `sq_${id}` },
      details: JSON.stringify({
        post: { results: { results: [{ email: "person@example.com" }] } },
      }),
      dateCreated: date,
    });
    // A full batch for the opted-in org, so the first run leaves the pass
    // open with its cursor past the other org's older entry
    const recent = RECENT();
    await collection("audits").insertMany([
      legacyEntry("aud_rejoins", otherOrg.id, OLD()),
      ...Array.from({ length: BATCH_SIZE }, (_, i) =>
        legacyEntry(`aud_bulk_${i}`, org.id, recent),
      ),
    ]);
    const job = {
      attrs: {
        data: {
          auditSweep: { orgs: [org.id, otherOrg.id], cursor: null },
        } as RetentionJobData,
      },
      save: jest.fn(),
    } as unknown as Job<RetentionJobData>;
    setFlags({ "data-retention-job-max-batches": 1 });

    await run(job);

    await collection("organizations").updateOne(
      { id: otherOrg.id },
      { $set: { "settings.productAnalyticsResultRetentionEnabled": true } },
    );
    try {
      setFlags({});
      await run(job);
      await run(job);
    } finally {
      await collection("organizations").updateOne(
        { id: otherOrg.id },
        { $set: { settings: {} } },
      );
    }

    const rejoined = await collection("audits").findOne({ id: "aud_rejoins" });
    expect(rejoined?.details).not.toContain("person@example.com");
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

  it("pages the audit sweep without skipping entries that share a timestamp", async () => {
    const same = OLD();
    const entry = (id: string, organization: string, dateCreated: Date) => ({
      id,
      organization,
      event: "savedQuery.update",
      entity: { object: "savedQuery", id: `sq_${id}` },
      details: JSON.stringify({
        post: { results: { results: [{ email: "person@example.com" }] } },
      }),
      dateCreated,
    });
    await collection("audits").insertMany([
      entry("aud_tie_1", org.id, same),
      entry("aud_tie_2", org.id, same),
      entry("aud_tie_3", org.id, same),
      entry("aud_later", org.id, RECENT()),
      entry("aud_tie_other", otherOrg.id, same),
    ]);

    let cursor: AuditSweepCursor | null = null;
    let pages = 0;
    for (;;) {
      const res = await dangerousScrubStoredSavedQueryAuditResults(
        [org.id],
        2,
        cursor,
      );
      cursor = res.next;
      pages++;
      if (res.scanned < 2) break;
    }

    expect(pages).toBe(3);
    const details = async (id: string) =>
      (await collection("audits").findOne({ id }))?.details;
    for (const id of ["aud_tie_1", "aud_tie_2", "aud_tie_3", "aud_later"]) {
      expect(await details(id)).not.toContain("person@example.com");
    }
    expect(await details("aud_tie_other")).toContain("person@example.com");
  });
});

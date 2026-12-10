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
import { AIConversationModel } from "back-end/src/models/AIConversationModel";
import { loadOrInitConversation } from "back-end/src/enterprise/services/conversation-buffer";
import { getProductAnalyticsRetentionCutoff } from "back-end/src/util/productAnalyticsRetention";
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
  settings: {
    productAnalyticsResultRetentionEnabled: true,
    aiChatRetentionEnabled: true,
  },
};
// Has not opted in to retention
const otherOrg: OrganizationInterface = {
  ...org,
  id: "org_2",
  settings: {},
};
// One retention policy each
const resultsOnlyOrg: OrganizationInterface = {
  ...org,
  id: "org_results_only",
  settings: { productAnalyticsResultRetentionEnabled: true },
};
const aiChatOnlyOrg: OrganizationInterface = {
  ...org,
  id: "org_ai_chat_only",
  settings: { aiChatRetentionEnabled: true },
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

const runExplorationResult = (snapshotId: string) =>
  JSON.stringify({
    status: "success",
    summary: "Signups by country",
    snapshotId,
    rowCount: 1,
    config: { type: "metric", chartType: "bar" },
    resultCsv: "email\nperson@example.com",
    exploration: {
      id: "ae_1",
      status: "success",
      config: { type: "metric", chartType: "bar" },
      result: { rows: [{ dimensions: ["person@example.com"], values: [] }] },
    },
  });

const callApiResult = JSON.stringify({
  status: 200,
  body: {
    exploration: {
      status: "success",
      config: { type: "metric" },
      result: { rows: [{ dimensions: ["person@example.com"], values: [] }] },
    },
  },
});

const getSnapshotResult = JSON.stringify(
  "Snapshot snap_1:\nSummary: Signups\nConfig: {}\nResult data (CSV):\nemail\nperson@example.com",
);

function toolMessage(
  id: string,
  ts: Date,
  toolName: string,
  result: string,
): Record<string, unknown> {
  return {
    role: "tool",
    id,
    ts: ts.getTime(),
    content: [{ type: "tool-result", toolCallId: id, toolName, result }],
  };
}

async function seedConversation(
  id: string,
  messages: Record<string, unknown>[],
  extra: Record<string, unknown> = {},
) {
  const dateUpdated = new Date(Date.now() - 20 * DAY_MS);
  await collection("aiconversations").insertOne({
    id,
    organization: org.id,
    userId: context.userId,
    agentType: "product-analytics",
    title: "Chat",
    messages,
    isStreaming: false,
    lastStreamedAt: new Date(0),
    lastAccessedAt: dateUpdated,
    messageCount: messages.length,
    preview: "",
    dateCreated: new Date(Date.now() - 40 * DAY_MS),
    dateUpdated,
    ...extra,
  });
}

function assistantMessage(
  id: string,
  ts: Date,
  content: unknown,
): Record<string, unknown> {
  return { role: "assistant", id, ts: ts.getTime(), content };
}

const storedMessage = async (conversationId: string, messageId: string) => {
  const doc = await collection("aiconversations").findOne({
    id: conversationId,
  });
  return doc?.messages.find((m: { id: string }) => m.id === messageId);
};

const storedResults = async (id: string): Promise<string[]> => {
  const doc = await collection("aiconversations").findOne({ id });
  return (doc?.messages ?? []).flatMap(
    (m: { role: string; content: { result: string }[] }) =>
      m.role === "tool" ? m.content.map((p) => p.result) : [],
  );
};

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
        "aiconversations",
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

  it("removes result rows from old chat tool results, keeping the config", async () => {
    await seedConversation("conv_old", [
      toolMessage(
        "m1",
        OLD(),
        "runExploration",
        runExplorationResult("snap_1"),
      ),
      toolMessage("m2", OLD(), "callApi", callApiResult),
      toolMessage("m3", OLD(), "getSnapshot", getSnapshotResult),
      toolMessage(
        "m4",
        RECENT(),
        "runExploration",
        runExplorationResult("snap_2"),
      ),
      assistantMessage("a1", OLD(), "Top buyer: person@example.com"),
      assistantMessage("a2", OLD(), [
        { type: "text", text: "Checking person@example.com" },
        {
          type: "tool-call",
          toolCallId: "m1",
          toolName: "runExploration",
          args: {},
        },
        { type: "text", text: "Found person@example.com" },
      ]),
      assistantMessage("a3", RECENT(), "Top buyer: person@example.com"),
    ]);
    const before = await collection("aiconversations").findOne({
      id: "conv_old",
    });

    const results = await run();

    expect(
      results.find((r) => r.name === "aiConversationResults"),
    ).toMatchObject({
      outcome: "drained",
      deleted: 3,
      counts: { toolResults: 3, replies: 0 },
    });
    expect(
      results.find((r) => r.name === "aiConversationReplies"),
    ).toMatchObject({
      outcome: "drained",
      deleted: 2,
      counts: { toolResults: 0, replies: 2 },
    });
    const [exploration, api, snapshot, recent] =
      await storedResults("conv_old");
    for (const result of [exploration, api, snapshot]) {
      expect(result).not.toContain("person@example.com");
    }
    const parsed = JSON.parse(exploration);
    expect(parsed).toMatchObject({
      resultsExpired: true,
      resultCsv: null,
      summary: "Signups by country",
      snapshotId: "snap_1",
      config: { type: "metric", chartType: "bar" },
      exploration: { id: "ae_1", result: { rows: [] } },
    });
    expect(JSON.parse(api).body.resultsExpired).toBe(true);
    expect(JSON.parse(snapshot)).toContain("Summary: Signups");
    expect(recent).toContain("person@example.com");

    const reply = await storedMessage("conv_old", "a1");
    expect(reply.contentExpired).toBe(true);
    expect(JSON.stringify(reply.content)).not.toContain("person@example.com");
    // Tool calls stay, so the chart's tool result still pairs with its call
    const withCall = await storedMessage("conv_old", "a2");
    expect(withCall.contentExpired).toBe(true);
    expect(withCall.content.map((p: { type: string }) => p.type)).toEqual([
      "text",
      "tool-call",
    ]);
    expect(JSON.stringify(withCall.content)).not.toContain(
      "person@example.com",
    );
    const recentReply = await storedMessage("conv_old", "a3");
    expect(recentReply.content).toContain("person@example.com");
    expect(recentReply.contentExpired).toBeUndefined();

    const after = await collection("aiconversations").findOne({
      id: "conv_old",
    });
    expect(after?.dateUpdated).toEqual(before?.dateUpdated);
    expect(after?.toolResultsExpiredThrough).toBeInstanceOf(Date);
  });

  it("sweeps a chat again only once it has been written to", async () => {
    // Yesterday's run recorded its cutoff
    const swept = new Date(Date.now() - 31 * DAY_MS);
    const idleSince = new Date(Date.now() - 32 * DAY_MS);
    // A turn was saved since: its tool results are now past the cutoff
    await seedConversation(
      "conv_active",
      [toolMessage("m1", OLD(), "runExploration", runExplorationResult("s"))],
      { toolResultsExpiredThrough: swept },
    );
    // Untouched since the sweep, so nothing new can have expired. Its row is
    // left in only to show the scrub does not load it again. (A real run
    // deletes it first as inactive, so call the scrub on its own.)
    await seedConversation(
      "conv_idle",
      [
        toolMessage(
          "m1",
          idleSince,
          "runExploration",
          runExplorationResult("s"),
        ),
      ],
      { toolResultsExpiredThrough: swept, dateUpdated: idleSince },
    );

    const res = await AIConversationModel.dangerousScrubExpiredForOrgs(
      "results",
      [org.id],
      getProductAnalyticsRetentionCutoff(),
      100,
    );

    expect(res).toMatchObject({ seen: 1, scrubbed: 1 });
    expect((await storedResults("conv_active"))[0]).not.toContain(
      "person@example.com",
    );
    expect((await storedResults("conv_idle"))[0]).toContain(
      "person@example.com",
    );
  });

  it("hides old chat result rows on read before the job has run", async () => {
    await seedConversation("conv_read", [
      toolMessage("m1", OLD(), "runExploration", runExplorationResult("s1")),
      toolMessage("m2", RECENT(), "runExploration", runExplorationResult("s2")),
      assistantMessage("a1", OLD(), "Top buyer: person@example.com"),
    ]);

    const read = await context.models.aiConversations.getById("conv_read");
    const [old, recent] = (read?.messages ?? []).flatMap((m) =>
      m.role === "tool" ? m.content.map((p) => p.result) : [],
    );
    expect(old).not.toContain("person@example.com");
    expect(JSON.parse(old).resultsExpired).toBe(true);
    expect(recent).toContain("person@example.com");
    const reply = read?.messages.find((m) => m.id === "a1");
    expect(reply).toMatchObject({ role: "assistant", contentExpired: true });
    expect(JSON.stringify(reply)).not.toContain("person@example.com");
    expect((await storedResults("conv_read"))[0]).toContain(
      "person@example.com",
    );
  });
  it("leaves chats alone in an org that has not opted in", async () => {
    const otherContext = new ReqContextClass({
      org: otherOrg,
      auditUser: { type: "api_key", apiKey: "key_other" },
      role: "admin",
    });
    await seedConversation(
      "conv_other",
      [
        toolMessage("m1", OLD(), "runExploration", runExplorationResult("s1")),
        assistantMessage("a1", OLD(), "Top buyer: person@example.com"),
      ],
      { organization: otherOrg.id, userId: otherContext.userId },
    );
    await seedConversation(
      "conv_other_inactive",
      [assistantMessage("a1", OLD(), "Top buyer: person@example.com")],
      {
        organization: otherOrg.id,
        userId: otherContext.userId,
        dateUpdated: OLD(),
      },
    );

    const results = await run();

    expect(
      results.find((r) => r.name === "inactiveAiConversations"),
    ).toMatchObject({ deleted: 0 });
    expect(
      await otherContext.models.aiConversations.getById("conv_other_inactive"),
    ).toMatchObject({ id: "conv_other_inactive" });

    for (const step of ["aiConversationResults", "aiConversationReplies"]) {
      expect(results.find((r) => r.name === step)).toMatchObject({
        deleted: 0,
      });
    }
    const stored = await collection("aiconversations").findOne({
      id: "conv_other",
    });
    expect(stored?.toolResultsExpiredThrough).toBeUndefined();
    expect(JSON.stringify(stored?.messages)).toContain("person@example.com");

    const read =
      await otherContext.models.aiConversations.getById("conv_other");
    const [result, reply] = read?.messages ?? [];
    expect(result).toMatchObject({ role: "tool" });
    expect(JSON.stringify(result)).toContain("person@example.com");
    expect(reply).toMatchObject({
      role: "assistant",
      content: "Top buyer: person@example.com",
    });
    expect(reply).not.toHaveProperty("contentExpired");
  });
  it("deletes chats with no activity for 30 days, keeping active ones", async () => {
    await seedConversation(
      "conv_inactive",
      [assistantMessage("a1", OLD(), "Top buyer: person@example.com")],
      { dateUpdated: OLD() },
    );
    // Old messages, but used since: scrubbed, not deleted
    await seedConversation("conv_in_use", [
      assistantMessage("a1", OLD(), "Top buyer: person@example.com"),
    ]);

    const results = await run();

    expect(
      results.find((r) => r.name === "inactiveAiConversations"),
    ).toMatchObject({
      outcome: "drained",
      deleted: 1,
    });
    expect(
      await collection("aiconversations").findOne({ id: "conv_inactive" }),
    ).toBeNull();
    const inUse = await storedMessage("conv_in_use", "a1");
    expect(inUse.contentExpired).toBe(true);
  });

  it("reads an inactive chat as deleted before the job runs, and reuses its id", async () => {
    await seedConversation(
      "conv_stale",
      [assistantMessage("a1", OLD(), "Top buyer: person@example.com")],
      { dateUpdated: OLD() },
    );
    await seedConversation("conv_live", [
      assistantMessage("a1", RECENT(), "Hello"),
    ]);

    expect(await context.models.aiConversations.getById("conv_stale")).toBe(
      null,
    );
    const listed = await context.models.aiConversations.listByUser();
    expect(listed.map((c) => c.id)).toEqual(["conv_live"]);

    // A message sent to the open, now hidden chat starts a fresh one
    const buffer = await loadOrInitConversation(
      context.models.aiConversations,
      "conv_stale",
      context.userId,
      "product-analytics",
    );
    expect(buffer.getMessages()).toEqual([]);
    const fresh = await collection("aiconversations").findOne({
      id: "conv_stale",
    });
    expect(JSON.stringify(fresh)).not.toContain("person@example.com");
  });

  it("does not count rating a reply as chat activity", async () => {
    await seedConversation("conv_rated", [
      assistantMessage("a1", RECENT(), "Hello"),
    ]);
    const before = await collection("aiconversations").findOne({
      id: "conv_rated",
    });

    await context.models.aiConversations.updateById("conv_rated", {
      feedback: [
        {
          messageId: "a1",
          rating: "positive",
          comment: "",
          userId: context.userId,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });

    const after = await collection("aiconversations").findOne({
      id: "conv_rated",
    });
    expect(after?.feedback).toHaveLength(1);
    expect(after?.dateUpdated).toEqual(before?.dateUpdated);
  });
  describe("with one retention policy", () => {
    beforeAll(async () => {
      await collection("organizations").insertMany([
        { id: resultsOnlyOrg.id, settings: resultsOnlyOrg.settings },
        { id: aiChatOnlyOrg.id, settings: aiChatOnlyOrg.settings },
      ]);
    });
    afterAll(async () => {
      await collection("organizations").deleteMany({
        id: { $in: [resultsOnlyOrg.id, aiChatOnlyOrg.id] },
      });
    });

    const contextFor = (o: OrganizationInterface) =>
      new ReqContextClass({
        org: o,
        auditUser: { type: "api_key", apiKey: `key_${o.id}` },
        role: "admin",
      });

    // An inactive chat, and a chat in use with old rows and an old reply
    async function seedChats(o: OrganizationInterface, userId: string) {
      await seedConversation(
        `${o.id}_inactive`,
        [assistantMessage("a1", OLD(), "Top buyer: person@example.com")],
        { organization: o.id, userId, dateUpdated: OLD() },
      );
      await seedConversation(
        `${o.id}_in_use`,
        [
          toolMessage("m1", OLD(), "runExploration", runExplorationResult("s")),
          assistantMessage("a1", OLD(), "Top buyer: person@example.com"),
        ],
        { organization: o.id, userId },
      );
    }

    const inUseParts = (messages: { role: string }[] | undefined) => {
      const [result, reply] = messages ?? [];
      return { result: JSON.stringify(result), reply: JSON.stringify(reply) };
    };

    it("under the AI chat policy only, deletes inactive chats and old replies but keeps rows", async () => {
      const ctx = contextFor(aiChatOnlyOrg);
      await seedChats(aiChatOnlyOrg, ctx.userId);

      // Read before the job runs
      expect(
        await ctx.models.aiConversations.getById(
          `${aiChatOnlyOrg.id}_inactive`,
        ),
      ).toBe(null);
      const read = inUseParts(
        (await ctx.models.aiConversations.getById(`${aiChatOnlyOrg.id}_in_use`))
          ?.messages,
      );
      expect(read.result).toContain("person@example.com");
      expect(read.reply).not.toContain("person@example.com");

      const results = await run();

      expect(
        results.find((r) => r.name === "inactiveAiConversations"),
      ).toMatchObject({ orgs: 2, deleted: 1 });
      expect(
        results.find((r) => r.name === "aiConversationResults"),
      ).toMatchObject({ deleted: 0 });
      expect(
        await collection("aiconversations").findOne({
          id: `${aiChatOnlyOrg.id}_inactive`,
        }),
      ).toBeNull();
      const stored = await collection("aiconversations").findOne({
        id: `${aiChatOnlyOrg.id}_in_use`,
      });
      const after = inUseParts(stored?.messages);
      expect(after.result).toContain("person@example.com");
      expect(after.reply).not.toContain("person@example.com");
    });

    it("under the product analytics policy only, removes rows but keeps replies and inactive chats", async () => {
      const ctx = contextFor(resultsOnlyOrg);
      await seedChats(resultsOnlyOrg, ctx.userId);

      // Read before the job runs
      expect(
        await ctx.models.aiConversations.getById(
          `${resultsOnlyOrg.id}_inactive`,
        ),
      ).toMatchObject({ id: `${resultsOnlyOrg.id}_inactive` });
      const read = inUseParts(
        (
          await ctx.models.aiConversations.getById(
            `${resultsOnlyOrg.id}_in_use`,
          )
        )?.messages,
      );
      expect(read.result).not.toContain("person@example.com");
      expect(read.reply).toContain("person@example.com");

      const results = await run();

      expect(
        results.find((r) => r.name === "inactiveAiConversations"),
      ).toMatchObject({ deleted: 0 });
      expect(
        await collection("aiconversations").findOne({
          id: `${resultsOnlyOrg.id}_inactive`,
        }),
      ).not.toBeNull();
      const stored = await collection("aiconversations").findOne({
        id: `${resultsOnlyOrg.id}_in_use`,
      });
      const after = inUseParts(stored?.messages);
      expect(after.result).not.toContain("person@example.com");
      expect(after.reply).toContain("person@example.com");
    });

    it("scrubs rows in chats an AI chat sweep already marked, once the other policy is on", async () => {
      const ctx = contextFor(aiChatOnlyOrg);
      await seedChats(aiChatOnlyOrg, ctx.userId);
      await run();
      await collection("organizations").updateOne(
        { id: aiChatOnlyOrg.id },
        { $set: { "settings.productAnalyticsResultRetentionEnabled": true } },
      );

      try {
        await run();
      } finally {
        await collection("organizations").updateOne(
          { id: aiChatOnlyOrg.id },
          { $unset: { "settings.productAnalyticsResultRetentionEnabled": "" } },
        );
      }

      const stored = await collection("aiconversations").findOne({
        id: `${aiChatOnlyOrg.id}_in_use`,
      });
      expect(JSON.stringify(stored?.messages)).not.toContain(
        "person@example.com",
      );
    });
  });

  it("lets config.yml turn the AI chat policy on for every org", async () => {
    configSettingsMock.mockReturnValue({ aiChatRetentionEnabled: true });
    await seedConversation(
      "conv_other_inactive",
      [assistantMessage("a1", OLD(), "Top buyer: person@example.com")],
      { organization: otherOrg.id, dateUpdated: OLD() },
    );

    const results = await run();

    expect(
      results.find((r) => r.name === "inactiveAiConversations"),
    ).toMatchObject({ deleted: 1 });
    expect(
      await collection("aiconversations").findOne({
        id: "conv_other_inactive",
      }),
    ).toBeNull();
  });

  it("lets config.yml turn the AI chat policy off for every org", async () => {
    configSettingsMock.mockReturnValue({ aiChatRetentionEnabled: false });
    await seedConversation(
      "conv_inactive_kept",
      [assistantMessage("a1", OLD(), "Top buyer: person@example.com")],
      { dateUpdated: OLD() },
    );

    const results = await run();

    expect(
      results.find((r) => r.name === "inactiveAiConversations"),
    ).toMatchObject({ orgs: 0, deleted: 0 });
    expect(
      await collection("aiconversations").findOne({ id: "conv_inactive_kept" }),
    ).not.toBeNull();
  });
  it("removes column values, raw-table rows and preview rows from old chat results", async () => {
    const columnValues = JSON.stringify(
      JSON.stringify({ values: { email: ["person@example.com"] } }),
    );
    const rawTable = JSON.stringify({
      status: "success",
      snapshotId: "snap_raw",
      config: { type: "sql", chartType: "rawTable" },
      exploration: {
        status: "success",
        result: { rows: [], rawRows: [{ email: "person@example.com" }] },
      },
    });
    const preview = JSON.stringify({
      status: 200,
      body: { rows: [{ email: "person@example.com" }] },
    });
    await seedConversation("conv_shapes", [
      toolMessage("m1", OLD(), "getColumnValues", columnValues),
      toolMessage("m2", OLD(), "runExploration", rawTable),
      toolMessage("m3", OLD(), "callApi", preview),
    ]);

    // Hidden on read before the job runs
    const read = await context.models.aiConversations.getById("conv_shapes");
    expect(JSON.stringify(read?.messages)).not.toContain("person@example.com");

    await run();

    const [values, raw, api] = await storedResults("conv_shapes");
    for (const result of [values, raw, api]) {
      expect(result).not.toContain("person@example.com");
    }
    // Still encoded twice, as the tool stores it
    expect(JSON.parse(JSON.parse(values))).toMatchObject({
      values: { email: [] },
      resultsExpired: true,
    });
    expect(JSON.parse(raw)).toMatchObject({
      resultsExpired: true,
      config: { chartType: "rawTable" },
    });
    expect(JSON.parse(api).body.resultsExpired).toBe(true);
  });

  it("skips malformed chat messages without failing the read or the sweep", async () => {
    await seedConversation("conv_bad", [
      null,
      { role: "tool", id: "m0", ts: OLD().getTime(), content: "oops" },
      { role: "assistant", id: "a0", ts: OLD().getTime(), content: [null] },
      toolMessage("m1", OLD(), "runExploration", runExplorationResult("s1")),
    ] as unknown as Record<string, unknown>[]);

    await expect(
      context.models.aiConversations.getById("conv_bad"),
    ).resolves.toMatchObject({ id: "conv_bad" });

    const results = await run();

    expect(
      results.find((r) => r.name === "aiConversationResults")?.outcome,
    ).toBe("drained");
    const stored = await collection("aiconversations").findOne({
      id: "conv_bad",
    });
    expect(JSON.stringify(stored?.messages)).not.toContain(
      "person@example.com",
    );
  });
});

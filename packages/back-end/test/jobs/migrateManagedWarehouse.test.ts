import type Agenda from "agenda";
import { SDKAttributeSchema } from "shared/types/organization";
import { GrowthbookClickhouseSettings } from "shared/types/datasource";
import {
  buildManagedWarehouseExposureQueries,
  getManagedWarehouseUserIdTypeSettings,
} from "shared/util";
import { getCollection } from "back-end/src/util/mongo.util";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { syncManagedWarehouseIdentifiers } from "back-end/src/services/clickhouse";
import addMigrateManagedWarehouseJob, {
  getManagedWarehouseMigrationSummary,
  migrateManagedWarehouse,
  setManagedWarehouseDesiredMigrationVersion,
} from "back-end/src/jobs/migrateManagedWarehouse";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

jest.mock("back-end/src/services/organizations", () => {
  const actual = jest.requireActual("back-end/src/services/organizations");
  return {
    ...actual,
    getContextForAgendaJobByOrgId: jest.fn(
      actual.getContextForAgendaJobByOrgId,
    ),
  };
});
const getContext = jest.mocked(getContextForAgendaJobByOrgId);

const ORG = "org_1";
const hash = (property: string) => ({
  property,
  datatype: "string" as const,
  hashAttribute: true,
});

async function setAttributeSchema(attributeSchema: SDKAttributeSchema) {
  await getCollection("organizations").updateOne(
    { id: ORG },
    { $set: { "settings.attributeSchema": attributeSchema } },
  );
}

// A warehouse from before schema-derived identifiers, asked to migrate
async function addLegacyWarehouse(attributeSchema: SDKAttributeSchema) {
  await getCollection("organizations").insertOne({
    id: ORG,
    name: "Org",
    ownerEmail: "",
    url: "",
    dateCreated: new Date(),
    members: [],
    invites: [],
    settings: { attributeSchema },
  });
  await getCollection("datasources").insertOne({
    id: "ds_1",
    organization: ORG,
    name: "Managed Warehouse",
    type: "growthbook_clickhouse",
    params: "",
    settings: {
      useJsonColumns: true,
      desiredMigrationVersion: 1,
      userIdTypes: getManagedWarehouseUserIdTypeSettings(attributeSchema),
      queries: {
        exposure: buildManagedWarehouseExposureQueries(attributeSchema),
      },
    },
    dateCreated: new Date(),
    dateUpdated: new Date(),
  });
}

async function getSettings(): Promise<GrowthbookClickhouseSettings> {
  const doc = await getCollection("datasources").findOne({ organization: ORG });
  return doc?.settings;
}

const identifiers = async () =>
  (await getSettings()).userIdTypes?.map((u) => u.userIdType);

// Runs the registered sweep and returns the organizations it queued
async function sweep(): Promise<string[]> {
  const handlers: Record<string, () => Promise<void>> = {};
  const queued: string[] = [];
  await addMigrateManagedWarehouseJob({
    define: (name: string, ...rest: unknown[]) => {
      handlers[name] = rest[rest.length - 1] as () => Promise<void>;
    },
    create: (name: string, data: { organization?: string }) => {
      if (name === "migrateManagedWarehouse" && data.organization) {
        queued.push(data.organization);
      }
      return {
        unique: () => undefined,
        schedule: () => undefined,
        repeatEvery: () => undefined,
        save: async () => undefined,
      };
    },
  } as unknown as Agenda);
  await handlers.sweepManagedWarehouseMigrations();
  return queued;
}

beforeAll(connectTestMongo);
afterAll(disconnectTestMongo);
beforeEach(async () => {
  await getCollection("organizations").deleteMany({});
  await getCollection("datasources").deleteMany({});
});

describe("migrateManagedWarehouse v1", () => {
  it("derives identifiers from the schema and keeps unmapped built-ins", async () => {
    await addLegacyWarehouse([hash("id"), hash("user_id")]);

    await migrateManagedWarehouse(ORG);

    expect(await getSettings()).toMatchObject({
      appliedMigrationVersion: 1,
      identifiersFromAttributes: true,
      migratedIdentifiers: ["device_id"],
    });
    expect(await identifiers()).toEqual(["user_id", "id", "device_id"]);
  });

  it("migrates a warehouse whose identifiers stay the same", async () => {
    await addLegacyWarehouse([hash("user_id"), hash("device_id")]);

    await migrateManagedWarehouse(ORG);

    expect(await getSettings()).toMatchObject({
      appliedMigrationVersion: 1,
      identifiersFromAttributes: true,
    });
    expect(await identifiers()).toEqual(["user_id", "device_id"]);
  });

  it("leaves the warehouse as it was when the new identifiers can't be saved", async () => {
    // `id` would become an identifier next to `ID`; names are case-insensitive
    await addLegacyWarehouse([hash("id"), hash("ID")]);
    const before = await getSettings();

    await migrateManagedWarehouse(ORG);

    expect(await getSettings()).toEqual(before);
    // Attribute changes still sync
    await setAttributeSchema([hash("id"), hash("ID"), hash("company")]);
    await syncManagedWarehouseIdentifiers(await getContext(ORG));
    expect(await identifiers()).toEqual([
      "user_id",
      "device_id",
      "ID",
      "company",
    ]);
  });

  it("backs off a failing migration until it's requested again", async () => {
    await addLegacyWarehouse([hash("id"), hash("ID")]);
    expect(await sweep()).toEqual([ORG]);

    await migrateManagedWarehouse(ORG);
    await migrateManagedWarehouse(ORG);

    expect(await sweep()).toEqual([]);
    const summary = await getManagedWarehouseMigrationSummary();
    expect(summary).toMatchObject({ pending: 1, failing: 1 });
    expect(summary.failures).toEqual([
      {
        organization: ORG,
        attempts: 2,
        error: expect.stringContaining("already exists"),
        retryAt: expect.any(Date),
      },
    ]);
    // The second failure waits two minutes
    expect(summary.failures[0].retryAt.getTime()).toBeGreaterThan(
      Date.now() + 60 * 1000,
    );

    await setManagedWarehouseDesiredMigrationVersion([ORG], 1);
    expect(await sweep()).toEqual([ORG]);
    expect((await getManagedWarehouseMigrationSummary()).failing).toBe(0);
  });

  it("keeps a built-in whose hash attribute is archived mid-migration", async () => {
    await addLegacyWarehouse([hash("id"), hash("user_id")]);
    getContext.mockImplementationOnce(async (orgId) => {
      const context = await jest
        .requireActual("back-end/src/services/organizations")
        .getContextForAgendaJobByOrgId(orgId);
      await setAttributeSchema([
        hash("id"),
        { ...hash("user_id"), archived: true },
      ]);
      return context;
    });

    await migrateManagedWarehouse(ORG);
    // The sweep's retry
    await migrateManagedWarehouse(ORG);

    expect((await getSettings()).appliedMigrationVersion).toBe(1);
    expect(await identifiers()).toEqual(["id", "user_id", "device_id"]);
    expect((await getManagedWarehouseMigrationSummary()).failing).toBe(0);
  });
});

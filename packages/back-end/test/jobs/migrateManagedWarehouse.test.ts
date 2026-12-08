import { SDKAttributeSchema } from "shared/types/organization";
import { GrowthbookClickhouseSettings } from "shared/types/datasource";
import {
  buildManagedWarehouseExposureQueries,
  getManagedWarehouseUserIdTypeSettings,
} from "shared/util";
import { getCollection } from "back-end/src/util/mongo.util";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { syncManagedWarehouseIdentifiers } from "back-end/src/services/clickhouse";
import { migrateManagedWarehouse } from "back-end/src/jobs/migrateManagedWarehouse";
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
  });
});

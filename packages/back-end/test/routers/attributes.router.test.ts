import express, { ErrorRequestHandler } from "express";
import request from "supertest";
import { SDKAttribute } from "shared/types/organization";
import { AttributeRouter } from "back-end/src/routers/attributes/attributes.router";
import { getContextFromReq } from "back-end/src/services/organizations";
import { BadRequestError } from "back-end/src/util/errors";
import { getCollection } from "back-end/src/util/mongo.util";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

jest.mock("back-end/src/services/organizations", () => ({
  getContextFromReq: jest.fn(),
}));

const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  res.status(err.status ?? 500).json({ message: err.message });
};
const app = express()
  .use(express.json())
  .use((req, _res, next) => {
    Object.assign(req, { audit: jest.fn() });
    next();
  })
  .use("/attribute", AttributeRouter)
  .use(errorHandler);

beforeAll(connectTestMongo);
afterAll(disconnectTestMongo);

async function setStored(attributeSchema: SDKAttribute[]) {
  await getCollection("organizations").insertOne({
    id: "org1",
    settings: { attributeSchema },
  });
  jest.mocked(getContextFromReq).mockReturnValue({
    org: { id: "org1", settings: { attributeSchema } },
    permissions: {
      canCreateAttribute: () => true,
      canUpdateAttribute: () => true,
    },
    models: {
      customFields: {
        getCustomFieldsBySectionAndProject: async () => [],
      },
      eventForwarderConfigs: { getAll: async () => [] },
    },
    throwBadRequestError: (message: string) => {
      throw new BadRequestError(message);
    },
  } as unknown as ReturnType<typeof getContextFromReq>);
}

async function getStored() {
  const org = await getCollection("organizations").findOne({ id: "org1" });
  return org?.settings.attributeSchema;
}

afterEach(async () => {
  await getCollection("organizations").deleteMany({});
});

describe("identifier data types on the internal attribute routes", () => {
  it("refuses to create a boolean identifier", async () => {
    await setStored([]);

    const res = await request(app).post("/attribute").send({
      property: "beta",
      datatype: "boolean",
      projects: [],
      hashAttribute: true,
    });

    expect(res.status).toBe(400);
    expect(res.body.message).toContain("can't be an identifier");
    expect(await getStored()).toEqual([]);
  });

  it.each<[string, SDKAttribute, Partial<SDKAttribute>]>([
    [
      "making a boolean an identifier",
      { property: "beta", datatype: "boolean" },
      { datatype: "boolean", hashAttribute: true },
    ],
    [
      "making an identifier a boolean",
      { property: "beta", datatype: "string", hashAttribute: true },
      { datatype: "boolean" },
    ],
  ])("refuses %s", async (_, stored, body) => {
    await setStored([stored]);

    const res = await request(app)
      .put("/attribute")
      .send({ property: "beta", ...body });

    expect(res.status).toBe(400);
    expect(res.body.message).toContain("can't be an identifier");
    expect(await getStored()).toEqual([stored]);
  });

  it.each([
    [
      "an edit that resends every field",
      { description: "new" },
      { description: "new" },
    ],
    [
      "a rename",
      { property: "beta2", previousName: "beta" },
      { property: "beta2" },
    ],
    ["a repair", { hashAttribute: false }, { hashAttribute: false }],
  ])("allows %s on a stored invalid identifier", async (_, body, expected) => {
    const stored: SDKAttribute = {
      property: "beta",
      datatype: "boolean",
      hashAttribute: true,
    };
    await setStored([stored]);

    const res = await request(app)
      .put("/attribute")
      .send({ ...stored, ...body });

    expect(res.status).toBe(200);
    expect(await getStored()).toMatchObject([expected]);
  });

  it("keeps an invalid identifier editable on the identifier route", async () => {
    const stored: SDKAttribute = {
      property: "plan",
      datatype: "enum",
      enum: "free,pro",
      hashAttribute: true,
    };
    await setStored([stored]);

    const res = await request(app).put("/attribute/identifier").send({
      property: "plan",
      datatype: "enum",
      description: "new",
      projects: [],
      datasources: [],
    });

    expect(res.status).toBe(200);
    expect(await getStored()).toMatchObject([
      { ...stored, description: "new" },
    ]);
  });

  it("refuses to convert a boolean into an identifier without changing its data type", async () => {
    const stored: SDKAttribute = { property: "beta", datatype: "boolean" };
    await setStored([stored]);

    const res = await request(app).put("/attribute/identifier").send({
      property: "beta",
      datatype: "boolean",
      projects: [],
      datasources: [],
    });

    expect(res.status).toBe(400);
    expect(res.body.message).toContain("can't be an identifier");
    expect(await getStored()).toEqual([stored]);
  });

  it("converts a stored boolean into a string identifier", async () => {
    await setStored([{ property: "beta", datatype: "boolean" }]);

    const res = await request(app).put("/attribute/identifier").send({
      property: "beta",
      datatype: "string",
      projects: [],
      datasources: [],
    });

    expect(res.status).toBe(200);
    expect(await getStored()).toMatchObject([
      { property: "beta", datatype: "string", hashAttribute: true },
    ]);
  });
});

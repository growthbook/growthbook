import request from "supertest";
import { SDKAttribute } from "shared/types/organization";
import { updateOrganization } from "back-end/src/models/OrganizationModel";
import { orgHasPremiumFeature } from "back-end/src/enterprise";
import { setupApp } from "./api.setup";

jest.mock("back-end/src/models/OrganizationModel", () => ({
  updateOrganization: jest.fn(),
}));
jest.mock("back-end/src/enterprise", () => ({
  orgHasPremiumFeature: jest.fn(),
}));

describe("attributes API", () => {
  const { app, auditMock, setReqContext } = setupApp();
  const orgHasPremiumFeatureMock = orgHasPremiumFeature as jest.MockedFunction<
    typeof orgHasPremiumFeature
  >;

  beforeEach(() => {
    orgHasPremiumFeatureMock.mockReturnValue(true);
  });

  afterEach(async () => {
    jest.clearAllMocks();
  });

  it("can list all attributes", async () => {
    setReqContext({
      org: {
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "string[]",
              projects: ["bla"],
            },
            {
              property: "attr2",
              datatype: "string",
            },
          ],
        },
      },
      permissions: {
        canReadMultiProjectResource: () => true,
      },
    });

    const response = await request(app)
      .get("/api/v1/attributes")
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      attributes: [
        {
          property: "attr1",
          datatype: "string[]",
          projects: ["bla"],
        },
        {
          property: "attr2",
          datatype: "string",
        },
      ],
    });
  });

  it("can filter attributes", async () => {
    setReqContext({
      org: {
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "string[]",
              projects: ["bla"],
            },
            {
              property: "attr2",
              datatype: "string",
            },
          ],
        },
      },
      permissions: {
        canReadMultiProjectResource: (projects) =>
          (projects || []).includes("bla"),
      },
    });

    const response = await request(app)
      .get("/api/v1/attributes")
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      attributes: [
        {
          property: "attr1",
          datatype: "string[]",
          projects: ["bla"],
        },
      ],
    });
  });

  it("lists archived attributes only when asked", async () => {
    setReqContext({
      org: {
        settings: {
          attributeSchema: [
            { property: "live", datatype: "string" },
            { property: "old", datatype: "string", archived: true },
          ],
        },
      },
      permissions: {
        canReadMultiProjectResource: () => true,
      },
    });

    const list = async (query: string) =>
      (
        await request(app)
          .get(`/api/v1/attributes${query}`)
          .set("Authorization", "Bearer foo")
      ).body.attributes.map((a: { property: string }) => a.property);

    expect(await list("")).toEqual(["live"]);
    expect(await list("?includeArchived=true")).toEqual(["live", "old"]);
  });

  it("can delete attributes", async () => {
    setReqContext({
      models: {
        eventForwarderConfigs: {
          getAll: () => [],
        },
      },
      org: {
        id: "org1",
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "string[]",
              projects: ["bla"],
            },
            {
              property: "attr2",
              datatype: "string",
            },
          ],
        },
      },
      permissions: {
        canDeleteAttribute: () => true,
      },
    });

    const response = await request(app)
      .delete("/api/v1/attributes/attr1")
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ deletedProperty: "attr1" });
    expect(updateOrganization).toHaveBeenCalledWith("org1", {
      settings: {
        attributeSchema: [{ property: "attr2", datatype: "string" }],
      },
    });
    expect(auditMock).toHaveBeenCalledWith({
      details:
        '{"pre":{"property":"attr1","datatype":"string[]","projects":["bla"]},"context":{}}',
      entity: { id: "attr1", object: "attribute" },
      event: "attribute.delete",
    });
  });

  it("checks for permission to delete attributes", async () => {
    setReqContext({
      org: {
        id: "org1",
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "string[]",
              projects: ["bla"],
            },
            {
              property: "attr2",
              datatype: "string",
            },
          ],
        },
      },
      permissions: {
        canDeleteAttribute: () => false,
        throwPermissionError: () => {
          throw new Error("permission error");
        },
      },
    });

    const response = await request(app)
      .delete("/api/v1/attributes/attr1")
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ message: "permission error" });
    expect(updateOrganization).not.toHaveBeenCalledWith();
  });

  it("can update attributes", async () => {
    setReqContext({
      models: {
        projects: {
          getAll: () => [{ id: "proj1" }, { id: "proj2" }, { id: "proj3" }],
        },
        eventForwarderConfigs: {
          getAll: () => [],
        },
      },
      org: {
        id: "org1",
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "string[]",
              projects: ["bla"],
            },
            {
              property: "attr2",
              datatype: "string",
            },
          ],
        },
      },
      permissions: {
        canUpdateAttribute: () => true,
      },
    });

    const response = await request(app)
      .put("/api/v1/attributes/attr1")
      .send({
        description: "new description",
        projects: ["proj1", "proj2"],
      })
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      attribute: {
        property: "attr1",
        datatype: "string[]",
        description: "new description",
        projects: ["proj1", "proj2"],
      },
    });
    expect(updateOrganization).toHaveBeenCalledWith("org1", {
      settings: {
        attributeSchema: [
          {
            property: "attr1",
            datatype: "string[]",
            description: "new description",
            projects: ["proj1", "proj2"],
          },
          { property: "attr2", datatype: "string" },
        ],
      },
    });
    expect(auditMock).toHaveBeenCalledWith({
      details:
        '{"pre":{"property":"attr1","datatype":"string[]","projects":["bla"]},"post":{"property":"attr1","datatype":"string[]","projects":["proj1","proj2"],"description":"new description"},"context":{}}',
      entity: {
        id: "attr1",
        object: "attribute",
      },
      event: "attribute.update",
    });
  });

  it("refuses to update projects when they do not exist", async () => {
    setReqContext({
      models: {
        projects: {
          getAll: () => [{ id: "proj1" }, { id: "proj3" }],
        },
      },
      org: {
        id: "org1",
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "string[]",
              projects: ["bla"],
            },
            {
              property: "attr2",
              datatype: "string",
            },
          ],
        },
      },
      permissions: {
        canUpdateAttribute: () => true,
      },
    });

    const response = await request(app)
      .put("/api/v1/attributes/attr1")
      .send({
        description: "new description",
        projects: ["proj1", "proj2"],
      })
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      message: "The following projects do not exist: proj2",
    });
    expect(updateOrganization).not.toHaveBeenCalledWith();
    expect(auditMock).not.toHaveBeenCalledWith();
  });

  it("validates update payload", async () => {
    setReqContext({
      org: {
        id: "org1",
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "string[]",
            },
            {
              property: "attr2",
              datatype: "string",
            },
          ],
        },
      },
      permissions: {
        canUpdateAttribute: () => true,
      },
    });

    const response = await request(app)
      .put("/api/v1/attributes/attr1")
      .send({
        hashAttribute: "Gni",
      })
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      message:
        "Request body: [hashAttribute] Invalid input: expected boolean, received string",
    });
    expect(updateOrganization).not.toHaveBeenCalledWith();
    expect(auditMock).not.toHaveBeenCalledWith();
  });

  it("checks for update permission", async () => {
    setReqContext({
      models: {
        projects: {
          getAll: () => [{ id: "bla" }],
        },
        eventForwarderConfigs: {
          getAll: () => [],
        },
      },
      org: {
        id: "org1",
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "string[]",
              projects: ["bla"],
            },
            {
              property: "attr2",
              datatype: "string",
            },
          ],
        },
      },
      permissions: {
        canUpdateAttribute: () => false,
        throwPermissionError: () => {
          throw new Error("permission error");
        },
      },
    });

    const response = await request(app)
      .put("/api/v1/attributes/attr1")
      .send({
        description: "bla",
      })
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      message: "permission error",
    });
    expect(updateOrganization).not.toHaveBeenCalledWith();
    expect(auditMock).not.toHaveBeenCalledWith();
  });

  it("can update unlocked attribute fields when an event forwarder exists", async () => {
    setReqContext({
      models: {
        projects: {
          getAll: () => [{ id: "bla" }],
        },
        eventForwarderConfigs: {
          getAll: () => [{ status: "ready" }],
        },
      },
      org: {
        id: "org1",
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "string[]",
              projects: ["bla"],
            },
          ],
        },
      },
      permissions: {
        canUpdateAttribute: () => true,
        throwPermissionError: () => {
          throw new Error("permission error");
        },
      },
    });

    const response = await request(app)
      .put("/api/v1/attributes/attr1")
      .send({
        description: "bla",
      })
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      attribute: {
        property: "attr1",
        datatype: "string[]",
        projects: ["bla"],
        description: "bla",
      },
    });
    expect(updateOrganization).toHaveBeenCalledWith("org1", {
      settings: {
        attributeSchema: [
          {
            property: "attr1",
            datatype: "string[]",
            projects: ["bla"],
            description: "bla",
          },
        ],
      },
    });
  });

  it("can update attribute data type when an event forwarder exists", async () => {
    setReqContext({
      models: {
        projects: {
          getAll: () => [{ id: "bla" }],
        },
        eventForwarderConfigs: {
          getAll: () => [{ status: "pending" }],
        },
      },
      org: {
        id: "org1",
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "string[]",
              projects: ["bla"],
            },
          ],
        },
      },
      permissions: {
        canUpdateAttribute: () => true,
        throwPermissionError: () => {
          throw new Error("permission error");
        },
      },
    });

    const response = await request(app)
      .put("/api/v1/attributes/attr1")
      .send({
        datatype: "string",
      })
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      attribute: {
        property: "attr1",
        datatype: "string",
        projects: ["bla"],
      },
    });
    expect(updateOrganization).toHaveBeenCalledWith("org1", {
      settings: {
        attributeSchema: [
          {
            property: "attr1",
            datatype: "string",
            projects: ["bla"],
          },
        ],
      },
    });
  });

  it("can create attributes", async () => {
    setReqContext({
      models: {
        projects: {
          getAll: () => [{ id: "proj1" }, { id: "proj2" }, { id: "proj3" }],
        },
        eventForwarderConfigs: {
          getAll: () => [],
        },
      },
      org: {
        id: "org1",
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "string[]",
              projects: ["bla"],
            },
            {
              property: "attr2",
              datatype: "string",
            },
          ],
        },
      },
      permissions: {
        canCreateAttribute: () => true,
      },
    });

    const response = await request(app)
      .post("/api/v1/attributes")
      .send({
        property: "attr3",
        datatype: "boolean",
        projects: ["proj1", "proj2"],
      })
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      attribute: {
        property: "attr3",
        datatype: "boolean",
        projects: ["proj1", "proj2"],
      },
    });
    expect(updateOrganization).toHaveBeenCalledWith("org1", {
      settings: {
        attributeSchema: [
          {
            property: "attr1",
            datatype: "string[]",
            projects: ["bla"],
          },
          {
            property: "attr2",
            datatype: "string",
          },
          {
            property: "attr3",
            datatype: "boolean",
            projects: ["proj1", "proj2"],
          },
        ],
      },
    });
    expect(auditMock).toHaveBeenCalledWith({
      details:
        '{"post":{"property":"attr3","datatype":"boolean","projects":["proj1","proj2"]},"context":{}}',
      entity: {
        id: "attr3",
        object: "attribute",
      },
      event: "attribute.create",
    });
  });

  it("keeps allowed values (enum) when creating an array attribute", async () => {
    setReqContext({
      models: {
        projects: {
          getAll: () => [{ id: "proj1" }],
        },
        eventForwarderConfigs: {
          getAll: () => [],
        },
      },
      org: {
        id: "org1",
        settings: {
          attributeSchema: [],
        },
      },
      permissions: {
        canCreateAttribute: () => true,
      },
    });

    const response = await request(app)
      .post("/api/v1/attributes")
      .send({
        property: "roles",
        datatype: "string[]",
        enum: "admin,editor,viewer",
      })
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      attribute: {
        property: "roles",
        datatype: "string[]",
        enum: "admin,editor,viewer",
        projects: [],
      },
    });
    expect(updateOrganization).toHaveBeenCalledWith("org1", {
      settings: {
        attributeSchema: [
          {
            property: "roles",
            datatype: "string[]",
            enum: "admin,editor,viewer",
            projects: [],
          },
        ],
      },
    });
  });

  it("clears allowed values (enum) when the datatype does not support them", async () => {
    setReqContext({
      models: {
        projects: {
          getAll: () => [],
        },
        eventForwarderConfigs: {
          getAll: () => [],
        },
      },
      org: {
        id: "org1",
        settings: {
          attributeSchema: [],
        },
      },
      permissions: {
        canCreateAttribute: () => true,
      },
    });

    const response = await request(app)
      .post("/api/v1/attributes")
      .send({
        property: "flag",
        datatype: "boolean",
        enum: "a,b,c",
      })
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      attribute: {
        property: "flag",
        datatype: "boolean",
        enum: "",
        projects: [],
      },
    });
  });

  it("clears stale allowed values (enum) when changing to an unsupported datatype", async () => {
    setReqContext({
      models: {
        projects: {
          getAll: () => [],
        },
        eventForwarderConfigs: {
          getAll: () => [],
        },
      },
      org: {
        id: "org1",
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "enum",
              enum: "a,b,c",
            },
          ],
        },
      },
      permissions: {
        canUpdateAttribute: () => true,
      },
    });

    const response = await request(app)
      .put("/api/v1/attributes/attr1")
      .send({
        datatype: "string",
      })
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      attribute: {
        property: "attr1",
        datatype: "string",
        enum: "",
        projects: [],
      },
    });
    expect(updateOrganization).toHaveBeenCalledWith("org1", {
      settings: {
        attributeSchema: [
          {
            property: "attr1",
            datatype: "string",
            enum: "",
            projects: [],
          },
        ],
      },
    });
  });

  it("allows attribute create when events-forwarder commercial feature is disabled and no forwarder exists", async () => {
    orgHasPremiumFeatureMock.mockReturnValue(false);
    setReqContext({
      throwPlanDoesNotAllowError: (message: string): never => {
        throw new Error(message);
      },
      models: {
        projects: {
          getAll: () => [{ id: "proj1" }, { id: "proj2" }, { id: "proj3" }],
        },
        eventForwarderConfigs: {
          getAll: () => [],
        },
      },
      org: {
        id: "org1",
        settings: {
          attributeSchema: [],
        },
      },
      permissions: {
        canCreateAttribute: () => true,
      },
    });

    const response = await request(app)
      .post("/api/v1/attributes")
      .send({
        property: "attr3",
        datatype: "boolean",
        projects: ["proj1"],
      })
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      attribute: {
        property: "attr3",
        datatype: "boolean",
        projects: ["proj1"],
      },
    });
  });

  it("refuses to create with projects that do not exist", async () => {
    setReqContext({
      models: {
        projects: {
          getAll: () => [{ id: "proj1" }, { id: "proj3" }],
        },
      },
      org: {
        id: "org1",
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "string[]",
              projects: ["bla"],
            },
            {
              property: "attr2",
              datatype: "string",
            },
          ],
        },
      },
      permissions: {
        canCreateAttribute: () => true,
      },
    });

    const response = await request(app)
      .post("/api/v1/attributes")
      .send({
        property: "attr3",
        datatype: "boolean",
        projects: ["proj1", "proj2"],
      })
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      message: "The following projects do not exist: proj2",
    });
    expect(updateOrganization).not.toHaveBeenCalledWith();
    expect(auditMock).not.toHaveBeenCalledWith();
  });

  it("validates create payload", async () => {
    setReqContext({
      org: {
        id: "org1",
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "string[]",
              projects: ["bla"],
            },
            {
              property: "attr2",
              datatype: "string",
            },
          ],
        },
      },
      permissions: {
        canCreateAttribute: () => true,
      },
    });

    const response = await request(app)
      .post("/api/v1/attributes")
      .send({
        datatype: "string[]",
      })
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      message:
        "Request body: [property] Invalid input: expected string, received undefined",
    });
    expect(updateOrganization).not.toHaveBeenCalledWith();
    expect(auditMock).not.toHaveBeenCalledWith();
  });

  it("checks for create permission", async () => {
    setReqContext({
      models: {
        projects: {
          getAll: () => [{ id: "bla" }],
        },
      },
      org: {
        id: "org1",
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "string[]",
              projects: ["bla"],
            },
            {
              property: "attr2",
              datatype: "string",
            },
          ],
        },
      },
      permissions: {
        canCreateAttribute: () => false,
        throwPermissionError: () => {
          throw new Error("permission error");
        },
      },
    });

    const response = await request(app)
      .post("/api/v1/attributes")
      .send({
        property: "attr3",
        description: "new attr",
        datatype: "boolean",
      })
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      message: "permission error",
    });
    expect(updateOrganization).not.toHaveBeenCalledWith();
    expect(auditMock).not.toHaveBeenCalledWith();
  });

  it("fails to create attributes with an empty property", async () => {
    setReqContext({
      models: {
        projects: {
          getAll: () => [{ id: "proj1" }, { id: "proj2" }, { id: "proj3" }],
        },
      },
      org: {
        id: "org1",
        settings: {
          attributeSchema: [
            {
              property: "attr1",
              datatype: "string[]",
              projects: ["bla"],
            },
            {
              property: "attr2",
              datatype: "string",
            },
          ],
        },
      },
      permissions: {
        canCreateAttribute: () => true,
      },
    });

    const response = await request(app)
      .post("/api/v1/attributes")
      .send({
        property: "",
        datatype: "string",
        projects: ["proj1", "proj2"],
      })
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      message: "Attribute property cannot be empty!",
    });
    expect(updateOrganization).not.toHaveBeenCalled();
    expect(auditMock).not.toHaveBeenCalled();
  });

  describe("identifier data types", () => {
    const setStored = (attribute: SDKAttribute) =>
      setReqContext({
        models: {
          projects: { getAll: () => [] },
          eventForwarderConfigs: { getAll: () => [] },
        },
        org: { id: "org1", settings: { attributeSchema: [attribute] } },
        permissions: {
          canCreateAttribute: () => true,
          canUpdateAttribute: () => true,
        },
      });
    const put = (body: Partial<SDKAttribute>) =>
      request(app)
        .put("/api/v1/attributes/attr1")
        .send(body)
        .set("Authorization", "Bearer foo");

    it.each(["boolean", "enum", "string[]"])(
      "refuses to create a %s identifier",
      async (datatype) => {
        setStored({ property: "attr1", datatype: "string" });

        const response = await request(app)
          .post("/api/v1/attributes")
          .send({ property: "attr2", datatype, hashAttribute: true })
          .set("Authorization", "Bearer foo");

        expect(response.status).toBe(400);
        expect(response.body.message).toBe(
          `Attribute "attr2" can't be an identifier because its data type is ${datatype}. Identifiers must use one of these data types: string, number, secureString.`,
        );
        expect(updateOrganization).not.toHaveBeenCalled();
      },
    );

    it.each<[string, Partial<SDKAttribute>, Partial<SDKAttribute>]>([
      [
        "making a boolean an identifier",
        { datatype: "boolean" },
        { hashAttribute: true },
      ],
      [
        "making an identifier a boolean",
        { datatype: "string", hashAttribute: true },
        { datatype: "boolean" },
      ],
      [
        "moving an invalid identifier to another invalid data type",
        { datatype: "boolean", hashAttribute: true },
        { datatype: "enum" },
      ],
    ])("refuses %s", async (_, stored, body) => {
      setStored({ property: "attr1", datatype: "string", ...stored });

      const response = await put(body);

      expect(response.status).toBe(400);
      expect(response.body.message).toContain("can't be an identifier");
      expect(updateOrganization).not.toHaveBeenCalled();
    });

    it.each<[string, Partial<SDKAttribute>]>([
      ["an unrelated edit", { description: "new" }],
      ["archiving", { archived: true }],
      [
        "an edit that resends the stored pair",
        { datatype: "boolean", hashAttribute: true, description: "new" },
      ],
      ["a repair of the data type", { datatype: "string" }],
      ["a repair of the identifier flag", { hashAttribute: false }],
    ])("allows %s on a stored invalid identifier", async (_, body) => {
      setStored({
        property: "attr1",
        datatype: "boolean",
        hashAttribute: true,
      });

      const response = await put(body);

      expect(response.status).toBe(200);
      expect(response.body.attribute).toMatchObject({
        datatype: "boolean",
        hashAttribute: true,
        ...body,
      });
      expect(updateOrganization).toHaveBeenCalledTimes(1);
    });
  });
});

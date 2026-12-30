import {
  analyzeResource,
  attributeName,
  jsonName,
} from "../src/resource-model";
import { renderResource } from "../src/terraform";
import { resources, spec } from "./fixture";

describe("analyzeResource", () => {
  const model = analyzeResource(spec, resources, "widget");
  const field = (json: string) => model.fields.find((f) => f.json === json);

  it("resolves operations and skips the list when there is a GET", () => {
    expect(model.idAttribute).toBe("id");
    expect(model.operations.get).toEqual({
      method: "GET",
      path: "/v1/widgets/{id}",
      responseKey: "widget",
      paginated: false,
      bypassApproval: false,
      includeArchived: false,
    });
    expect(model.operations.list).toBeUndefined();
    expect(model.operations.delete?.responseKey).toBe("");
  });

  it("sends bypassApproval as a switch, not an attribute", () => {
    expect(model.operations.update?.bypassApproval).toBe(true);
    expect(model.operations.delete?.bypassApproval).toBe(true);
    expect(field("bypassApproval")).toBeUndefined();
  });

  it("leaves out overrides only a person may ask for", () => {
    expect(field("skipHooks")).toBeUndefined();
  });

  it("asks a list for archived objects when it would hide them", () => {
    expect(
      analyzeResource(spec, resources, "badge").operations.list
        ?.includeArchived,
    ).toBe(true);
  });

  it("derives Terraform flags from where each field appears", () => {
    expect(field("name")).toMatchObject({
      required: true,
      optional: false,
      computed: false,
      replace: false,
      description: "Display name",
    });
    expect(field("kind")).toMatchObject({ optional: true, replace: true });
    expect(field("id")).toMatchObject({ computed: true, optional: false });
    expect(field("secret")?.sensitive).toBe(true);
    expect(field("dateUpdated")).toBeUndefined();
  });

  it("decides what removing an optional field from config does", () => {
    expect(field("kind")).toMatchObject({ computed: false, clearable: true });
    expect(field("active")).toMatchObject({
      inUpdate: true,
      replace: false,
      computed: true,
      defaultValue: true,
      clearable: false,
    });
    expect(field("slug")).toMatchObject({
      computed: true,
      serverDefault: true,
      clearable: false,
    });
    expect(field("managedBy")).toMatchObject({
      defaultValue: "terraform",
      clearable: false,
    });
  });

  it("maps schema types, falling back to JSON for unions", () => {
    expect(field("value")?.type).toEqual({ kind: "json" });
    expect(field("note")?.type).toEqual({ kind: "string" });
    expect(field("tags")?.type).toEqual({
      kind: "list",
      element: { kind: "string" },
    });
    expect(field("settings")?.type).toMatchObject({
      kind: "object",
      fields: [{ attribute: "max_count", type: { kind: "int64" } }],
    });
  });

  describe("nested resources", () => {
    const part = analyzeResource(spec, resources, "part");
    const partField = (json: string) =>
      part.fields.find((f) => f.json === json);
    const nested = (json: string, child: string) => {
      const type = partField(json)?.type;
      return type?.kind === "object"
        ? type.fields.find((f) => f.json === child)
        : undefined;
    };

    it("take the parent's id from the path", () => {
      expect(part.problems).toEqual([]);
      expect(part.parentAttributes).toEqual(["widget_id"]);
      expect(partField("widgetId")).toMatchObject({
        required: true,
        replace: true,
        parent: true,
        inCreate: false,
      });
    });

    it("re-read after an update that only acknowledges", () => {
      expect(part.operations.update?.responseKey).toBe("");
    });

    it("treat owner as filled in by the server", () => {
      expect(partField("owner")).toMatchObject({
        serverDefault: true,
        computed: true,
        clearable: false,
      });
    });

    it("leave out deprecated fields", () => {
      expect(partField("legacy")).toBeUndefined();
    });

    it("aren't marked managed, since their parent may not be", () => {
      expect(partField("managedBy")?.defaultValue).toBeUndefined();
    });

    it("require nested fields only under a required parent", () => {
      expect(nested("bounds", "low")).toMatchObject({ required: true });
      expect(nested("bounds", "high")).toMatchObject({
        optional: true,
        computed: true,
      });
      expect(nested("bounds", "computedAt")).toMatchObject({
        optional: false,
        computed: true,
      });
      expect(nested("limits", "min")).toMatchObject({
        required: false,
        optional: true,
      });
    });
  });

  it("refuses a default on a field updates can't change", () => {
    const widget = { ...resources.widget, defaults: { kind: "basic" } };
    expect(analyzeResource(spec, { widget }, "widget").problems).toEqual([
      "default on a field updates can't change: kind (make it a server default)",
    ]);
  });

  it("reports config for fields the API doesn't have", () => {
    const widget = { ...resources.widget, sensitive: ["secret", "gone"] };
    expect(analyzeResource(spec, { widget }, "widget").problems).toEqual([
      "configured field not in the API: gone",
    ]);
  });

  it("renames or reports Terraform's reserved attribute names", () => {
    const reserved = structuredClone(spec);
    const body = reserved.paths["/v1/widgets"].post?.requestBody?.content?.[
      "application/json"
    ]?.schema as { properties: Record<string, unknown> };
    body.properties.connection = { type: "string" };
    body.properties.count = { type: "integer" };
    const model = analyzeResource(reserved, resources, "widget");
    expect(model.fields.find((f) => f.json === "connection")?.attribute).toBe(
      "connection_settings",
    );
    expect(model.problems).toEqual(["reserved attribute name: count"]);
  });

  it("maps records of scalars, and finds JSON nested in lists", () => {
    const listed = structuredClone(spec);
    const body = listed.paths["/v1/widgets"].post?.requestBody?.content?.[
      "application/json"
    ]?.schema as { properties: Record<string, unknown> };
    body.properties.rules = {
      type: "array",
      items: {
        type: "object",
        properties: {
          columns: { type: "object", additionalProperties: { type: "string" } },
          value: { anyOf: [{ type: "string" }, { type: "number" }] },
        },
      },
    };
    const model = analyzeResource(listed, resources, "widget");
    const rules = model.fields.find((f) => f.json === "rules")?.type;
    expect(
      rules?.kind === "list" && rules.element.kind === "object"
        ? rules.element.fields.find((f) => f.json === "columns")?.type
        : undefined,
    ).toEqual({ kind: "map", element: { kind: "string" } });
    expect(model.problems).toEqual([]);
    expect(model.jsonPaths).toEqual(["rules.value"]);
    expect(renderResource(model)).toContain(
      'jsonPaths:           []string{"rules.value"},',
    );
  });

  it("reports what the generator cannot handle", () => {
    expect(analyzeResource(spec, resources, "gadget").problems).toEqual([
      "no delete",
    ]);
  });
});

describe("attribute names", () => {
  it("round-trip between camelCase and snake_case", () => {
    for (const json of ["id", "displayName", "includeProjectIdInMetadata"]) {
      expect(jsonName(attributeName(json))).toBe(json);
    }
  });

  it("keep acronyms as one word", () => {
    expect(attributeName("targetMDE")).toBe("target_mde");
    expect(attributeName("conversionSQL")).toBe("conversion_sql");
    expect(attributeName("userSQLColumn")).toBe("user_sql_column");
  });
});

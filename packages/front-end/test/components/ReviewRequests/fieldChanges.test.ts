import { describe, expect, it } from "vitest";
import {
  changedKeys,
  fieldTitle,
  isBlank,
  metadataRows,
} from "@/components/ReviewRequests/fieldChanges";

describe("isBlank", () => {
  it("takes absent, null, empty text, list and object as no value", () => {
    for (const v of [undefined, null, "", [], {}])
      expect(isBlank(v)).toBe(true);
    for (const v of [0, false, "x", ["a"], { a: 1 }]) {
      expect(isBlank(v)).toBe(false);
    }
  });
});

describe("changedKeys", () => {
  const before = { owner: "", tags: [], description: "a", project: null };
  const after = { description: "b", project: undefined };

  it("ignores a blank value that became absent, loosely", () => {
    expect(changedKeys(before, after)).toEqual(["description"]);
  });

  it("keeps it under the server's own rule", () => {
    expect(changedKeys(before, after, "strict")).toEqual([
      "owner",
      "tags",
      "description",
    ]);
  });

  it("compares a Date with its ISO string as equal", () => {
    const at = new Date("2026-11-05T18:29:11.290Z");
    expect(
      changedKeys({ date: at }, { date: "2026-11-05T18:29:11.290Z" }),
    ).toEqual([]);
  });
});

describe("metadataRows", () => {
  it("puts rows in the Feature Flag panel's order", () => {
    expect(
      metadataRows(
        { tags: ["a"], description: "x", owner: "u1" },
        { tags: ["b"], description: "y", owner: "u2" },
      ),
    ).toEqual(["description", "owner", "tags"]);
  });

  it("shows the targeting projects and the value type each as one row", () => {
    expect(
      metadataRows(
        { targetingAllProjects: true, baseConfig: null, valueType: "json" },
        {
          targetingAllProjects: false,
          targetingProjects: ["p1"],
          baseConfig: "cfg_1",
          valueType: "json",
        },
      ),
    ).toEqual(["targetingProjects", "valueType"]);
  });

  it("gives a schema whose date alone changed a row", () => {
    const schema = { enabled: true, schemaType: "schema", schema: "{}" };
    expect(
      metadataRows(
        { jsonSchema: { ...schema, date: "2026-11-05T00:00:00.000Z" } },
        { jsonSchema: { ...schema, date: "2026-12-01T00:00:00.000Z" } },
      ),
    ).toEqual(["jsonSchema"]);
  });

  it("makes each changed custom field its own row", () => {
    expect(
      metadataRows(
        { customFields: { cf_a: "1", cf_b: "x" } },
        { customFields: { cf_a: "2", cf_b: "x" } },
      ),
    ).toEqual(["customFields.cf_a"]);
  });

  it("falls back to the server's rule, so a change is never empty", () => {
    expect(metadataRows({ owner: "" }, {})).toEqual(["owner"]);
  });
});

describe("fieldTitle", () => {
  it("uses the page's label, then title case", () => {
    expect(fieldTitle("groupName")).toBe("Name");
    expect(fieldTitle("attributeKey")).toBe("Attribute Key");
  });
});

jest.mock("back-end/src/services/docs/mintlify", () => ({
  ...jest.requireActual("back-end/src/services/docs/mintlify"),
  mintlifySearch: jest.fn(),
  mintlifyPage: jest.fn(),
}));

import {
  mintlifyPage,
  mintlifySearch,
} from "back-end/src/services/docs/mintlify";
import {
  cleanMdx,
  getDocsPage,
  makeSnippet,
  modelNameFromPath,
  normalizeDocsPath,
  operationIdFromPath,
  paginate,
  searchDocs,
} from "back-end/src/services/docs/docs";
import {
  loadOpenApiSpec,
  OpenApiDocument,
  renderModel,
  renderOperation,
} from "back-end/src/services/docs/openApiOperation";

const mockSearch = mintlifySearch as jest.Mock;
const mockPage = mintlifyPage as jest.Mock;

const fixtureSpec: OpenApiDocument = {
  paths: {
    "/v1/widgets/{id}": {
      post: {
        operationId: "postWidget",
        summary: "Create a widget",
        parameters: [
          { $ref: "#/components/parameters/dryRun" },
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name", "shape"],
                properties: {
                  name: { type: "string", description: "Display name" },
                  color: { anyOf: [{ type: "string" }, { type: "null" }] },
                  owner: {
                    anyOf: [
                      { $ref: "#/components/schemas/Owner" },
                      { type: "null" },
                    ],
                  },
                  shape: {
                    anyOf: [
                      { title: "Circle", $ref: "#/components/schemas/Circle" },
                      { title: "Square", $ref: "#/components/schemas/Square" },
                    ],
                  },
                  tags: { type: "array", items: { type: "string" } },
                  parts: {
                    type: "array",
                    items: { $ref: "#/components/schemas/Part" },
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Created",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    widget: { $ref: "#/components/schemas/Widget" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/v1/old-widgets": {
      get: {
        operationId: "listOldWidgets",
        summary: "List widgets",
        deprecated: true,
        responses: {},
      },
    },
  },
  components: {
    parameters: {
      dryRun: {
        name: "dryRun",
        in: "query",
        description: "Validate only",
        schema: { type: "boolean" },
      },
    },
    schemas: {
      Owner: {
        type: "object",
        properties: { email: { type: "string" } },
        required: ["email"],
      },
      Circle: {
        type: "object",
        properties: {
          kind: { type: "string", const: "circle" },
          radius: { type: "number", minimum: 0 },
        },
      },
      Square: {
        allOf: [
          { $ref: "#/components/schemas/ShapeBase" },
          { type: "object", properties: { side: { type: "number" } } },
        ],
      },
      ShapeBase: {
        type: "object",
        properties: { kind: { type: "string", enum: ["square"] } },
      },
      Part: {
        type: "object",
        properties: {
          label: { type: "string" },
          children: {
            type: "array",
            items: { $ref: "#/components/schemas/Part" },
          },
        },
      },
      Widget: {
        type: "object",
        properties: { id: { type: "string" } },
      },
    },
  },
};

describe("renderOperation", () => {
  it("renders params, nullable fields, variants, allOf and recursion", () => {
    const out = renderOperation(fixtureSpec, "postWidget");
    expect(out?.title).toBe("Create a widget");
    const c = out?.content ?? "";
    expect(c).toContain("POST /api/v1/widgets/{id}");
    expect(c).toContain("- id: type string; required");
    expect(c).toContain("- dryRun: type boolean; description Validate only");
    expect(c).toContain("## Request body (required)");
    expect(c).toContain(
      "- name: type string; required; description Display name",
    );
    expect(c).toContain("- color: type string | null");
    expect(c).toContain("- owner: type object | null");
    expect(c).toContain("- owner.email: type string; required");
    expect(c).toContain("- shape: one of Circle | Square; required");
    expect(c).toContain('- shape (Circle).kind: type string; const "circle"');
    expect(c).toContain("- shape (Circle).radius: type number; minimum 0");
    expect(c).toContain('- shape (Square).kind: type string; enum "square"');
    expect(c).toContain("- shape (Square).side: type number");
    expect(c).toContain("- tags: type string[]");
    expect(c).toContain("- parts[].label: type string");
    expect(c).toContain("- parts[].children: type Part[]");
    expect(c).toContain("### 200: Created");
    expect(c).toContain("- widget.id: type string");
  });

  it("limits output to the requested section", () => {
    const request = renderOperation(fixtureSpec, "postWidget", "request");
    expect(request?.content).toContain("## Request body");
    expect(request?.content).not.toContain("## Responses");
    const responses = renderOperation(fixtureSpec, "postWidget", "responses");
    expect(responses?.content).not.toContain("## Request body");
    expect(responses?.content).toContain("## Responses");
  });

  it("keeps variants combined through allOf, map values, union items and headers", () => {
    const spec: OpenApiDocument = {
      paths: {
        "/v1/rules": {
          put: {
            operationId: "putRule",
            requestBody: {
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      rule: { $ref: "#/components/schemas/Rule" },
                      labels: {
                        type: "object",
                        additionalProperties: { type: "string" },
                      },
                      values: {
                        type: "array",
                        items: {
                          anyOf: [{ type: "string" }, { type: "number" }],
                        },
                      },
                    },
                  },
                },
              },
            },
            responses: {
              "202": {
                description: "Held",
                headers: {
                  Location: {
                    description: "Where to poll",
                    schema: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          Rule: {
            allOf: [
              {
                anyOf: [
                  {
                    type: "object",
                    properties: {
                      type: { type: "string", const: "force" },
                      value: { type: "string" },
                    },
                  },
                  {
                    type: "object",
                    properties: {
                      type: { type: "string", const: "rollout" },
                      coverage: { type: "number" },
                    },
                  },
                ],
              },
              {
                type: "object",
                properties: { allEnvironments: { type: "boolean" } },
              },
            ],
          },
        },
      },
    };
    const c = renderOperation(spec, "putRule")?.content ?? "";
    expect(c).toContain('- rule: one of type: "force" | type: "rollout"');
    expect(c).toContain("- rule.allEnvironments: type boolean");
    expect(c).toContain('- rule (type: "force").value: type string');
    expect(c).toContain('- rule (type: "rollout").coverage: type number');
    expect(c).toContain("- labels{key}: type string");
    expect(c).toContain("- values[]: one of string | number");
    expect(c).toContain(
      "Headers:\n- Location: type string; description Where to poll",
    );
  });

  it("flags deprecated operations and returns null for unknown ones", () => {
    expect(renderOperation(fixtureSpec, "listOldWidgets")?.content).toContain(
      "Deprecated",
    );
    expect(renderOperation(fixtureSpec, "nope")).toBeNull();
  });

  it("renders every operation in the generated spec in full", () => {
    const spec = loadOpenApiSpec();
    expect(spec).not.toBeNull();
    if (!spec) return;
    const rule = renderOperation(
      spec,
      "postFeatureRevisionRuleAddV2",
      "request",
    );
    expect(rule?.content).toContain(
      "POST /api/v2/features/{id}/revisions/{version}/rules",
    );
    expect(rule?.content).toMatch(/- rule: one of Targeting Rule \|/);
    expect(rule?.content).toContain("- rule (Targeting Rule).allEnvironments");

    const ruleModel = renderModel(spec, "FeatureRuleV2")?.content ?? "";
    expect(ruleModel).toMatch(/^One of: type: "force" \| type: "rollout"/m);
    expect(ruleModel).toContain('- (type: "force").value');

    expect(
      renderOperation(spec, "toggleFeatureV2", "request")?.content,
    ).toContain("- environments{key}: one of true | false");

    let ops = 0;
    for (const item of Object.values(spec.paths)) {
      for (const op of Object.values(item)) {
        const id = (op as { operationId?: unknown }).operationId;
        if (typeof id !== "string") continue;
        ops++;
        expect(renderOperation(spec, id)?.content.length).toBeGreaterThan(0);
      }
    }
    expect(ops).toBeGreaterThan(100);
  });
});

describe("paginate", () => {
  it("splits on line boundaries and reports nextOffset until done", () => {
    const content = Array.from({ length: 50 }, (_, i) => `line ${i}`).join(
      "\n",
    );
    let offset = 0;
    let rebuilt = "";
    for (let i = 0; i < 100; i++) {
      const page = paginate(content, offset, 60);
      rebuilt += page.content;
      expect(page.content.length).toBeLessThanOrEqual(60);
      if (page.nextOffset === null) break;
      expect(content[page.nextOffset - 1]).toBe("\n");
      offset = page.nextOffset;
    }
    expect(rebuilt).toBe(content);
  });

  it("returns an empty final page past the end", () => {
    expect(paginate("abc", 10)).toEqual({ content: "", nextOffset: null });
  });
});

describe("docs paths and cleanup", () => {
  it("normalizes paths and URLs", () => {
    expect(normalizeDocsPath("/app/sticky-bucketing/")).toBe(
      "app/sticky-bucketing",
    );
    expect(
      normalizeDocsPath(
        "https://docs.growthbook.io/lib/js.md#sticky-bucketing",
      ),
    ).toBe("lib/js");
  });

  it("extracts operationIds from API reference paths only", () => {
    expect(operationIdFromPath("api/features-v2/operation/postFeatureV2")).toBe(
      "postFeatureV2",
    );
    expect(operationIdFromPath("api/introduction")).toBeNull();
    expect(operationIdFromPath("app/features")).toBeNull();
  });

  it("extracts model names from API model paths only", () => {
    expect(modelNameFromPath("api/Metric_model")).toBe("Metric");
    expect(modelNameFromPath("/api/FeatureV1_model/")).toBe("FeatureV1");
    expect(modelNameFromPath("api/introduction")).toBeNull();
    expect(modelNameFromPath("api/Experiment Rule_model")).toBe(
      "Experiment Rule",
    );
    expect(
      modelNameFromPath(
        "https://docs.growthbook.io/api/Targeting%20Rule_model",
      ),
    ).toBe("Targeting Rule");
  });

  it("strips inlined MDX component source and imports", () => {
    const raw = [
      "# Sticky Bucketing",
      "",
      "export const CommercialFeature = ({feature}) => {",
      "  const plans = {",
      '    archetypes: { plan: "pro" },',
      "  };",
      "  return <div>{plans[feature]}</div>;",
      "};",
      "",
      "export const answer = 42;",
      'import Foo from "/snippets/foo.mdx";',
      "",
      "",
      "",
      "Keep users in the same variation.",
    ].join("\n");
    expect(cleanMdx(raw)).toBe(
      "# Sticky Bucketing\n\nKeep users in the same variation.",
    );
  });

  it("strips MDX components, HTML tags and images from snippets", () => {
    expect(
      makeSnippet(
        '<CommercialFeature feature="audit-logging" /> GrowthBook keeps an audit log.\n<Frame>\n  <img src="https://x/y.png" />\n</Frame>\n![shot](https://x/z.png) ```bash theme={null}\ncurl x\n```',
      ),
    ).toBe("GrowthBook keeps an audit log. ```bash curl x ```");
  });

  it("leaves imports and exports inside code fences alone", () => {
    const example = [
      "```tsx",
      'import { useExperiment } from "@growthbook/growthbook-react";',
      "",
      "export default function Component() {",
      "  return null;",
      "}",
      "```",
    ].join("\n");
    expect(cleanMdx(`# React\n\n${example}`)).toBe(`# React\n\n${example}`);
  });

  it("builds short snippets without Mintlify header lines", () => {
    const snippet = makeSnippet(
      `Title: Foo\nBreadcrumbs: A > B\n${"word ".repeat(400)}`,
      100,
    );
    expect(snippet.startsWith("word")).toBe(true);
    expect(snippet.length).toBeLessThanOrEqual(101);
    expect(snippet.endsWith("…")).toBe(true);
  });
});

describe("searchDocs", () => {
  beforeEach(() => jest.resetAllMocks());

  it("tags API hits from the spec and demotes deprecated ones", async () => {
    mockSearch.mockResolvedValue([
      {
        path: "api/feature-revisions/operation/postFeatureRevisionRuleAdd",
        content: "x".repeat(5000),
        metadata: { title: "Add a rule to a draft revision" },
      },
      {
        path: "features/rules",
        content: "Rules decide who sees what.",
        metadata: { title: "Feature Flag Rules" },
      },
      {
        path: "api/feature-revisions-v2/operation/postFeatureRevisionRuleAddV2",
        content: "Appends a new rule",
        metadata: { title: "Add a rule to a draft revision" },
      },
      {
        path: "/features/rules",
        content: "duplicate chunk",
        metadata: { title: "Feature Flag Rules" },
      },
      {
        path: "api/Metric_model",
        content: "Metric",
        metadata: { title: "Metric" },
      },
    ]);

    const results = await searchDocs("add a rule", 8);
    expect(results.map((r) => r.path)).toEqual([
      "features/rules",
      "api/feature-revisions-v2/operation/postFeatureRevisionRuleAddV2",
      "api/Metric_model",
      "api/feature-revisions/operation/postFeatureRevisionRuleAdd",
    ]);
    expect(results[0]).toMatchObject({ type: "guide", deprecated: false });
    expect(results[1]).toMatchObject({
      type: "api",
      operationId: "postFeatureRevisionRuleAddV2",
      method: "POST",
      apiPath: "/api/v2/features/{id}/revisions/{version}/rules",
      deprecated: false,
    });
    expect(results[1].snippet).toMatch(/^Add a rule to a draft revision /);
    expect(results[2]).toMatchObject({ type: "api", model: "Metric" });
    expect(results[2].snippet.length).toBeGreaterThan(0);
    expect(results[3]).toMatchObject({ deprecated: true });
    expect(results[3].snippet.length).toBeLessThanOrEqual(301);
  });
});

describe("getDocsPage", () => {
  beforeEach(() => jest.resetAllMocks());

  it("serves API operations from the spec without calling Mintlify", async () => {
    const page = await getDocsPage(
      "api/features-v2/operation/postFeatureV2",
      0,
      "request",
    );
    expect(mockPage).not.toHaveBeenCalled();
    expect(page).toMatchObject({ type: "api", offset: 0 });
    expect(page?.content).toContain("POST /api/v2/features");
  });

  it("can read a long API operation to the end with nextOffset", async () => {
    let offset = 0;
    let text = "";
    let total = 0;
    for (let i = 0; i < 50; i++) {
      const page = await getDocsPage(
        "api/feature-revisions-v2/operation/postFeatureRevisionRuleAddV2",
        offset,
        "all",
      );
      if (!page) throw new Error("missing page");
      total = page.totalLength;
      text += page.content;
      if (page.nextOffset === null) break;
      offset = page.nextOffset;
    }
    expect(text.length).toBe(total);
    expect(text).toContain("## Responses");
  });

  it("cleans guide pages from Mintlify and returns null when missing", async () => {
    mockPage.mockResolvedValueOnce(
      "# Sticky Bucketing\n\nexport const X = () => {\n  return 1;\n};\n\nBody",
    );
    const page = await getDocsPage("/app/sticky-bucketing", 0, "all");
    expect(mockPage).toHaveBeenCalledWith("app/sticky-bucketing");
    expect(page).toMatchObject({
      title: "Sticky Bucketing",
      type: "guide",
      content: "# Sticky Bucketing\n\nBody",
      nextOffset: null,
    });

    mockPage.mockResolvedValueOnce(null);
    expect(await getDocsPage("nope", 0, "all")).toBeNull();
  });

  it("serves API model pages from the spec", async () => {
    const page = await getDocsPage("api/Metric_model", 0, "all");
    expect(mockPage).not.toHaveBeenCalled();
    expect(page).toMatchObject({ title: "Metric", type: "api" });
    expect(page?.content).toMatch(/^- id: type string/m);
    expect(await getDocsPage("api/NotAThing_model", 0, "all")).toBeNull();

    const spaced = await getDocsPage("api/Experiment%20Rule_model", 0, "all");
    expect(mockPage).not.toHaveBeenCalled();
    expect(spaced).toMatchObject({
      title: "Experiment Rule",
      type: "api",
      url: "https://docs.growthbook.io/api/Experiment%20Rule_model",
    });
  });

  it("returns null for unknown operations", async () => {
    expect(
      await getDocsPage("api/foo/operation/doesNotExist", 0, "all"),
    ).toBeNull();
  });
});

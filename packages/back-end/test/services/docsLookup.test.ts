jest.mock("back-end/src/services/docs/mintlify", () => ({
  ...jest.requireActual("back-end/src/services/docs/mintlify"),
  mintlifySearch: jest.fn(),
  mintlifyPage: jest.fn(),
}));

import yaml from "js-yaml";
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
        tags: ["widgets"],
        "x-codeSamples": [{ lang: "cURL", source: "curl ..." }],
        parameters: [{ $ref: "#/components/parameters/dryRun" }],
        requestBody: {
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/WidgetInput" },
            },
          },
        },
        responses: {
          "200": {
            description: "Created",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Widget" },
              },
            },
          },
        },
      },
    },
  },
  components: {
    parameters: {
      dryRun: { name: "dryRun", in: "query", schema: { type: "boolean" } },
    },
    schemas: {
      WidgetInput: {
        type: "object",
        properties: { part: { $ref: "#/components/schemas/Part" } },
      },
      Part: {
        type: "object",
        properties: {
          children: {
            type: "array",
            items: { $ref: "#/components/schemas/Part" },
          },
        },
      },
      Widget: { type: "object", properties: { id: { type: "string" } } },
      Unused: { type: "object" },
    },
  },
};

function yamlOf(content: string): Record<string, unknown> {
  const m = content.match(/```yaml\n([\s\S]*)\n```/);
  if (!m) throw new Error("no yaml block");
  return yaml.load(m[1]) as Record<string, unknown>;
}

describe("renderOperation", () => {
  it("returns the operation with only the components it references", () => {
    const out = renderOperation(fixtureSpec, "postWidget");
    expect(out?.title).toBe("Create a widget");
    expect(out?.content).toContain("POST /api/v1/widgets/{id}");
    const doc = yamlOf(out?.content ?? "");
    expect(doc.operation).toMatchObject({ operationId: "postWidget" });
    expect(doc.operation).not.toHaveProperty("x-codeSamples");
    expect(doc.operation).not.toHaveProperty("tags");
    expect(doc.components).toEqual({
      parameters: { dryRun: expect.any(Object) },
      schemas: {
        WidgetInput: expect.any(Object),
        Part: expect.any(Object),
        Widget: expect.any(Object),
      },
    });
  });

  it("limits the operation and its components to the requested section", () => {
    const request = yamlOf(
      renderOperation(fixtureSpec, "postWidget", "request")?.content ?? "",
    );
    expect(request.operation).not.toHaveProperty("responses");
    expect(Object.keys(request.components as object)).toEqual([
      "parameters",
      "schemas",
    ]);
    expect(
      Object.keys((request.components as { schemas: object }).schemas),
    ).toEqual(["WidgetInput", "Part"]);

    const responses = yamlOf(
      renderOperation(fixtureSpec, "postWidget", "responses")?.content ?? "",
    );
    expect(responses.operation).not.toHaveProperty("requestBody");
    expect(responses.components).toEqual({
      schemas: { Widget: expect.any(Object) },
    });
  });

  it("returns null for unknown operations and models", () => {
    expect(renderOperation(fixtureSpec, "nope")).toBeNull();
    expect(renderModel(fixtureSpec, "Nope")).toBeNull();
  });

  it("renders every operation in the generated spec as valid YAML", () => {
    const spec = loadOpenApiSpec();
    expect(spec).not.toBeNull();
    if (!spec) return;
    let ops = 0;
    for (const item of Object.values(spec.paths)) {
      for (const op of Object.values(item)) {
        const id = (op as { operationId?: unknown }).operationId;
        if (typeof id !== "string") continue;
        ops++;
        expect(yamlOf(renderOperation(spec, id)?.content ?? "")).toHaveProperty(
          "operation.operationId",
          id,
        );
      }
    }
    expect(ops).toBeGreaterThan(100);

    const rule = yamlOf(renderModel(spec, "FeatureRuleV2")?.content ?? "");
    expect(rule).toHaveProperty("FeatureRuleV2.allOf");
    expect(
      Object.keys((rule.components as { schemas: object }).schemas),
    ).toEqual(
      expect.arrayContaining(["FeatureForceRule", "FeatureExperimentRule"]),
    );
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
    expect(text).toContain("  responses:");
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
    expect(page?.content).toMatch(/^Metric:\n/m);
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

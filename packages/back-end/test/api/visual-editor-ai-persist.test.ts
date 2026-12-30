import request from "supertest";
import { VisualChangesetModel } from "back-end/src/models/VisualChangesetModel";
import { BadRequestError } from "back-end/src/util/errors";
import { setupApp } from "./api.setup";

// The LLM is mocked; the changeset round-trips through the real model.

// Import cycles: a lazy Proxy defers requireActual to first property access.
const mockParsePrompt = jest.fn();
const mockGetExperimentById = jest.fn();

jest.mock("back-end/src/enterprise/services/ai", () => {
  const overrides: Record<string, unknown> = {
    parsePrompt: (...args: unknown[]) => mockParsePrompt(...args),
  };
  return new Proxy(
    {},
    {
      get: (_t, prop: string) =>
        prop in overrides
          ? overrides[prop]
          : jest.requireActual("back-end/src/enterprise/services/ai")[prop],
    },
  );
});

jest.mock("back-end/src/models/ExperimentModel", () => {
  const overrides: Record<string, unknown> = {
    getExperimentById: (...args: unknown[]) => mockGetExperimentById(...args),
  };
  return new Proxy(
    {},
    {
      get: (_t, prop: string) =>
        prop in overrides
          ? overrides[prop]
          : jest.requireActual("back-end/src/models/ExperimentModel")[prop],
    },
  );
});

describe("visual editor AI edit — persist", () => {
  const { app, setReqContext } = setupApp();
  const org = { id: "org_1", settings: {}, members: [] };

  const CHANGESET_ID = "vcs_1";
  const VISUAL_CHANGE_ID = "vc_1";
  const VARIATION_ID = "var_treatment";

  const draftExperiment = {
    id: "exp_1",
    organization: "org_1",
    status: "draft",
    archived: false,
    variations: [{ id: "var_control" }, { id: VARIATION_ID }],
  };

  const seedChangeset = async (visualChange: Record<string, unknown> = {}) =>
    VisualChangesetModel.create({
      id: CHANGESET_ID,
      organization: org.id,
      experiment: draftExperiment.id,
      editorUrl: "https://example.com/pricing",
      urlPatterns: [
        {
          include: true,
          type: "simple",
          pattern: "https://example.com/pricing",
        },
      ],
      visualChanges: [
        {
          id: VISUAL_CHANGE_ID,
          variation: VARIATION_ID,
          description: "",
          css: "",
          domMutations: [],
          ...visualChange,
        },
      ],
    });

  const readVisualChange = async () => {
    const doc = await VisualChangesetModel.findOne({ id: CHANGESET_ID });
    return doc?.toJSON().visualChanges[0];
  };

  const editBody = (overrides: Record<string, unknown> = {}) => ({
    prompt: "make the headline shorter",
    variationId: VARIATION_ID,
    visualChangesetId: CHANGESET_ID,
    persist: true,
    ...overrides,
  });

  const useOrg = (org: Record<string, unknown>) =>
    setReqContext({
      org,
      organization: org,
      userId: "u_1",
      permissions: {
        canUpdateVisualChange: () => true,
        throwPermissionError: () => {
          throw new Error("permission error");
        },
      },
      hasPremiumFeature: () => true,
      models: {
        projects: { getAll: async () => [] },
        contextualBandits: { getByIds: async () => [] },
      },
      throwBadRequestError: (message: string) => {
        throw new BadRequestError(message);
      },
    });

  beforeEach(() => {
    useOrg(org);
    mockGetExperimentById.mockResolvedValue(draftExperiment);
    mockParsePrompt.mockResolvedValue({
      mutations: [
        {
          selector: "h1",
          action: "set",
          attribute: "html",
          value: "Shorter",
          parentSelector: null,
          insertBeforeSelector: null,
          options: null,
        },
      ],
      css: null,
      js: null,
      insert: [],
      explanation: "Shortened the headline.",
    });
  });

  it("appends new mutations onto the existing ones", async () => {
    const existing = {
      selector: ".sub",
      action: "set",
      attribute: "html",
      value: "Existing",
    };
    await seedChangeset({ domMutations: [existing] });

    const res = await request(app)
      .post("/api/v1/visual-editor/ai/edit")
      .send(editBody());

    expect(res.status).toBe(200);
    expect(res.body.saved).toBe(true);
    expect(res.body.visualChangeId).toBe(VISUAL_CHANGE_ID);

    const saved = await readVisualChange();
    expect(saved.domMutations).toHaveLength(2);
    expect(saved.domMutations[0]).toMatchObject(existing);
    expect(saved.domMutations[1]).toMatchObject({
      selector: "h1",
      value: "Shorter",
    });
  });

  it("leaves existing css untouched when the model returns none", async () => {
    await seedChangeset({ css: "h1 { color: red; }" });

    await request(app)
      .post("/api/v1/visual-editor/ai/edit")
      .send(editBody())
      .expect(200);

    expect((await readVisualChange()).css).toBe("h1 { color: red; }");
  });

  it("rejects a non-draft experiment before calling the model", async () => {
    await seedChangeset();
    mockGetExperimentById.mockResolvedValue({
      ...draftExperiment,
      status: "running",
    });

    const res = await request(app)
      .post("/api/v1/visual-editor/ai/edit")
      .send(editBody());

    expect(res.status).toBe(400);
    // The point of the early gate: no AI quota burned on an unsavable change.
    expect(mockParsePrompt).not.toHaveBeenCalled();
  });

  // A selector from the flat `elements` catalog must count as grounded, or the
  // self-correct pass burns a second call "fixing" a valid one.
  it("treats a selector from domDigest.elements as grounded", async () => {
    await seedChangeset();
    mockParsePrompt.mockResolvedValue({
      mutations: [
        {
          selector: ".promo",
          action: "set",
          attribute: "html",
          value: "New",
          parentSelector: null,
          insertBeforeSelector: null,
          options: null,
        },
      ],
      css: null,
      js: null,
      insert: [],
      explanation: "Done.",
    });

    await request(app)
      .post("/api/v1/visual-editor/ai/edit")
      .send(
        editBody({
          domDigest: {
            url: "https://example.com/pricing",
            title: "Pricing",
            elements: [{ selector: ".promo", tag: "div", text: "Promo" }],
          },
        }),
      )
      .expect(200);

    expect(mockParsePrompt).toHaveBeenCalledTimes(1);
    expect((await readVisualChange()).domMutations[0].selector).toBe(".promo");
  });

  describe("with custom JavaScript turned off", () => {
    beforeEach(() => {
      useOrg({
        ...org,
        settings: { autoExperiments: { visualEditor: true, customJs: false } },
      });
    });

    it("saves the rest of an edit that also adds content", async () => {
      await seedChangeset({ js: "existing();" });
      mockParsePrompt.mockResolvedValue({
        mutations: [
          {
            selector: "h1",
            action: "set",
            attribute: "html",
            value: "Shorter",
            parentSelector: null,
            insertBeforeSelector: null,
            options: null,
          },
        ],
        css: null,
        js: "existing(); added();",
        insert: [
          {
            targetSelector: "body",
            position: "afterbegin",
            html: "<div>Sale</div>",
          },
        ],
        explanation: "Shortened the headline and added a banner.",
      });

      const res = await request(app)
        .post("/api/v1/visual-editor/ai/edit")
        .send(editBody());

      expect(res.status).toBe(200);
      expect(res.body.insert).toBeUndefined();
      expect(res.body.explanation).toContain("custom JavaScript");
      const saved = await readVisualChange();
      expect(saved.domMutations).toHaveLength(1);
      expect(saved.js).toBe("existing();");
    });

    it("tells the extension when it connects", async () => {
      const bootstrap = () =>
        request(app).get("/api/v1/visual-editor/bootstrap");

      expect((await bootstrap()).body.customJsAllowed).toBe(false);
      useOrg(org);
      expect((await bootstrap()).body.customJsAllowed).toBe(true);
    });

    it("refuses a design insert before calling the model", async () => {
      await seedChangeset();

      const res = await request(app)
        .post("/api/v1/visual-editor/ai/figma-to-variant")
        .send({
          prompt: "place this",
          variationId: VARIATION_ID,
          visualChangesetId: CHANGESET_ID,
          targetSelector: ".hero",
          injectionMode: "append",
          source: {
            kind: "asset",
            asset: {
              url: "https://example.com/a.png",
              mimeType: "image/png",
            },
          },
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain("custom JavaScript");
      expect(mockParsePrompt).not.toHaveBeenCalled();
    });
  });
});

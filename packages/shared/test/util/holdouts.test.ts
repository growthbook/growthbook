import {
  getAllowedHoldoutStageSources,
  getEnabledHoldoutEnvironments,
  getHoldoutLinkBlocker,
  getHoldoutSizes,
  getHoldoutSizesError,
  getHoldoutStage,
  holdoutSizesToPhase,
  isHoldoutAvailableForProject,
  isHoldoutStageTransitionAllowed,
} from "../../src/util/holdouts";

describe("holdout sizes / phase conversion", () => {
  it("reads a holdout stored before measurement sizes as an equal split", () => {
    expect(
      getHoldoutSizes({ coverage: 0.1, variationWeights: [0.5, 0.5] }),
    ).toEqual({
      holdoutSize: 0.05,
      measurementSize: 0.05,
    });
  });

  it("round-trips without float error", () => {
    const sizes = [0.01, 0.03, 0.05, 0.07, 0.1, 0.15, 0.2, 0.33, 0.5];
    for (const holdoutSize of sizes) {
      for (const measurementSize of sizes) {
        expect(
          getHoldoutSizes(
            holdoutSizesToPhase({ holdoutSize, measurementSize }),
          ),
        ).toEqual({ holdoutSize, measurementSize });
      }
    }
  });
});

describe("getHoldoutSizesError", () => {
  it.each([
    [{ holdoutSize: 0.05, measurementSize: 0.2 }, null, []],
    [{ holdoutSize: 0.5, measurementSize: 0.5 }, null, []],
    [
      { holdoutSize: 0, measurementSize: 0.05 },
      "holdout size must be greater than 0",
      ["holdoutSize"],
    ],
    [
      { holdoutSize: NaN, measurementSize: 0.05 },
      "holdout size must be greater than 0",
      ["holdoutSize"],
    ],
    [
      { holdoutSize: 0.6, measurementSize: 0.1 },
      "more than 50%",
      ["holdoutSize"],
    ],
    [
      { holdoutSize: 0.05, measurementSize: 0 },
      "measurement group size must be greater than 0",
      ["measurementSize"],
    ],
    [
      { holdoutSize: 0.05, measurementSize: NaN },
      "measurement group size must be greater than 0",
      ["measurementSize"],
    ],
    [
      { holdoutSize: 0.3, measurementSize: 0.8 },
      "more than 100%",
      ["holdoutSize", "measurementSize"],
    ],
  ])("checks %o", (sizes, message, fields) => {
    const error = getHoldoutSizesError(sizes);
    if (message === null) {
      expect(error).toBeNull();
    } else {
      expect(error?.message).toContain(message);
      expect(error?.fields).toEqual(fields);
    }
  });

  it("accepts sizes read back from a phase at the limits", () => {
    expect(
      getHoldoutSizesError(
        getHoldoutSizes(
          holdoutSizesToPhase({ holdoutSize: 0.5, measurementSize: 0.3 }),
        ),
      ),
    ).toBeNull();
  });
});

describe("getHoldoutStage", () => {
  it("returns draft for a draft holdout experiment", () => {
    expect(getHoldoutStage({}, { status: "draft" })).toBe("draft");
  });

  it("returns draft when analysisStartDate is set", () => {
    expect(
      getHoldoutStage({ analysisStartDate: new Date() }, { status: "draft" }),
    ).toBe("draft");
  });

  it("returns running while the holdout has not entered its analysis period", () => {
    expect(getHoldoutStage({}, { status: "running" })).toBe("running");
  });

  it("returns analysis-period once analysisStartDate is set", () => {
    expect(
      getHoldoutStage({ analysisStartDate: new Date() }, { status: "running" }),
    ).toBe("analysis-period");
  });

  it("returns stopped for a stopped holdout experiment", () => {
    expect(getHoldoutStage({}, { status: "stopped" })).toBe("stopped");
    expect(
      getHoldoutStage({ analysisStartDate: new Date() }, { status: "stopped" }),
    ).toBe("stopped");
  });

  describe("string-dates form", () => {
    it("treats an ISO string analysisStartDate as the analysis period", () => {
      expect(
        getHoldoutStage(
          { analysisStartDate: "2026-07-28T00:00:00.000Z" },
          { status: "running" },
        ),
      ).toBe("analysis-period");
    });

    it("treats an absent analysisStartDate as running", () => {
      expect(
        getHoldoutStage(
          { analysisStartDate: undefined },
          { status: "running" },
        ),
      ).toBe("running");
    });

    it("treats a null analysisStartDate as running", () => {
      expect(
        getHoldoutStage({ analysisStartDate: null }, { status: "running" }),
      ).toBe("running");
    });

    it("treats an empty-string analysisStartDate as running", () => {
      expect(
        getHoldoutStage({ analysisStartDate: "" }, { status: "running" }),
      ).toBe("running");
    });
  });
});

describe("getEnabledHoldoutEnvironments", () => {
  it("returns only the enabled environment ids", () => {
    expect(
      getEnabledHoldoutEnvironments({
        production: { enabled: true },
        staging: { enabled: false },
        dev: { enabled: true },
      }),
    ).toEqual(["production", "dev"]);
  });

  it("returns an empty array when nothing is enabled", () => {
    expect(
      getEnabledHoldoutEnvironments({
        production: { enabled: false },
        staging: { enabled: false },
      }),
    ).toEqual([]);
  });

  it("returns an empty array for an empty map", () => {
    expect(getEnabledHoldoutEnvironments({})).toEqual([]);
  });

  it("returns an empty array for undefined or null", () => {
    expect(getEnabledHoldoutEnvironments(undefined)).toEqual([]);
    expect(getEnabledHoldoutEnvironments(null)).toEqual([]);
  });

  it("treats missing or undefined enabled as disabled", () => {
    expect(
      getEnabledHoldoutEnvironments({
        production: {},
        staging: { enabled: undefined },
        dev: { enabled: true },
      }),
    ).toEqual(["dev"]);
  });

  it("drops enabled ids missing from allowedEnvs", () => {
    expect(
      getEnabledHoldoutEnvironments(
        {
          production: { enabled: true },
          staging: { enabled: true },
          deleted: { enabled: true },
        },
        ["production", "staging"],
      ),
    ).toEqual(["production", "staging"]);
  });

  it("returns all enabled ids when allowedEnvs is omitted", () => {
    expect(
      getEnabledHoldoutEnvironments({
        production: { enabled: true },
        deleted: { enabled: true },
      }),
    ).toEqual(["production", "deleted"]);
  });

  it("returns an empty array when allowedEnvs excludes every enabled id", () => {
    expect(
      getEnabledHoldoutEnvironments({ deleted: { enabled: true } }, [
        "production",
      ]),
    ).toEqual([]);
  });
});

describe("holdout stage transitions", () => {
  it("allows forward lifecycle transitions", () => {
    expect(isHoldoutStageTransitionAllowed("draft", "running")).toBe(true);
    expect(isHoldoutStageTransitionAllowed("running", "analysis-period")).toBe(
      true,
    );
    expect(isHoldoutStageTransitionAllowed("running", "stopped")).toBe(true);
    expect(isHoldoutStageTransitionAllowed("analysis-period", "stopped")).toBe(
      true,
    );
  });

  it("rejects repeated, skipped, and backward transitions", () => {
    expect(isHoldoutStageTransitionAllowed("running", "running")).toBe(false);
    expect(
      isHoldoutStageTransitionAllowed("analysis-period", "analysis-period"),
    ).toBe(false);
    expect(isHoldoutStageTransitionAllowed("stopped", "stopped")).toBe(false);
    expect(isHoldoutStageTransitionAllowed("draft", "stopped")).toBe(false);
    expect(isHoldoutStageTransitionAllowed("draft", "analysis-period")).toBe(
      false,
    );
    expect(isHoldoutStageTransitionAllowed("stopped", "running")).toBe(false);
  });

  it("lists the valid sources for stopping", () => {
    expect(getAllowedHoldoutStageSources("stopped")).toEqual([
      "running",
      "analysis-period",
    ]);
  });
});

describe("getHoldoutLinkBlocker", () => {
  const draft = {
    holdoutId: "",
    project: "prj_a",
    status: "draft" as const,
    linkedFeatures: [],
    hasURLRedirects: false,
    hasVisualChangesets: false,
  };
  const blocker = (
    featureHoldoutId: string | null,
    experiment: Partial<typeof draft>,
    featureHoldoutProjects: string[] | null = null,
  ) =>
    getHoldoutLinkBlocker({
      featureId: "flag",
      featureHoldoutId,
      featureHoldoutProjects,
      experiment: { ...draft, ...experiment },
    })?.reason ?? null;

  it("needs the flag in the experiment's own holdout", () => {
    expect(blocker("ho_1", { holdoutId: "ho_1" })).toBeNull();
    expect(blocker("ho_2", { holdoutId: "ho_1" })).toBe("different-holdout");
    expect(blocker(null, { holdoutId: "ho_1" })).toBe("not-in-holdout");
    expect(blocker(null, {})).toBeNull();
  });

  it("lets a flag's holdout take in only a draft with nothing else linked, in its projects", () => {
    expect(blocker("ho_1", {})).toBeNull();
    expect(blocker("ho_1", { linkedFeatures: ["flag"] })).toBeNull();
    expect(blocker("ho_1", { status: "running" })).toBe("not-draft");
    expect(blocker("ho_1", { linkedFeatures: ["other"] })).toBe(
      "has-linked-changes",
    );
    expect(blocker("ho_1", { hasURLRedirects: true })).toBe(
      "has-linked-changes",
    );
    expect(blocker("ho_1", {}, ["prj_b"])).toBe("holdout-unavailable");
    expect(blocker("ho_1", {}, ["prj_a"])).toBeNull();
  });
});

describe("isHoldoutAvailableForProject", () => {
  it("is open to every project without any, else only to its own", () => {
    expect(isHoldoutAvailableForProject({ projects: [] }, undefined)).toBe(
      true,
    );
    expect(isHoldoutAvailableForProject({ projects: ["a"] }, "a")).toBe(true);
    expect(isHoldoutAvailableForProject({ projects: ["a"] }, "b")).toBe(false);
    expect(isHoldoutAvailableForProject({ projects: ["a"] }, undefined)).toBe(
      false,
    );
  });
});

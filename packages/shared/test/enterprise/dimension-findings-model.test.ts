import {
  MAX_FINDINGS_ERROR_LENGTH,
  dimensionFindingsValidator,
  experimentFindingsDimension,
  getPendingDimensionFindingsEntry,
  isSafeDimensionFindingsKey,
} from "shared/enterprise";

const baseDoc = {
  id: "dfnd_1",
  organization: "org_1",
  dateCreated: new Date(),
  dateUpdated: new Date(),
  experiment: "exp_1",
  phase: 0,
  snapshotId: "snp_main",
  completedAt: null,
  settings: { fdrHigh: 0.01, fdrSome: 0.05 },
  dimensions: {
    dim_pending: getPendingDimensionFindingsEntry(),
    dim_succeeded: {
      status: "succeeded",
      snapshotId: "snp_a",
      testsRun: 2,
      testsByMetric: { met_1: 2 },
      findings: [
        {
          metricId: "met_1",
          variationId: "1",
          value: "US",
          unitShare: 0.4,
          z: 2.5,
          gap: 0.01,
          lift: 0.05,
          ciLower: 0.01,
          ciUpper: 0.09,
        },
      ],
    },
  },
};

describe("isSafeDimensionFindingsKey", () => {
  it.each([
    "dim_abc123",
    "country",
    "my-dim_1",
    // The prefixed forms built by dimension-ids.ts.
    "exp:country",
    "precomputed:plan",
    "combo:exp:a::exp:b",
    "pre:date",
  ])("accepts %p", (id) => {
    expect(isSafeDimensionFindingsKey(id)).toBe(true);
  });

  it.each([
    "",
    "a.b",
    "$where",
    "__proto__",
    "constructor",
    "prototype",
    "dim\0null",
    // ISO timestamps carry dots, so a cutoff id cannot be a key.
    "cutoff:2026-01-15T00:12:00.000Z",
  ])("rejects %p", (id) => {
    expect(isSafeDimensionFindingsKey(id)).toBe(false);
  });
});

describe("getPendingDimensionFindingsEntry", () => {
  it("is a valid pending entry", () => {
    expect(
      experimentFindingsDimension.parse(getPendingDimensionFindingsEntry()),
    ).toEqual({
      status: "pending",
      testsRun: 0,
      testsByMetric: {},
      findings: null,
    });
  });
});

describe("dimensionFindingsValidator", () => {
  it("accepts a document with a pending and a succeeded entry", () => {
    expect(dimensionFindingsValidator.parse(baseDoc)).toMatchObject({
      id: "dfnd_1",
      snapshotId: "snp_main",
    });
  });

  it("accepts a completed document", () => {
    expect(
      dimensionFindingsValidator.safeParse({
        ...baseDoc,
        completedAt: new Date(),
      }).success,
    ).toBe(true);
  });

  it("rejects a document with no completedAt", () => {
    const { completedAt, ...withoutCompletedAt } = baseDoc;
    expect(completedAt).toBeNull();
    expect(
      dimensionFindingsValidator.safeParse(withoutCompletedAt).success,
    ).toBe(false);
  });

  it("rejects an unsafe dimension key", () => {
    expect(
      dimensionFindingsValidator.safeParse({
        ...baseDoc,
        dimensions: { "a.b": getPendingDimensionFindingsEntry() },
      }).success,
    ).toBe(false);
  });

  it("rejects an error longer than the stored cap", () => {
    expect(
      dimensionFindingsValidator.safeParse({
        ...baseDoc,
        dimensions: {
          dim_failed: {
            status: "failed",
            error: "x".repeat(MAX_FINDINGS_ERROR_LENGTH + 1),
            testsRun: 0,
            testsByMetric: {},
            findings: null,
          },
        },
      }).success,
    ).toBe(false);
  });

  it("rejects an unknown top-level field", () => {
    expect(
      dimensionFindingsValidator.safeParse({ ...baseDoc, status: "queued" })
        .success,
    ).toBe(false);
  });
});

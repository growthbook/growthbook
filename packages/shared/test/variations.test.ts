/// <reference types="jest" />

import { ExperimentInterface } from "shared/types/experiment";
import {
  getLatestPhaseVariations,
  getVariationIdsInSnapshotOrder,
  getVariationsInSnapshotOrder,
  getPhaseWeightsByVariation,
} from "../src/experiments/variations";

declare const describe: (name: string, fn: () => void) => void;
declare const it: (name: string, fn: () => void) => void;
declare const expect: (value: unknown) => {
  toEqual: (expected: unknown) => void;
};

type MinimalExperiment = Pick<ExperimentInterface, "variations" | "phases">;

function makeExperiment(
  overrides?: Partial<MinimalExperiment>,
): MinimalExperiment {
  return {
    variations: [
      {
        id: "v0",
        key: "control",
        name: "Control",
        screenshots: [],
      },
      {
        id: "v1",
        key: "treatment",
        name: "Treatment",
        screenshots: [],
      },
    ],
    phases: [
      {
        variations: [
          { id: "v1", status: "active" },
          { id: "v0", status: "active" },
        ],
      },
    ],
    ...overrides,
  } as unknown as MinimalExperiment;
}

describe("getLatestPhaseVariations", () => {
  it("returns latest phase variations with phase statuses when all ids are found", () => {
    const experiment = makeExperiment();

    expect(getLatestPhaseVariations(experiment)).toEqual([
      {
        id: "v1",
        key: "treatment",
        name: "Treatment",
        screenshots: [],
        index: 1,
        status: "active",
      },
      {
        id: "v0",
        key: "control",
        name: "Control",
        screenshots: [],
        index: 0,
        status: "active",
      },
    ]);
  });

  it('falls back to all variations with status "active" if any phase variation id is missing', () => {
    const experiment = makeExperiment({
      phases: [
        {
          variations: [
            { id: "missing-id", status: "active" },
            { id: "v0", status: "active" },
          ],
        },
      ] as unknown as MinimalExperiment["phases"],
    });

    expect(getLatestPhaseVariations(experiment)).toEqual([
      {
        id: "v0",
        key: "control",
        name: "Control",
        screenshots: [],
        index: 0,
        status: "active",
      },
      {
        id: "v1",
        key: "treatment",
        name: "Treatment",
        screenshots: [],
        index: 1,
        status: "active",
      },
    ]);
  });

  it("falls back when latest phase `variations` is an empty array (stored [] is truthy in JS)", () => {
    const experiment = makeExperiment({
      phases: [
        {
          variations: [],
        },
      ] as unknown as MinimalExperiment["phases"],
    });

    expect(getLatestPhaseVariations(experiment)).toEqual([
      {
        id: "v0",
        key: "control",
        name: "Control",
        screenshots: [],
        index: 0,
        status: "active",
      },
      {
        id: "v1",
        key: "treatment",
        name: "Treatment",
        screenshots: [],
        index: 1,
        status: "active",
      },
    ]);
  });

  // Shouldn't happen given the JIT migration
  it('falls back to all variations with status "active" when latest phase variations are missing', () => {
    const experiment = makeExperiment({
      phases: [{}] as unknown as MinimalExperiment["phases"],
    });

    expect(getLatestPhaseVariations(experiment)).toEqual([
      {
        id: "v0",
        key: "control",
        name: "Control",
        screenshots: [],
        index: 0,
        status: "active",
      },
      {
        id: "v1",
        key: "treatment",
        name: "Treatment",
        screenshots: [],
        index: 1,
        status: "active",
      },
    ]);
  });
});

describe("getVariationIdsInSnapshotOrder", () => {
  it("names each result by its saved key, whatever the order now", () => {
    expect(
      getVariationIdsInSnapshotOrder(makeExperiment(), [
        { id: "control" },
        { id: "treatment" },
      ]),
    ).toEqual(["v0", "v1"]);
  });

  it("leaves a key no variation has now unnamed", () => {
    expect(
      getVariationIdsInSnapshotOrder(makeExperiment(), [
        { id: "control" },
        { id: "removed" },
      ]),
    ).toEqual(["v0", ""]);
  });
});

describe("getVariationsInSnapshotOrder", () => {
  const variations = [
    { id: "v0", key: "0" },
    { id: "v1", key: "a" },
    { id: "v2", key: "b" },
  ];
  const [v0, v1, v2] = variations;
  const inSnapshotOrder = (...keys: string[]) =>
    getVariationsInSnapshotOrder(
      variations,
      keys.map((id) => ({ id })),
    );

  it("follows the snapshot's keys when the order differs", () => {
    expect(inSnapshotOrder("0", "b", "a")).toEqual([v0, v2, v1]);
  });

  it("accepts a variation id where a key is expected", () => {
    expect(inSnapshotOrder("v0", "v2")).toEqual([v0, v2]);
  });

  it("leaves a key no variation has now unmatched", () => {
    expect(inSnapshotOrder("gone", "a", "b")).toEqual([null, v1, v2]);
    expect(inSnapshotOrder("0", "gone", "a", "b")).toEqual([v0, null, v1, v2]);
  });

  it("pairs by position when no saved key matches", () => {
    expect(inSnapshotOrder()).toEqual(variations);
    expect(inSnapshotOrder("x", "y", "z")).toEqual(variations);
  });

  it("matches a variation with no key by the position saved in its place", () => {
    const keyless = { id: "v1", key: "" };
    const keyed = { id: "v0", key: "0" };
    const snapshotVariations = [{ id: "0" }, { id: "1" }];

    expect(
      getVariationsInSnapshotOrder([keyed, keyless], snapshotVariations),
    ).toEqual([keyed, keyless]);
    // A real key wins over a position.
    expect(
      getVariationsInSnapshotOrder([keyless, keyed], snapshotVariations),
    ).toEqual([keyed, null]);
  });
});

describe("getPhaseWeightsByVariation", () => {
  const A = { id: "var_a" };
  const B = { id: "var_b" };
  const phase = {
    variations: [A, B],
    variationWeights: [0.2, 0.8],
  };

  it("keeps each variation's weight when the experiment reorders them", () => {
    // The phase ran A at 0.2 and B at 0.8; the experiment now lists B first.
    expect(getPhaseWeightsByVariation(phase, [B, A])).toEqual([0.8, 0.2]);
  });

  it("pairs by position for a phase saved without variations", () => {
    expect(
      getPhaseWeightsByVariation({ variationWeights: [0.2, 0.8] }, [A, B]),
    ).toEqual([0.2, 0.8]);
  });

  it("gives no weight to a variation the phase never ran", () => {
    const C = { id: "var_c" };
    expect(getPhaseWeightsByVariation(phase, [A, B, C])).toEqual([0.2, 0.8, 0]);
  });
});

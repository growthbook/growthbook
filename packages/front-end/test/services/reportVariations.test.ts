import { ExperimentSnapshotReportInterface } from "shared/types/report";
import { getReportVariations } from "@/services/experiments";

const A = { id: "var_a", key: "0", name: "Control" };
const B = { id: "var_b", key: "1", name: "Variation 1" };
const C = { id: "var_c", key: "2", name: "Variation 2" };

// Phase 0 ran A at 0.2 and B at 0.8; phase 1 is an even three-way split.
const phases = [
  {
    variationWeights: [0.2, 0.8],
    variations: [{ id: A.id }, { id: B.id }],
  },
  {
    variationWeights: [0.34, 0.33, 0.33],
    variations: [{ id: A.id }, { id: B.id }, { id: C.id }],
  },
];

const report = (
  variations: { id: string; key: string; name: string }[],
  phaseIndex?: number,
) =>
  ({
    experimentMetadata: {
      type: "standard",
      phases,
      variations,
      ...(phaseIndex === undefined ? {} : { phaseIndex }),
    },
  }) as unknown as ExperimentSnapshotReportInterface;

describe("getReportVariations", () => {
  it("keeps each variation's weight when the experiment reorders them", () => {
    // The experiment now lists B first; phase 0 still ran A at 0.2.
    const got = getReportVariations(report([B, A], 0));

    expect(got.map((v) => [v.id, v.weight])).toEqual([
      ["var_b", 0.8],
      ["var_a", 0.2],
    ]);
  });

  it("prefers the stored phase over the snapshot's", () => {
    const got = getReportVariations(report([A, B], 0), { phase: 1 });

    expect(got.map((v) => v.weight)).toEqual([0.2, 0.8]);
  });

  it("falls back to the snapshot's phase when none is stored", () => {
    const got = getReportVariations(report([A, B, C]), { phase: 1 });

    expect(got.map((v) => v.weight)).toEqual([0.34, 0.33, 0.33]);
  });

  it("shows an even split for a variation the phase never ran", () => {
    // C took no traffic in phase 0, so there is no weight to show for it.
    const got = getReportVariations(report([A, B, C], 0));

    expect(got.map((v) => [v.id, v.weight])).toEqual([
      ["var_a", 0.2],
      ["var_b", 0.8],
      ["var_c", 1 / 3],
    ]);
  });
});

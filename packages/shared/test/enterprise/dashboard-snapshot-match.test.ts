import { snapshotSatisfiesBlock } from "../../src/enterprise/dashboards/utils";

type Snapshot = Parameters<typeof snapshotSatisfiesBlock>[0];
type Block = Parameters<typeof snapshotSatisfiesBlock>[1];

describe("snapshotSatisfiesBlock", () => {
  const snapshot = { dimension: "combo:dim_plan::exp:region" } as Snapshot;
  const block = (dimensionId: string) =>
    ({ type: "experiment-dimension", dimensionId }) as Block;

  it("matches a block saved with its combo dimensions in the other order", () => {
    expect(
      snapshotSatisfiesBlock(snapshot, block("combo:exp:region::dim_plan")),
    ).toBe(true);
  });

  it("does not match a block for a different combo", () => {
    expect(
      snapshotSatisfiesBlock(snapshot, block("combo:exp:country::dim_plan")),
    ).toBe(false);
  });
});

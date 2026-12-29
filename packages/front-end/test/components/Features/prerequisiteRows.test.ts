import { FeaturePrerequisite } from "shared/types/feature";
import {
  addPrerequisite,
  buildPrerequisiteRows,
  PrerequisiteEdits,
  setPrerequisiteRemoved,
} from "@/components/Features/prerequisiteRows";

const on = (
  id: string,
  condition = '{"value": true}',
): FeaturePrerequisite => ({
  id,
  condition,
});
const summary = (rows: ReturnType<typeof buildPrerequisiteRows>) =>
  rows.map((r) => [r.prerequisite.id, r.change]);

describe("buildPrerequisiteRows", () => {
  it("lists what a draft removes where it would go back to", () => {
    const rows = buildPrerequisiteRows(
      [on("a"), on("c"), on("d")],
      [on("a"), on("b"), on("c")],
      {},
    );
    expect(summary(rows)).toEqual([
      ["a", null],
      ["b", "removed"],
      ["c", null],
      ["d", "added"],
    ]);
    const restored = setPrerequisiteRemoved({}, rows[1], false);
    expect(
      buildPrerequisiteRows(
        [on("a"), on("c"), on("d")],
        [on("a"), on("b"), on("c")],
        restored,
      )[1],
    ).toMatchObject({ prerequisite: on("b"), change: null });
  });

  it("carries edits over to another draft's list", () => {
    const published = [on("a")];
    let edits: PrerequisiteEdits = {};
    const first = buildPrerequisiteRows(published, published, edits);
    edits = setPrerequisiteRemoved(edits, first[0], true);
    edits = addPrerequisite(edits, first, "x");
    expect(
      summary(buildPrerequisiteRows([on("a"), on("b")], published, edits)),
    ).toEqual([
      ["a", "removed"],
      ["b", "added"],
      ["x", "added"],
    ]);
  });

  it("keeps the target's own condition for one added here that it already has", () => {
    const edits = addPrerequisite({}, [], "x");
    const stored = on("x", '{"value": false}');
    const rows = buildPrerequisiteRows([stored], [], edits);
    expect(rows.map((r) => r.prerequisite)).toEqual([stored]);
  });

  it("removes one of two entries for the same flag", () => {
    const twice = [on("a"), on("a", '{"value": false}')];
    const rows = buildPrerequisiteRows(twice, twice, {});
    const edits = setPrerequisiteRemoved({}, rows[0], true);
    expect(
      buildPrerequisiteRows(twice, twice, edits).map((r) => r.removed),
    ).toEqual([true, false]);
  });

  it("restores the entry a draft removed, not its twin", () => {
    const published = [on("a"), on("a", '{"value": false}')];
    const draft = [published[1]];
    const rows = buildPrerequisiteRows(draft, published, {});
    expect(rows.map((r) => [r.prerequisite, r.change])).toEqual([
      [published[0], "removed"],
      [published[1], null],
    ]);
    const restored = setPrerequisiteRemoved({}, rows[0], false);
    expect(
      buildPrerequisiteRows(draft, published, restored).map(
        (r) => r.prerequisite,
      ),
    ).toEqual(published);
  });

  it("drops one added here, rather than listing it as removed", () => {
    const edits = addPrerequisite({}, [], "x");
    const [row] = buildPrerequisiteRows([], [], edits);
    expect(setPrerequisiteRemoved(edits, row, true)).toEqual({});
  });
});

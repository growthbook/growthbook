/// <reference types="jest" />

import { diffDashboardContent } from "../../src/enterprise/dashboards/draftOps";
import { DashboardVersionContent } from "../../src/enterprise/validators/dashboard-version";

type Block = DashboardVersionContent["blocks"][number];

const block = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    uid: id,
    organization: "org",
    type: "markdown",
    title: id,
    description: "",
    content: "",
    layout: { x: 0, y: 0, w: 12, h: 4 },
    ...extra,
  }) as unknown as Block;

const content = (
  blocks: Block[],
  extra: Partial<DashboardVersionContent> = {},
): DashboardVersionContent => ({ title: "Board", blocks, ...extra });

describe("diffDashboardContent", () => {
  it("reports nothing for identical content", () => {
    expect(
      diffDashboardContent(content([block("a")]), content([block("a")])),
    ).toEqual([]);
  });

  it("reports added, edited, renamed, moved and removed blocks", () => {
    const before = content([block("a"), block("b"), block("c"), block("d")]);
    const after = content([
      block("a", { content: "new" }),
      block("b", { title: "B2" }),
      block("c", { layout: { x: 12, y: 0, w: 12, h: 4 } }),
      block("e"),
    ]);
    expect(diffDashboardContent(before, after)).toEqual([
      { type: "block-edited", blockId: "a", summary: 'Changed "a"' },
      { type: "block-edited", blockId: "b", summary: 'Renamed "b" to "B2"' },
      { type: "block-moved", blockId: "c", summary: 'Moved or resized "c"' },
      { type: "block-added", blockId: "e", summary: 'Added "e"' },
      { type: "block-removed", blockId: "d", summary: 'Removed "d"' },
    ]);
  });

  it("names a block with no title, not its type", () => {
    const untitled = block("a", { title: "" });
    expect(diffDashboardContent(content([]), content([untitled]))).toEqual([
      { type: "block-added", blockId: "a", summary: 'Added "Untitled block"' },
    ]);
    expect(diffDashboardContent(content([untitled]), content([]))).toEqual([
      {
        type: "block-removed",
        blockId: "a",
        summary: 'Removed "Untitled block"',
      },
    ]);
  });

  it("names an untitled Markdown block by its first line of text", () => {
    const note = block("a", {
      title: "",
      content: "\n## **Purchases** dip on the last day because it is partial.",
    });
    expect(diffDashboardContent(content([]), content([note]))).toEqual([
      {
        type: "block-added",
        blockId: "a",
        summary: 'Added "Purchases dip on the last day because…"',
      },
    ]);
  });

  it("ignores a re-run that only changes result ids", () => {
    expect(
      diffDashboardContent(
        content([block("a", { explorerAnalysisId: "1" })]),
        content([block("a", { explorerAnalysisId: "2" })]),
      ),
    ).toEqual([]);
  });

  it("treats a comparison that is off the same as none", () => {
    expect(
      diffDashboardContent(
        content([]),
        content([], { comparison: { enabled: false } }),
      ),
    ).toEqual([]);
  });

  it("reports a rename of the dashboard", () => {
    expect(
      diffDashboardContent(content([]), content([], { title: "New" })),
    ).toEqual([
      {
        type: "settings",
        setting: "title",
        summary: 'Renamed the dashboard to "New"',
      },
    ]);
  });
  it("reports annotations added, changed and removed, but not those a removed block takes with it", () => {
    const note = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      date: "2026-09-01",
      text: id,
      userId: "u_1",
      ...extra,
    });
    const summaries = (
      before: Partial<DashboardVersionContent>,
      after: Partial<DashboardVersionContent>,
    ) =>
      diffDashboardContent(content([], before), content([], after)).map((c) => [
        c.setting,
        c.summary,
      ]);
    expect(summaries({}, { annotations: [note("Launch")] })).toEqual([
      ["annotations", 'Added the annotation "Launch"'],
    ]);
    expect(
      summaries(
        { annotations: [note("a"), note("b")] },
        { annotations: [note("a", { text: "edited" }), note("c")] },
      ),
    ).toEqual([
      ["annotations", "Changed annotations (1 added, 1 changed, 1 removed)"],
    ]);
    expect(
      diffDashboardContent(
        content([block("a")], { annotations: [note("n", { blockId: "a" })] }),
        content([], {
          annotations: [note("n", { blockId: "a", text: "edited" })],
        }),
      ).map((c) => c.type),
    ).toEqual(["block-removed"]);
  });
});

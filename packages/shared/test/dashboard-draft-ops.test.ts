import {
  applyDashboardDraftOp,
  DashboardBlockInterface,
  dashboardDraftChangeFromOp,
  DashboardVersionContent,
  offScreenDashboardWriteRejection,
  parseDashboardApiPath,
} from "../src/enterprise";

const block = (id: string, content = id): DashboardBlockInterface => ({
  organization: "org",
  id,
  uid: id,
  type: "markdown",
  title: id,
  description: "",
  content,
});
const ids = (c: DashboardVersionContent) => c.blocks.map((b) => b.id);
const base: DashboardVersionContent = {
  title: "T",
  blocks: [block("a"), block("b")],
};

describe("applyDashboardDraftOp", () => {
  it("adds a block at the end or at an index", () => {
    expect(
      ids(applyDashboardDraftOp(base, { op: "add-block", block: block("c") })),
    ).toEqual(["a", "b", "c"]);
    expect(
      ids(
        applyDashboardDraftOp(base, {
          op: "add-block",
          block: block("c"),
          index: 0,
        }),
      ),
    ).toEqual(["c", "a", "b"]);
  });

  it("updates and removes by id without touching the input", () => {
    const updated = applyDashboardDraftOp(base, {
      op: "update-block",
      block: block("b", "new"),
    });
    expect(updated.blocks[1]).toMatchObject({ id: "b", content: "new" });
    expect(
      ids(applyDashboardDraftOp(base, { op: "remove-block", blockId: "a" })),
    ).toEqual(["b"]);
    expect(base.blocks[1]).toMatchObject({ content: "b" });
    expect(ids(base)).toEqual(["a", "b"]);
  });

  it("changes settings and keeps the blocks", () => {
    const next = applyDashboardDraftOp(base, {
      op: "set-settings",
      settings: { title: "New" },
    });
    expect(next.title).toBe("New");
    expect(ids(next)).toEqual(["a", "b"]);
  });

  it("rejects a duplicate add and an unknown block", () => {
    expect(() =>
      applyDashboardDraftOp(base, { op: "add-block", block: block("a") }),
    ).toThrow("already exists");
    expect(() =>
      applyDashboardDraftOp(base, { op: "remove-block", blockId: "z" }),
    ).toThrow("not found");
  });
});

describe("dashboardDraftChangeFromOp", () => {
  it("names the kind of change and the block it touched", () => {
    expect(
      dashboardDraftChangeFromOp({ op: "add-block", block: block("c") }),
    ).toEqual({ type: "block-added", blockId: "c" });
    expect(
      dashboardDraftChangeFromOp({ op: "update-block", block: block("a") }),
    ).toEqual({ type: "block-edited", blockId: "a" });
    expect(
      dashboardDraftChangeFromOp({ op: "remove-block", blockId: "b" }),
    ).toEqual({ type: "block-removed", blockId: "b" });
    expect(
      dashboardDraftChangeFromOp({
        op: "set-settings",
        settings: { title: "New" },
      }),
    ).toEqual({ type: "settings" });
  });
});

describe("dashboard API paths", () => {
  it("classifies draft routes apart from the dashboard itself", () => {
    expect(parseDashboardApiPath("/api/v2/dashboards/dash_1")).toEqual({
      id: "dash_1",
    });
    for (const path of [
      "/api/v2/dashboards/dash_1/draft",
      "/api/v2/dashboards/dash_1/draft/blocks",
      "/v2/dashboards/dash_1/draft/blocks/dshblk_1?x=1",
    ]) {
      expect(parseDashboardApiPath(path)).toEqual({
        id: "dash_1",
        draft: "edit",
      });
    }
    expect(
      parseDashboardApiPath("/api/v2/dashboards/dash_1/draft/publish"),
    ).toEqual({ id: "dash_1", draft: "publish" });
    expect(parseDashboardApiPath("/api/v2/dashboards/dash_1/other")).toBeNull();
  });

  it("treats any write to another dashboard's draft as off screen", () => {
    const on = "/product-analytics/dashboards/dash_1";
    const blocks = (id: string) => `/api/v2/dashboards/${id}/draft/blocks`;
    expect(
      offScreenDashboardWriteRejection({
        method: "POST",
        path: blocks("dash_1"),
        currentPage: on,
      }),
    ).toBeUndefined();
    expect(
      offScreenDashboardWriteRejection({
        method: "POST",
        path: blocks("dash_2"),
        currentPage: on,
      }),
    ).toMatch(/dash_2/);
    expect(
      offScreenDashboardWriteRejection({
        method: "GET",
        path: "/api/v2/dashboards/dash_2/draft",
        currentPage: on,
      }),
    ).toBeUndefined();
  });
});

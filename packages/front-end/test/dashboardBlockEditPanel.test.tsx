import { act, renderHook } from "@testing-library/react";
import type { DashboardBlockInterface } from "shared/enterprise";
import {
  useStagedBlock,
  withSavedBlock,
  withStagedBlock,
} from "@/enterprise/components/Dashboards/DashboardBlockEditPanel";

const block = (id: string, title = id) =>
  ({ id, title, type: "markdown" }) as DashboardBlockInterface;

describe("useStagedBlock", () => {
  it("refuses another block while the open one has unsaved changes, and lets its own gear through", () => {
    const { result } = renderHook(() => useStagedBlock());
    act(() => result.current.open(block("a")));
    act(() => result.current.open(block("b")));
    expect(result.current.staged?.title).toBe("b");

    act(() => result.current.setStaged(block("b", "renamed")));
    act(() => result.current.open(block("a")));
    expect(result.current.staged?.title).toBe("renamed");
    expect(result.current.refused).toBeTruthy();

    act(() => result.current.open(block("b")));
    expect(result.current.staged?.title).toBe("renamed");
    expect(result.current.refused).toBeNull();

    act(() => result.current.open(block("a")));
    act(() => result.current.close());
    expect(result.current.refused).toBeNull();
    act(() => result.current.open(block("a")));
    expect(result.current.staged?.title).toBe("a");
  });
});

describe("withStagedBlock", () => {
  const at = (h: number, x = 0) => ({
    ...block("a"),
    layout: { x, y: 0, w: 12, h },
  });

  it("keeps a height the settings changed, at the place the grid has the block now", () => {
    const opened = at(4);
    expect(withStagedBlock([at(4, 12)], at(8), opened)[0].layout).toEqual({
      x: 12,
      y: 0,
      w: 12,
      h: 8,
    });
    // Resized in the grid while the settings left the height alone.
    expect(withStagedBlock([at(6)], opened, opened)[0].layout?.h).toBe(6);
  });
});

describe("withSavedBlock", () => {
  it("refuses to put the opened copy over a block someone changed since, but not over a move or new results", () => {
    const opened = { ...block("a"), layout: { x: 0, y: 0, w: 12, h: 4 } };
    const staged = { ...opened, title: "mine" };
    expect(() =>
      withSavedBlock([{ ...opened, title: "theirs" }], staged, opened),
    ).toThrow("changed after you opened");

    // Moved, refreshed, and enrolled in a dashboard filter turned on since.
    const moved = {
      ...opened,
      layout: { x: 12, y: 0, w: 12, h: 4 },
      snapshotId: "snp_new",
      globalControlSettings: { dateRange: true },
    } as DashboardBlockInterface;
    expect(withSavedBlock([moved], staged, opened)[0]).toMatchObject({
      title: "mine",
      layout: { x: 12 },
      globalControlSettings: { dateRange: true },
    });

    // The panel's own choice for one filter leaves another, turned on since, enrolled.
    const enrolled = (globalControlSettings: Record<string, boolean>) =>
      ({ ...opened, globalControlSettings }) as DashboardBlockInterface;
    expect(
      withSavedBlock(
        [enrolled({ dateRange: true, projects: true })],
        enrolled({ dateRange: false }),
        enrolled({ dateRange: true }),
      )[0],
    ).toMatchObject({
      globalControlSettings: { dateRange: false, projects: true },
    });
  });
});

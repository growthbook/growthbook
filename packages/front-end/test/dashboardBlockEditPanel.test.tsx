import { act, renderHook } from "@testing-library/react";
import type { DashboardBlockInterface } from "shared/enterprise";
import { useStagedBlock } from "@/enterprise/components/Dashboards/DashboardBlockEditPanel";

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

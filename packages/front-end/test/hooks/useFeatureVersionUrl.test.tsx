import { act, renderHook } from "@testing-library/react";
import { useRouter } from "next/router";
import { useState } from "react";
import { MinimalFeatureRevisionInterface } from "shared/types/feature-revision";
import { useFeatureVersionUrl } from "@/hooks/useFeatureVersionUrl";

vi.mock("next/router", () => ({ useRouter: vi.fn() }));

const list = (...versions: number[]) =>
  versions.map((version) => ({ version }) as MinimalFeatureRevisionInterface);

function renderAt(v: string) {
  const query: Record<string, string> = { fid: "f1", v };
  const push = vi.fn();
  vi.mocked(useRouter).mockImplementation(
    () =>
      ({
        isReady: true,
        pathname: "/features/[fid]",
        query: { ...query },
        push,
        replace: push,
      }) as unknown as ReturnType<typeof useRouter>,
  );
  const shown: (number | null)[] = [];
  const { result, rerender } = renderHook(
    ({ revisionList }) => {
      const [version, setVersion] = useState<number | null>(Number(v));
      shown.push(version);
      useFeatureVersionUrl({
        featureId: "f1",
        version,
        setVersion,
        revisionList,
      });
      return { version, setVersion };
    },
    { initialProps: { revisionList: list(60, 62) } },
  );
  return {
    result,
    shown,
    push,
    refreshList: () => rerender({ revisionList: list(60, 62) }),
    urlBecomes: (next: string) => {
      query.v = next;
      rerender({ revisionList: list(60, 62) });
    },
  };
}

describe("useFeatureVersionUrl", () => {
  it("stays on the new version when the list refreshes before the URL catches up", () => {
    const page = renderAt("60");
    act(() => page.result.current.setVersion(62));
    expect(page.push).toHaveBeenCalledTimes(1);
    page.refreshList();
    page.urlBecomes("62");
    expect(page.shown.slice(page.shown.indexOf(62))).not.toContain(60);
    expect(page.push).toHaveBeenCalledTimes(1);
  });

  it("follows the URL back to a version it has shown before", () => {
    const page = renderAt("60");
    act(() => page.result.current.setVersion(62));
    page.urlBecomes("62");
    page.urlBecomes("60");
    expect(page.result.current.version).toBe(60);
  });
});

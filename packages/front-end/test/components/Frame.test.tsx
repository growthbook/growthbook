import { render } from "@testing-library/react";
import { ComponentProps } from "react";
import Frame from "@/ui/Frame";

// jsdom does not load Radix's stylesheet, so the padding classes are the
// observable output. In that stylesheet `px`/`py` rules beat `p` rules, which
// is why a `p` class must never sit beside a default `px`/`py` class.
function paddingClasses(props: Omit<ComponentProps<typeof Frame>, "children">) {
  const { container } = render(<Frame {...props}>content</Frame>);
  const el = container.firstElementChild;
  if (!el) throw new Error("Frame rendered nothing");
  return [...el.classList].filter((c) => /rt-r-p[a-z]?-/.test(c)).sort();
}

describe("Frame padding", () => {
  it("uses the default padding when the caller sets none", () => {
    expect(paddingClasses({})).toEqual(["rt-r-px-6", "rt-r-py-5"]);
  });

  it("lets p replace the default on both axes", () => {
    expect(paddingClasses({ p: "3" })).toEqual(["rt-r-px-3", "rt-r-py-3"]);
  });

  it("lets a responsive p replace the default at every breakpoint it names", () => {
    expect(paddingClasses({ p: { initial: "4", md: "5" } })).toEqual([
      "md:rt-r-px-5",
      "md:rt-r-py-5",
      "rt-r-px-4",
      "rt-r-py-4",
    ]);
  });

  it("keeps the default below the first breakpoint a responsive p names", () => {
    expect(paddingClasses({ p: { md: "3" } })).toEqual([
      "md:rt-r-px-3",
      "md:rt-r-py-3",
      "rt-r-px-6",
      "rt-r-py-5",
    ]);
  });

  it("lets px and py override p, and side props sit on top", () => {
    expect(paddingClasses({ p: "5", px: "2", pb: "3" })).toEqual([
      "rt-r-pb-3",
      "rt-r-px-2",
      "rt-r-py-5",
    ]);
  });

  it("keeps p below the first breakpoint a responsive px names", () => {
    expect(paddingClasses({ p: "3", px: { md: "2" } })).toEqual([
      "md:rt-r-px-2",
      "rt-r-px-3",
      "rt-r-py-3",
    ]);
  });

  it("lets a responsive px win over p from its first breakpoint up", () => {
    expect(
      paddingClasses({ p: { initial: "4", md: "5" }, px: { sm: "2" } }),
    ).toEqual(["md:rt-r-py-5", "rt-r-px-4", "rt-r-py-4", "sm:rt-r-px-2"]);
  });
});

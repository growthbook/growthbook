import { CSSProperties, useEffect, useState } from "react";

// How far an on-screen keyboard covers the bottom of the window, and how much
// of it is left, as the vars a sheet (ui/_sheet.scss) uses to sit above it.
export default function useVisibleViewport(
  active: boolean,
): CSSProperties | undefined {
  const [viewport, setViewport] = useState<{
    inset: number;
    height: number;
  } | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!active || !vv) return;
    const place = () =>
      setViewport({
        inset: Math.max(
          0,
          Math.round(window.innerHeight - vv.height - vv.offsetTop),
        ),
        height: Math.round(vv.height),
      });
    place();
    vv.addEventListener("resize", place);
    vv.addEventListener("scroll", place);
    return () => {
      vv.removeEventListener("resize", place);
      vv.removeEventListener("scroll", place);
      setViewport(null);
    };
  }, [active]);
  return viewport
    ? ({
        "--sheet-keyboard-inset": `${viewport.inset}px`,
        "--sheet-viewport-height": `${viewport.height}px`,
      } as CSSProperties)
    : undefined;
}

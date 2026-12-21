import { RefObject, useLayoutEffect, useState } from "react";

// A JSON editor is comfortable in a value cell this wide.
const INLINE_MIN_WIDTH_PX = 480;

// Whether a JSON editor goes under its row, at the row's width, because the
// value cell is too narrow for it.
export default function useEditorBelow(
  valueCell: RefObject<HTMLElement | null>,
  hasJsonEditor: boolean,
): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const cell = valueCell.current;
    if (!hasJsonEditor || !cell) return;
    const measure = () => setNarrow(cell.clientWidth < INLINE_MIN_WIDTH_PX);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(cell);
    return () => observer.disconnect();
  }, [valueCell, hasJsonEditor]);
  return hasJsonEditor && narrow;
}

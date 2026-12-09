import { useLayoutEffect, useState } from "react";

// Narrow, a details page's buttons sit beside its name and menu while they
// fit; once they'd wrap, data-stacked gives them a row of their own under
// both (see .details-title-bar in global.scss).
export default function useStackedTitleBar() {
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!bar) return;
    const update = () => {
      bar.removeAttribute("data-stacked");
      const title = bar.querySelector(".details-title");
      const buttons = bar.querySelector(
        ".details-title-row > :not(.details-title)",
      );
      if (
        title &&
        buttons &&
        buttons.getBoundingClientRect().top >=
          title.getBoundingClientRect().bottom
      ) {
        bar.setAttribute("data-stacked", "");
      }
    };
    update();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    });
    observer.observe(bar);
    bar
      .querySelectorAll(".details-title-row, .details-title")
      .forEach((el) => observer.observe(el));
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [bar]);
  return setBar;
}

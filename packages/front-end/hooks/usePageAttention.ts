import { useEffect, useState } from "react";

// No pointer or keyboard input for this long counts as idle
const IDLE_AFTER_MS = 60_000;

/**
 * "away": the tab is hidden or the window unfocused. "idle": focused, but no
 * recent input. "active" otherwise.
 */
export type PageAttention = "active" | "idle" | "away";

/** Whether someone is looking at the page, for pausing or slowing polling. */
export default function usePageAttention(): PageAttention {
  const [attention, setAttention] = useState<PageAttention>("active");

  useEffect(() => {
    let lastInput = Date.now();
    let current: PageAttention = "active";
    const update = () => {
      const next: PageAttention =
        document.visibilityState !== "visible" || !document.hasFocus()
          ? "away"
          : Date.now() - lastInput > IDLE_AFTER_MS
            ? "idle"
            : "active";
      // Set state only on changes, so mouse movement doesn't re-render
      if (next !== current) {
        current = next;
        setAttention(next);
      }
    };
    const onInput = () => {
      lastInput = Date.now();
      update();
    };

    const inputEvents = ["pointermove", "pointerdown", "keydown", "wheel"];
    inputEvents.forEach((e) =>
      window.addEventListener(e, onInput, { passive: true }),
    );
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    document.addEventListener("visibilitychange", update);
    const timer = setInterval(update, 5000);
    update();

    return () => {
      inputEvents.forEach((e) => window.removeEventListener(e, onInput));
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      document.removeEventListener("visibilitychange", update);
      clearInterval(timer);
    };
  }, []);

  return attention;
}

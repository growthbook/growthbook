import { RefObject, useEffect } from "react";

const GUTTER = 8;

// Keeps the autocomplete dropdown at the caret but inside the textarea, or
// the viewport when the textarea is narrower than the dropdown. The library
// otherwise flips a dropdown near the page edge to end at the caret, which in
// a narrow side panel pushes it over the page content.
export function useClampedAutocomplete(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  enabled: boolean,
  remountKey: string,
) {
  useEffect(() => {
    const container = textareaRef.current?.parentElement;
    if (!enabled || !container) return;
    let written = "";
    const clamp = () => {
      const dropdown =
        container.querySelector<HTMLElement>(".rta__autocomplete");
      const textarea = textareaRef.current;
      const parent = dropdown?.offsetParent;
      if (!dropdown || !textarea || !parent) return;
      if (dropdown.style.left === written) return;
      const left = parseFloat(dropdown.style.left) || 0;
      const width = dropdown.offsetWidth;
      const caret = dropdown.classList.contains("rta__autocomplete--left")
        ? left + width
        : left;
      const origin = parent.getBoundingClientRect().left;
      const bounds = textarea.getBoundingClientRect();
      let x = Math.max(
        Math.min(origin + caret, bounds.right - width),
        bounds.left,
      );
      x = Math.max(Math.min(x, window.innerWidth - GUTTER - width), GUTTER);
      written = `${Math.round(x - origin)}px`;
      dropdown.style.left = written;
    };
    const observer = new MutationObserver(clamp);
    observer.observe(container, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["style", "class"],
    });
    return () => observer.disconnect();
  }, [textareaRef, enabled, remountKey]);
}

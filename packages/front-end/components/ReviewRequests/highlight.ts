import type { ReviewAnchor } from "shared/validators";

export function commentDomId(id: string): string {
  return `review-comment-${id}`;
}

// Scrolls an element into view and outlines it for a couple of seconds.
export function flashElement(el: HTMLElement): void {
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.style.outline = "2px solid var(--violet-8)";
  el.style.outlineOffset = "2px";
  window.setTimeout(() => {
    el.style.outline = "";
    el.style.outlineOffset = "";
  }, 2000);
}

// Lands on a deep-linked comment: its card, or its header line.
export function flashComment(id: string): boolean {
  const el = document.getElementById(commentDomId(id));
  if (!el) return false;
  flashElement(el.querySelector<HTMLElement>("[data-comment-card]") ?? el);
  return true;
}

// "Show in Changes": the anchored rule's card, else its environment, else
// the Changes section.
export function revealInChanges(anchor: ReviewAnchor): void {
  const find = (selector: string) =>
    document.querySelector<HTMLElement>(selector);
  const target = (value: string) =>
    `[data-review-target="${CSS.escape(value)}"]`;
  let el: HTMLElement | null = null;
  if (anchor.type === "rule") {
    const rule = `[data-review-rule="${CSS.escape(anchor.ruleId)}"]`;
    el =
      find(`${target(`env:${anchor.env}`)} ${rule}`) ??
      find(rule) ??
      find(target(`env:${anchor.env}`));
  } else if (anchor.type === "field") {
    el = find(target(`field:${anchor.field}`));
  } else if (anchor.type === "path") {
    el = find(target(`path:${anchor.path}`));
  }
  el ??= find(target("changes"));
  if (el) flashElement(el);
}

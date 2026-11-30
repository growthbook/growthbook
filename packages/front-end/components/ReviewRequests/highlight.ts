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

const find = (selector: string) =>
  document.querySelector<HTMLElement>(selector);
const target = (value: string) => `[data-review-target="${CSS.escape(value)}"]`;

// The anchored change itself, once Changes has drawn it.
function changeElement(anchor: ReviewAnchor): HTMLElement | null {
  if (anchor.type === "rule") {
    const rule = `[data-review-rule="${CSS.escape(anchor.ruleId)}"]`;
    return find(`${target(`env:${anchor.env}`)} ${rule}`) ?? find(rule);
  }
  if (anchor.type === "field") return find(target(`field:${anchor.field}`));
  if (anchor.type === "path") return find(target(`path:${anchor.path}`));
  return null;
}

// "Show in Changes": the anchored rule's card, else its environment, else
// the Changes section.
export function revealInChanges(anchor: ReviewAnchor): void {
  const el =
    changeElement(anchor) ??
    (anchor.type === "rule" ? find(target(`env:${anchor.env}`)) : null) ??
    find(target("changes"));
  if (el) flashElement(el);
}

// The same, for a link: Changes loads on its own, so wait a few seconds for
// the change to be drawn. One never drawn (inside a collapsed group) leaves
// the page where it is. Returns a cancel.
export function revealWhenDrawn(anchor: ReviewAnchor): () => void {
  const until = Date.now() + 8000;
  let timer = 0;
  const tick = () => {
    const el = changeElement(anchor);
    if (el) flashElement(el);
    else if (Date.now() < until) timer = window.setTimeout(tick, 200);
  };
  timer = window.setTimeout(tick, 200);
  return () => window.clearTimeout(timer);
}

import type { ReviewAnchor } from "shared/validators";
import {
  fieldPath,
  pathAncestors,
  pathSegments,
  ruleFieldAncestors,
} from "./diffAnchors";

export function commentDomId(id: string): string {
  return `review-comment-${id}`;
}

export function flashElement(el: HTMLElement): void {
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.style.outline = "2px solid var(--violet-8)";
  el.style.outlineOffset = "2px";
  window.setTimeout(() => {
    el.style.outline = "";
    el.style.outlineOffset = "";
  }, 2000);
}

export function flashComment(id: string): boolean {
  const el = document.getElementById(commentDomId(id));
  if (!el) return false;
  flashElement(el.querySelector<HTMLElement>("[data-comment-card]") ?? el);
  return true;
}

const find = (selector: string) =>
  document.querySelector<HTMLElement>(selector);
const target = (value: string) => `[data-review-target="${CSS.escape(value)}"]`;

export function changeElement(anchor: ReviewAnchor): HTMLElement | null {
  if (anchor.type === "rule") {
    const rule = `[data-review-rule="${CSS.escape(anchor.ruleId)}"]`;
    const card = find(`${target(`env:${anchor.env}`)} ${rule}`) ?? find(rule);
    // A nested setting is shown with the nearest one that has a row.
    const row = anchor.field
      ? ruleFieldAncestors(anchor.field)
          .map((f) =>
            card?.querySelector<HTMLElement>(target(`rule-field:${f}`)),
          )
          .find((el) => el)
      : null;
    return row ?? card;
  }
  if (anchor.type === "field") {
    return (
      find(target(`field:${anchor.field}`)) ??
      find(target(`path:${fieldPath(anchor.field)}`))
    );
  }
  if (anchor.type === "path") {
    // A path inside a change is shown with the change, when it has no line
    // of its own: the nearest path above it, else its Feature Flag field.
    for (const path of pathAncestors(anchor.path)) {
      const el = find(target(`path:${path}`));
      if (el) return el;
    }
    const field = pathSegments(anchor.path)[0];
    if (field) return find(target(`field:${field}`));
  }
  return null;
}

export function revealInChanges(anchor: ReviewAnchor): void {
  const el =
    changeElement(anchor) ??
    (anchor.type === "rule" ? find(target(`env:${anchor.env}`)) : null) ??
    find(target("changes"));
  if (el) flashElement(el);
}

// Changes loads on its own, so wait a few seconds for the change to be drawn.
// One never drawn (inside a collapsed group) leaves the page where it is.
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

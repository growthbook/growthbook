import type { ReviewAnchor } from "shared/validators";
import { prefersReducedMotion } from "@/components/Layout/dom";
import {
  fieldPath,
  pathAncestors,
  pathSegments,
  ruleFieldAncestors,
} from "./diffAnchors";

export function commentDomId(id: string): string {
  return `review-comment-${id}`;
}

function flashElement(el: HTMLElement): void {
  el.scrollIntoView({
    behavior: prefersReducedMotion() ? "auto" : "smooth",
    block: "center",
  });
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
    const card = find(`[data-review-rule="${CSS.escape(anchor.ruleId)}"]`);
    if (!card || !anchor.field) return card;
    for (const f of ruleFieldAncestors(anchor.field)) {
      const row = card.querySelector<HTMLElement>(target(`rule-field:${f}`));
      if (row) return row;
    }
    return card;
  }
  if (anchor.type === "field") {
    return (
      find(target(`field:${anchor.field}`)) ??
      find(target(`path:${fieldPath(anchor.field)}`))
    );
  }
  if (anchor.type === "path") {
    for (const path of pathAncestors(anchor.path)) {
      const el = find(target(`path:${path}`));
      if (el) return el;
    }
    const field = pathSegments(anchor.path)[0];
    if (field) return find(target(`field:${field}`));
  }
  return null;
}

// Changes loads on its own, and one inside a collapsed group is never drawn.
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

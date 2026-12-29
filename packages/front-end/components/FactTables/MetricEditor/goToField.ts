import { prefersReducedMotion } from "@/components/Layout/dom";

// Scrolls to a field, focuses it and flashes it, waiting up to `frames` for it
// to render (a pencil may have only just opened editing).
export function goToField(id: string, frames = 30): void {
  const field = document.getElementById(id);
  if (!field) {
    if (frames) requestAnimationFrame(() => goToField(id, frames - 1));
    return;
  }
  field.scrollIntoView({
    block: "center",
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
  field.focus({ preventScroll: true });
  // Restarts a flash already running.
  field.classList.remove("gb-field-flash");
  void field.offsetWidth;
  field.classList.add("gb-field-flash");
  setTimeout(() => field.classList.remove("gb-field-flash"), 1800);
}

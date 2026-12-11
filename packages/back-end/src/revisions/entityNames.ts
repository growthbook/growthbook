import type { RevisionTargetType } from "shared/enterprise";

export type RevisionedEntityType = RevisionTargetType | "feature";

// User-facing entity noun per the copy glossary: first-class resources are
// Title Case. Kept in one place so every message naming an entity agrees.
export function displayEntityName(entityType: RevisionedEntityType): string {
  switch (entityType) {
    case "feature":
      return "Feature Flag";
    case "saved-group":
      return "Saved Group";
    case "config":
      return "Config";
    case "constant":
      return "Constant";
    case "sdk-connection":
      return "SDK Connection";
    case "dashboard":
      return "Dashboard";
    default:
      return entityType;
  }
}

import {
  getDraftAffectedEnvironments,
  getRulesForEnvironment,
  liveRevisionFromFeature,
  type RevisionFields,
} from "shared/util";
import { entityPublishFootprint } from "shared/enterprise";
import type { FeatureInterface } from "shared/types/feature";

// Display footprints for review lists and pages. Publish authority is still
// decided by the publish flows; these only say where a draft lands.

export function featureDraftEnvironments(
  feature: FeatureInterface,
  draft: Partial<RevisionFields>,
  environmentIds: string[],
): string[] {
  const live = liveRevisionFromFeature(
    { version: feature.version, defaultValue: feature.defaultValue, rules: [] },
    feature,
  );
  const affected = getDraftAffectedEnvironments(
    {
      ...live,
      ...Object.fromEntries(
        Object.entries(draft).filter(([, v]) => v !== undefined),
      ),
    },
    live,
    environmentIds,
  );
  return affected === "all"
    ? environmentIds
    : environmentIds.filter((env) => affected.includes(env));
}

// Saved Groups bind to no environment; Constants and Configs name theirs.
export function genericDraftEnvironments(
  type: string,
  snapshot: unknown,
  proposedChanges: unknown,
  environmentIds: string[],
): string[] {
  const footprint = entityPublishFootprint(type, snapshot, proposedChanges);
  if (!footprint || footprint.scope === "unscoped") return [];
  if (footprint.scope === "everywhere") return environmentIds;
  return footprint.environments;
}

const RULE_LABELS: Record<string, string> = {
  force: "force",
  rollout: "rollout",
  experiment: "experiment",
  "experiment-ref": "experiment",
  "contextual-bandit-ref": "bandit",
  "safe-rollout": "safe rollout",
};

// "No rules", "1 rule · force", "3 rules · force, rollout"
export function ruleSummary(
  rules: { type: string; enabled?: boolean }[],
): string {
  const active = rules.filter((r) => r.enabled !== false);
  if (!active.length) return "No rules";
  const kinds = [...new Set(active.map((r) => RULE_LABELS[r.type] ?? r.type))];
  return `${active.length} ${active.length === 1 ? "rule" : "rules"} · ${kinds.join(", ")}`;
}

export type LiveEnvironment = { id: string; enabled: boolean; rules: string };

export function liveEnvironments(
  feature: Pick<FeatureInterface, "environmentSettings" | "rules">,
  environmentIds: string[],
): LiveEnvironment[] {
  const rules = feature.rules ?? [];
  return environmentIds.map((id) => ({
    id,
    enabled: !!feature.environmentSettings?.[id]?.enabled,
    rules: ruleSummary(getRulesForEnvironment(rules, id)),
  }));
}

function clip(text: string, max = 60): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// One line about what is live on a generic entity.
export function liveTargetSummary(
  entity: Record<string, unknown> | null,
): string | null {
  if (!entity) return null;
  const values = entity.values;
  if (Array.isArray(values)) {
    return `${values.length} ${values.length === 1 ? "value" : "values"}${
      typeof entity.attributeKey === "string" && entity.attributeKey
        ? ` on ${entity.attributeKey}`
        : ""
    }`;
  }
  if (typeof entity.condition === "string" && entity.condition) {
    return `Condition ${clip(entity.condition)}`;
  }
  if (entity.value !== undefined && entity.value !== null) {
    const value =
      typeof entity.value === "string"
        ? entity.value
        : JSON.stringify(entity.value);
    return `Value ${clip(value)}`;
  }
  return null;
}

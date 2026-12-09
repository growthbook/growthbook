import type { FeatureRule } from "shared/types/feature";
import Badge from "@/ui/Badge";
import type { RuleStatus } from "./ruleDiff";

export const RULE_TYPE_LABEL: Record<FeatureRule["type"], string> = {
  force: "Force rule",
  rollout: "Percentage rollout",
  experiment: "Experiment",
  "experiment-ref": "Experiment",
  "contextual-bandit-ref": "Contextual Bandit",
  "safe-rollout": "Safe rollout",
};

const STATUS_PILL: Partial<
  Record<
    RuleStatus,
    { label: string; color: "orange" | "green" | "red" | "gray" }
  >
> = {
  changed: { label: "Changed", color: "orange" },
  new: { label: "New", color: "green" },
  removed: { label: "Removed", color: "red" },
  moved: { label: "Moved", color: "gray" },
};

export function StatusPill({ status }: { status: RuleStatus }) {
  const pill = STATUS_PILL[status];
  if (!pill) return null;
  return (
    <Badge label={pill.label} color={pill.color} size="xs" radius="small" />
  );
}

import {
  isSavedExplorationPopulation,
  type ExplorationConfig,
} from "shared/validators";

// Coarse, so failures group without sending the warehouse's message text.
const ERROR_KIND_PATTERNS: [ExplorationErrorKind, RegExp][] = [
  ["timeout", /time ?out|timed out|statement_timeout|canceling statement/i],
  [
    "permission",
    /permission denied|access denied|not authorized|unauthorized|insufficient privileges|forbidden/i,
  ],
  [
    "not_found",
    /not found|does not exist|doesn't exist|unknown (table|column)/i,
  ],
  ["syntax", /syntax error/i],
];

export type ExplorationErrorKind =
  | "client_timeout"
  | "timeout"
  | "permission"
  | "not_found"
  | "syntax"
  | "other";

export function getExplorationErrorKind(
  message: string,
  timedOut: boolean,
): ExplorationErrorKind {
  if (timedOut) return "client_timeout";
  return ERROR_KIND_PATTERNS.find(([, re]) => re.test(message))?.[0] ?? "other";
}

export type ExplorationPopulationScope = "saved" | "ad_hoc" | "none";

export function getExplorationPopulationScope(
  config: ExplorationConfig,
): ExplorationPopulationScope {
  if (config.dataset.type !== "metric" || !config.dataset.population) {
    return "none";
  }
  return isSavedExplorationPopulation(config.dataset.population)
    ? "saved"
    : "ad_hoc";
}

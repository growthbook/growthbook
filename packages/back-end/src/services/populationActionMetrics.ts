import { ZodError } from "zod";
import {
  type ExplorationConfig,
  isSavedExplorationPopulation,
} from "shared/validators";
import { metrics } from "back-end/src/util/metrics";

// The Datadog dashboard and monitors for Populations filter on these exact
// tag names and values.
type PopulationAction =
  | "create"
  | "update"
  | "delete"
  | "preview"
  | "scoped_exploration"
  | "import";

export type PopulationErrorKind =
  | "timeout"
  | "validation"
  | "not_found"
  | "permission"
  | "limit"
  | "warehouse_error"
  | "internal";

export type ImportStage =
  | "start"
  | "queue"
  | "job_lost"
  | "setup"
  | "query"
  | "csv_limit"
  | "csv_write"
  | "publish";

export type PopulationActionFailure = {
  errorKind: PopulationErrorKind;
  stage?: ImportStage;
};

export type ImportFailure = Required<PopulationActionFailure>;

// ClickHouse's TIMEOUT_EXCEEDED (code 159) and its client's socket timeout.
const WAREHOUSE_TIMEOUT_MESSAGES = ["Timeout exceeded", "Timeout error."];

/** A failed warehouse query's kind, from the error message we keep for it. */
export function warehouseErrorKind(
  message: string,
): "timeout" | "warehouse_error" {
  return WAREHOUSE_TIMEOUT_MESSAGES.some((text) => message.includes(text))
    ? "timeout"
    : "warehouse_error";
}

const ERROR_KIND_BY_HTTP_STATUS: Record<number, PopulationErrorKind> = {
  400: "validation",
  401: "permission",
  403: "permission",
  404: "not_found",
  409: "limit",
  429: "limit",
};

/** The kind of an error our own code threw, from its HTTP status. */
export function thrownErrorKind(e: unknown): PopulationErrorKind {
  if (e instanceof ZodError) return "validation";
  const status =
    e instanceof Error && "status" in e && typeof e.status === "number"
      ? e.status
      : null;
  return (status !== null && ERROR_KIND_BY_HTTP_STATUS[status]) || "internal";
}

/** Counts one Population action that ended; `failure` is null on success. */
export function countPopulationAction(
  action: PopulationAction,
  datasourceType: string | null,
  failure: PopulationActionFailure | null,
): void {
  metrics.getCounter("populations.actions").increment({
    action,
    datasource_type: datasourceType ?? "unknown",
    outcome: failure ? "error" : "success",
    ...(failure ? { error_kind: failure.errorKind } : {}),
    ...(failure?.stage ? { stage: failure.stage } : {}),
  });
}

/** The Population action a Product Analytics exploration is, if any. */
export function getExplorationPopulationAction(
  config: ExplorationConfig,
): "preview" | "scoped_exploration" | null {
  const dataset = config.dataset;
  if (dataset?.type === "population") return "preview";
  if (
    dataset?.type === "metric" &&
    dataset.population &&
    isSavedExplorationPopulation(dataset.population)
  ) {
    return "scoped_exploration";
  }
  return null;
}

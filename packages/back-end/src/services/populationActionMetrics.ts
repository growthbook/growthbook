import { ZodError } from "zod";
import {
  type ExplorationConfig,
  isSavedExplorationPopulation,
} from "shared/validators";
import type { QueryRunnerFailureCause } from "shared/types/query";
import { metrics } from "back-end/src/util/metrics";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";

// The Datadog dashboard and monitors for Populations filter on these exact
// tag names and values.
type ExplorationAction = "preview" | "scoped_exploration";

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

type ExplorationFailure = { errorKind: PopulationErrorKind };

export type ImportFailure = ExplorationFailure & { stage: ImportStage };

// ClickHouse's TIMEOUT_EXCEEDED (code 159) and its client's socket timeout.
const WAREHOUSE_TIMEOUT_MESSAGES = ["Timeout exceeded", "Timeout error."];

export function warehouseErrorKind(
  message: string,
): "timeout" | "warehouse_error" {
  return WAREHOUSE_TIMEOUT_MESSAGES.some((text) => message.includes(text))
    ? "timeout"
    : "warehouse_error";
}

export function runnerErrorKind(
  failureCause: QueryRunnerFailureCause | undefined,
  error: string,
): PopulationErrorKind {
  return failureCause === "query" ? warehouseErrorKind(error) : "internal";
}

const ERROR_KIND_BY_HTTP_STATUS: Record<number, PopulationErrorKind> = {
  400: "validation",
  401: "permission",
  403: "permission",
  404: "not_found",
  409: "limit",
  429: "limit",
};

export function thrownErrorKind(e: unknown): PopulationErrorKind {
  if (e instanceof ZodError) return "validation";
  const status =
    e instanceof Error && "status" in e && typeof e.status === "number"
      ? e.status
      : null;
  return (status !== null && ERROR_KIND_BY_HTTP_STATUS[status]) || "internal";
}

export function countPopulationAction(
  action: "import",
  datasourceType: string | null,
  failure: ImportFailure | null,
): void;
export function countPopulationAction(
  action: ExplorationAction,
  datasourceType: string | null,
  failure: ExplorationFailure | null,
): void;
export function countPopulationAction(
  action: ExplorationAction | "import",
  datasourceType: string | null,
  failure: ExplorationFailure | ImportFailure | null,
): void {
  metrics.getCounter("populations.actions").increment({
    action,
    datasource_type: datasourceType ?? "unknown",
    outcome: failure ? "error" : "success",
    ...(failure ? { error_kind: failure.errorKind } : {}),
    ...(failure && "stage" in failure ? { stage: failure.stage } : {}),
  });
}

export function getExplorationPopulationAction(
  config: ExplorationConfig,
): ExplorationAction | null {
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

export type ExplorationCount = ReturnType<typeof countExploration>;

// For a request that may end before a query runner takes over the count.
export function countExploration(config: ExplorationConfig) {
  const action = getExplorationPopulationAction(config);
  let datasourceType: string | null = null;
  return {
    setDatasourceType(type: string) {
      datasourceType = type;
    },
    succeeded() {
      if (action) countPopulationAction(action, datasourceType, null);
    },
    failed(e: unknown) {
      if (action) {
        countPopulationAction(action, datasourceType, {
          errorKind: thrownErrorKind(e),
        });
      }
    },
  };
}

export async function countReapedExploration(run: {
  organization: string;
  config?: ExplorationConfig;
  datasource?: string;
}): Promise<void> {
  const action = run.config ? getExplorationPopulationAction(run.config) : null;
  if (!action) return;
  const context = await getContextForAgendaJobByOrgId(run.organization);
  const datasource = run.datasource
    ? await getDataSourceById(context, run.datasource)
    : null;
  countPopulationAction(action, datasource?.type ?? null, {
    errorKind: "internal",
  });
}

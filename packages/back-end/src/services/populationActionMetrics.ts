import { ZodError } from "zod";
import {
  type ExplorationConfig,
  isSavedExplorationPopulation,
} from "shared/validators";
import type { QueryRunnerFailureCause } from "shared/types/query";
import { metrics } from "back-end/src/util/metrics";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";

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

// A request's count until it ends, or until a record that something else
// counts when it ends exists.
export type PendingCount = {
  setDatasourceType(type: string): void;
  handOff(): void;
  succeeded(): void;
  failed(e: unknown): void;
};

function pendingCount(
  record: (
    datasourceType: string | null,
    thrown: { e: unknown } | null,
  ) => void,
): PendingCount {
  let datasourceType: string | null = null;
  let counted = false;
  const once = (thrown: { e: unknown } | null) => {
    if (counted) return;
    counted = true;
    record(datasourceType, thrown);
  };
  return {
    setDatasourceType: (type) => {
      datasourceType = type;
    },
    handOff: () => {
      counted = true;
    },
    succeeded: () => once(null),
    failed: (e) => once({ e }),
  };
}

export function countExploration(config: ExplorationConfig): PendingCount {
  const action = getExplorationPopulationAction(config);
  return pendingCount((datasourceType, thrown) => {
    if (!action) return;
    countPopulationAction(
      action,
      datasourceType,
      thrown && { errorKind: thrownErrorKind(thrown.e) },
    );
  });
}

export function countImportStart(): PendingCount {
  return pendingCount((datasourceType, thrown) => {
    if (!thrown) return;
    countPopulationAction("import", datasourceType, {
      stage: "start",
      errorKind: thrownErrorKind(thrown.e),
    });
  });
}

export async function countReapedExploration(run: {
  organization: string;
  config?: ExplorationConfig;
  datasource?: string;
}): Promise<void> {
  const action = run.config ? getExplorationPopulationAction(run.config) : null;
  if (!action) return;
  const context = await getContextForAgendaJobByOrgId(run.organization);
  const datasourceId = run.datasource ?? "";
  await context.populateForeignRefs({ datasource: [datasourceId] });
  const datasource = context.foreignRefs.datasource.get(datasourceId);
  countPopulationAction(action, datasource?.type ?? null, {
    errorKind: "internal",
  });
}

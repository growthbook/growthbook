import type { CreateFactTableProps } from "shared/types/fact-table";
import {
  MODEL_CALLS_TABLE_ID,
  SPANS_TABLE_ID,
  spansQuery,
  modelCallsQuery,
  type TraceMapping,
  TRACE_PATH,
} from "shared/nativeTraces";
import { z } from "zod";
import type { getCreateMetricPropsFromBody } from "back-end/src/api/fact-metrics/postFactMetric";

const path = z.string().trim().max(128).regex(TRACE_PATH).optional();
export const traceMappingSchema = z
  .object({
    user: path,
    conversation: path,
    scope: z.string().trim().min(1).max(512).optional(),
  })
  .strict();

export function traceTables(
  datasource: string,
  projects: string[],
  mapping: TraceMapping,
  hasAi: boolean,
): CreateFactTableProps[] {
  const base = {
    datasource,
    projects,
    owner: "",
    tags: [],
    managedBy: "api" as const,
    userIdTypes: ["user_id"],
    eventName: "",
    timestampColumn: "timestamp",
    tableType: "model" as const,
  };
  function columns(strings: string[], numbers: string[]) {
    return [
      { column: "timestamp", datatype: "date" as const },
      ...[
        "trace_id",
        "span_id",
        "user_id",
        "session_id",
        "environment",
        "scope",
        ...strings,
      ].map((column) => ({ column, datatype: "string" as const })),
      ...["latency_ms", "normalization_version", ...numbers].map((column) => ({
        column,
        datatype: "number" as const,
        ...(column === "latency_ms"
          ? { numberFormat: "time:milliseconds" as const }
          : {}),
      })),
    ];
  }
  const spans: CreateFactTableProps = {
    ...base,
    id: SPANS_TABLE_ID,
    name: "Spans",
    description:
      "One row per observed span across services and instrumentation libraries.",
    sql: spansQuery(mapping),
    columns: columns(
      [
        "parent_span_id",
        "service",
        "span_name",
        "span_kind",
        "category",
        "status_code",
        "http_method",
        "http_route",
        "db_system",
        "db_operation",
        "rpc_system",
        "rpc_method",
        "messaging_system",
        "deployment_environment",
        "operation",
      ],
      ["http_status_code"],
    ),
  };
  if (!hasAi) return [spans];
  return [
    spans,
    {
      ...base,
      id: MODEL_CALLS_TABLE_ID,
      name: "Model Calls",
      description:
        "Observed model attempts. Repeated response IDs may indicate duplicate instrumentation. Missing or disputed token totals are null.",
      sql: modelCallsQuery(mapping),
      columns: columns(
        ["provider", "model", "status_code"],
        [
          "input_tokens",
          "output_tokens",
          "total_tokens",
          "usage_conflict",
          "repeated_response_id",
        ],
      ),
    },
  ];
}

type TraceMetric = Parameters<typeof getCreateMetricPropsFromBody>[0] & {
  id: string;
};

/** Starter metrics, created once with the Model Calls table. */
export function modelCallMetrics(projects: string[]): TraceMetric[] {
  const factTableId = MODEL_CALLS_TABLE_ID;
  const calls = { factTableId, column: "$$count" };
  return [
    {
      id: "fact__ch_llm_calls_per_user",
      name: "LLM calls per user",
      projects,
      metricType: "mean",
      numerator: calls,
    },
    {
      id: "fact__ch_llm_error_rate",
      name: "LLM error rate",
      projects,
      metricType: "ratio",
      inverse: true,
      numerator: {
        ...calls,
        rowFilters: [
          { column: "status_code", operator: "=", values: ["Error"] },
        ],
      },
      denominator: calls,
    },
    {
      id: "fact__ch_llm_p95_latency",
      name: "p95 LLM latency",
      projects,
      metricType: "quantile",
      inverse: true,
      quantileSettings: { type: "event", quantile: 0.95, ignoreZeros: false },
      numerator: { factTableId, column: "latency_ms" },
    },
    {
      id: "fact__ch_llm_tokens_per_call",
      name: "Tokens per LLM call",
      projects,
      metricType: "ratio",
      inverse: true,
      numerator: { factTableId, column: "total_tokens" },
      // Calls that didn't report usage would pull the average down.
      denominator: {
        ...calls,
        rowFilters: [{ column: "total_tokens", operator: "not_null" }],
      },
    },
  ];
}

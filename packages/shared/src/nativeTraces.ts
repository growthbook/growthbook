export const SPANS_TABLE_ID = "ch_spans";
export const MODEL_CALLS_TABLE_ID = "ch_model_calls";
export const TRACE_PATH =
  /^[-a-zA-Z_][a-zA-Z0-9_-]*(\.[a-zA-Z_][a-zA-Z0-9_-]*)*$/;
export type TraceHealth = {
  receivedAt?: number;
  loadedAt?: number;
  processedThrough?: number;
  aiAt?: number;
  badRequests?: number;
  rejectedSpans?: number;
  missingBodies?: number;
  lastFailureAt?: number;
};
export type TraceMapping = {
  user?: string;
  conversation?: string;
  scope?: string;
};
export type TraceSelection = {
  traceId: string;
  environment: string;
  spanId?: string;
};

function literal(value: string) {
  const hex = Array.from(new TextEncoder().encode(value), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return "unhex('" + hex + "')";
}

function identifier(path: string | undefined, fallback: string) {
  if (!path) return fallback;
  if (path.length > 128 || !TRACE_PATH.test(path))
    throw new Error("Use a dotted attribute name such as app.user_id.");
  const column =
    "Attributes." +
    path
      .split(".")
      .map((k) => "`" + k + "`")
      .join(".");
  const raw = "JSONExtractRaw(FullSpan, 'SpanAttributes', '" + path + "')";
  return `if(has(TruncatedKeys, '${path}'),
    if(match(${raw}, '^-?[0-9]+$'), ${raw}, JSONExtractString(FullSpan, 'SpanAttributes', '${path}')),
    if(dynamicType(${column}) IN ('String','UInt64','Int64'), ifNull(toString(${column}), ''), ''))`;
}

const trace = "Organization, Environment, TraceId";
const identity = trace + ", SpanId";
const rank = `NormalizationVersion DESC, (ContentStatus != 'partial') DESC,
  (ReportedInputTokens IS NOT NULL AND ReportedOutputTokens IS NOT NULL) DESC,
  InsertedAt DESC, cityHash64(tuple(ParentSpanId,Timestamp,Duration,Provider,ProviderResponseId,RequestModel,ResponseModel,StatusCode,ScopeName,ReportedInputTokens,ReportedOutputTokens,ReportedTotalTokens,QualityFlags)) DESC`;

export function traceQuery(selection?: TraceSelection) {
  const where = selection
    ? `TraceId = ${literal(selection.traceId)} AND Environment = ${literal(selection.environment)}`
    : "Timestamp >= now() - INTERVAL 24 HOUR";
  if (selection?.spanId) {
    return `SELECT substringUTF8(if(FullSpan = '', toJSONString(Attributes), FullSpan),1,8192) AS preview,
  if(FullSpan = '', 'Attributes', 'Saved span') AS source
  FROM otel_spans WHERE ${where} AND SpanId = ${literal(selection.spanId)}
  ORDER BY ${rank} LIMIT 1`;
  }
  const columns = `toString(Timestamp) AS started, Environment AS environment, TraceId AS trace_id, SpanId AS span_id,
 ParentSpanId AS parent_id, ServiceName AS service, SpanName AS name, SpanCategory AS category, StatusCode AS status,
 round(Duration/1000000,2) AS latency_ms, if(ResponseModel='',RequestModel,ResponseModel) AS model,
 Operation AS operation, UsageRole AS usage_role, ContentStatus AS content,
 ScopeName AS scope, arrayStringConcat(QualityFlags, ', ') AS flags,
 ReportedInputTokens AS input_tokens, ReportedOutputTokens AS output_tokens`;
  if (selection)
    return `SELECT * FROM (SELECT ${columns} FROM otel_spans WHERE ${where}
 ORDER BY ${rank} LIMIT 1 BY ${identity}) ORDER BY started,span_id LIMIT 501`;
  return `SELECT Environment AS environment, TraceId AS trace_id, toString(min(Timestamp)) AS started,
 argMin(ServiceName,Timestamp) AS service, argMin(SpanName,Timestamp) AS name,
 uniqExact(SpanId) AS spans, uniqExactIf(SpanId,StatusCode='Error') AS errors
 FROM otel_spans WHERE ${where} GROUP BY ${trace} ORDER BY min(Timestamp) DESC LIMIT 50`;
}

export function spansQuery(mapping: TraceMapping = {}) {
  return `SELECT Timestamp AS timestamp, TraceId AS trace_id, SpanId AS span_id, ParentSpanId AS parent_span_id,
  Environment AS environment, ServiceName AS service, SpanName AS span_name, SpanKind AS span_kind,
  SpanCategory AS category, Duration/1000000 AS latency_ms, StatusCode AS status_code,
  HttpMethod AS http_method, HttpRoute AS http_route, HttpStatusCode AS http_status_code,
  DbSystem AS db_system, DbOperation AS db_operation, RpcSystem AS rpc_system, RpcMethod AS rpc_method,
  MessagingSystem AS messaging_system, DeploymentEnvironment AS deployment_environment,
  Operation AS operation, ScopeName AS scope, NormalizationVersion AS normalization_version,
  ${identifier(mapping.user, "DefaultUserId")} AS user_id,
  ${identifier(mapping.conversation, "DefaultConversationId")} AS session_id
 FROM otel_spans
 WHERE Timestamp BETWEEN toDateTime('{{startDate}}','UTC') AND toDateTime('{{endDate}}','UTC')
 ORDER BY ${rank}, user_id, session_id
 LIMIT 1 BY ${identity}`;
}

export function modelCallsQuery(mapping: TraceMapping = {}, preview = false) {
  const start = preview
    ? "now() - INTERVAL 24 HOUR"
    : "toDateTime('{{startDate}}', 'UTC')";
  const end = preview ? "now()" : "toDateTime('{{endDate}}', 'UTC')";
  const source = mapping.scope
    ? "AND ScopeName = " + literal(mapping.scope)
    : "";
  const providerId = "Provider != '' AND ProviderResponseId != ''";
  const sql = `WITH latest AS (
 SELECT Organization, Environment, Timestamp, TraceId, SpanId, ParentSpanId, ScopeName, UsageRole, Provider, ProviderResponseId,
  RequestModel, ResponseModel, Duration, StatusCode, ReportedInputTokens, ReportedOutputTokens, ReportedTotalTokens,
  CacheReadTokens, CacheWriteTokens, QualityFlags, NormalizationVersion, ContentStatus, InsertedAt,
  ${identifier(mapping.user, "DefaultUserId")} AS mapped_user,
  ${identifier(mapping.conversation, "DefaultConversationId")} AS mapped_session
 FROM otel_spans
 WHERE Timestamp BETWEEN (${start} - INTERVAL 1 HOUR) AND (${end} + INTERVAL 1 HOUR)
 ORDER BY ${rank}, mapped_user, mapped_session, UsageRole
 LIMIT 1 BY ${identity}
), attributed AS (
 SELECT *, groupUniqArrayIf(2)(mapped_user,mapped_user!='') OVER (PARTITION BY ${trace}) AS users,
 groupUniqArrayIf(2)(mapped_session,mapped_session!='') OVER (PARTITION BY ${trace}) AS sessions
 FROM latest
), resolved AS (
 SELECT *, hasAny(QualityFlags,['usage_conflict','invalid_usage']) AS disputed,
  has(QualityFlags,'input_excludes_cache') AS excludes_cache,
  ReportedInputTokens + if(excludes_cache,coalesce(CacheReadTokens,0)+coalesce(CacheWriteTokens,0),0) AS full_input,
  (${providerId}) AND count() OVER (PARTITION BY ${trace}, Provider, ProviderResponseId) > 1 AS repeated_response
 FROM attributed WHERE UsageRole='call_candidate' AND NormalizationVersion=1 ${source}
)
SELECT Timestamp AS timestamp, Environment AS environment, TraceId AS trace_id, SpanId AS span_id,
 if(mapped_user='',if(length(users)=1,users[1],''),mapped_user) AS user_id,
 if(mapped_session='',if(length(sessions)=1,sessions[1],''),mapped_session) AS session_id,
 Provider AS provider, if(ResponseModel='',RequestModel,ResponseModel) AS model, ScopeName AS scope,
 Duration/1000000 AS latency_ms, StatusCode AS status_code, NormalizationVersion AS normalization_version,
 if(disputed,NULL,full_input) AS input_tokens, if(disputed,NULL,ReportedOutputTokens) AS output_tokens,
 if(disputed,NULL,coalesce(if(excludes_cache,NULL,ReportedTotalTokens),full_input+ReportedOutputTokens)) AS total_tokens,
 toUInt8(disputed) AS usage_conflict, toUInt8(repeated_response) AS repeated_response_id
 FROM resolved WHERE Timestamp BETWEEN ${start} AND ${end}`;
  if (!preview) return sql;
  return `SELECT count() AS candidates, countIf(repeated_response_id) AS repeated_ids,
 countIf(total_tokens IS NULL) AS missing_usage,
 countIf(user_id='') AS missing_users,
 countIf(session_id='') AS missing_sessions,
 countIf(usage_conflict) AS conflicts FROM (${sql})`;
}

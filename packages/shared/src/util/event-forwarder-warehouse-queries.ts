import type { ExposureQuery, FeatureUsageQuery } from "shared/types/datasource";
import type {
  SDKAttribute,
  SDKAttributeSchema,
  SDKAttributeType,
} from "shared/types/organization";
import { attributeDataTypes } from "../constants";
import {
  resolveBigQueryEventForwarderTableNames,
  resolveDatabricksEventForwarderTableNames,
  resolveSnowflakeEventForwarderTableNames,
} from "./event-forwarder-destination";
import {
  buildBigQueryEventForwarderTableReference,
  buildDatabricksEventForwarderTableReference,
  buildEventForwarderNestedAttributeValueSql,
  buildEventForwarderPropertyValueSql,
  buildSnowflakeEventForwarderTableReference,
  EVENT_FORWARDER_AVRO_PARTITION_FIELD,
  EventForwarderQuerySinkType,
  quoteBigQueryIdentifier,
} from "./event-forwarder-fact-table";
import {
  EventForwarderUserIdTypePair,
  isEventForwarderManaged,
  normalizeUserIdTypeName,
  resolveEventForwarderManagedName,
  toNormalizedNameSet,
} from "./event-forwarder-datasource";

export const EVENT_FORWARDER_MANAGED_EXPOSURE_QUERY_DESCRIPTION =
  "Managed by Event Forwarder and updated when the linked Identifier type changes.";
export const EVENT_FORWARDER_MANAGED_FEATURE_USAGE_QUERY_DESCRIPTION =
  "Managed by Event Forwarder for feature usage events.";

export type BuildEventForwarderExperimentViewedTableRefParams =
  | {
      sinkType: "bigquery";
      projectId: string;
      dataset: string;
      tablePrefix: string;
    }
  | {
      sinkType: "snowflake";
      database: string;
      schema: string;
      tablePrefix: string;
    }
  | {
      sinkType: "databricks";
      catalog: string;
      schema: string;
      tablePrefix: string;
    };

export type BuildEventForwarderFeatureUsageTableRefParams =
  BuildEventForwarderExperimentViewedTableRefParams;

function buildEventForwarderSinkTableReference(
  params: BuildEventForwarderExperimentViewedTableRefParams,
  table: "experimentViewed" | "featureUsage",
): string {
  if (params.sinkType === "bigquery") {
    const tableNames = resolveBigQueryEventForwarderTableNames(
      params.tablePrefix,
    );
    return buildBigQueryEventForwarderTableReference(
      params.projectId,
      params.dataset,
      tableNames[table],
    );
  }

  if (params.sinkType === "databricks") {
    const tableNames = resolveDatabricksEventForwarderTableNames(
      params.tablePrefix,
    );
    return buildDatabricksEventForwarderTableReference(
      params.catalog,
      params.schema,
      tableNames[table],
    );
  }

  const tableNames = resolveSnowflakeEventForwarderTableNames(
    params.tablePrefix,
  );
  return buildSnowflakeEventForwarderTableReference(
    params.database,
    params.schema,
    tableNames[table],
  );
}

export function buildEventForwarderExperimentViewedTableReference(
  params: BuildEventForwarderExperimentViewedTableRefParams,
): string {
  return buildEventForwarderSinkTableReference(params, "experimentViewed");
}

export function buildEventForwarderFeatureUsageTableReference(
  params: BuildEventForwarderFeatureUsageTableRefParams,
): string {
  return buildEventForwarderSinkTableReference(params, "featureUsage");
}

function findHashAttributeBySourceAttribute(
  sourceAttribute: string,
  attributeSchema?: SDKAttributeSchema,
): SDKAttribute | undefined {
  const normalized = normalizeUserIdTypeName(sourceAttribute);
  return attributeSchema?.find(
    (attribute) =>
      attribute.hashAttribute &&
      attribute.property.toLowerCase() === normalized,
  );
}

export function buildEventForwarderAttributeValueSql({
  sinkType,
  userIdType,
  attributeDatatype,
}: {
  sinkType: EventForwarderQuerySinkType;
  userIdType: string;
  attributeDatatype?: SDKAttributeType;
}): string {
  if (attributeDatatype !== undefined) {
    return buildEventForwarderNestedAttributeValueSql({
      sinkType,
      attributeName: userIdType,
      attributeDatatype,
    });
  }

  return buildEventForwarderNestedAttributeValueSql({
    sinkType,
    attributeName: userIdType,
    castToString: true,
  });
}

export function buildEventForwarderExposureQuerySql({
  sinkType,
  tableRef,
  userIdType,
  sourceAttribute,
  attributeDatatype,
}: {
  sinkType: EventForwarderQuerySinkType;
  tableRef: string;
  userIdType: string;
  sourceAttribute?: string;
  attributeDatatype?: SDKAttributeType;
}): string {
  // Alias (userIdType) ≠ extraction key (sourceAttribute).
  const attributeValueSql = buildEventForwarderAttributeValueSql({
    sinkType,
    userIdType: sourceAttribute ?? userIdType,
    attributeDatatype,
  });

  if (sinkType === "bigquery" || sinkType === "databricks") {
    const quotedId = quoteBigQueryIdentifier(userIdType);
    return `SELECT
  ${attributeValueSql} AS ${quotedId},
  timestamp AS timestamp,
  experiment_id AS experiment_id,
  variation_id AS variation_id
FROM ${tableRef}
WHERE ${EVENT_FORWARDER_AVRO_PARTITION_FIELD} BETWEEN '{{startDate}}' AND '{{endDate}}'`;
  }

  return `SELECT
  ${attributeValueSql} AS ${userIdType},
  TIMESTAMP AS timestamp,
  EXPERIMENT_ID AS experiment_id,
  VARIATION_ID AS variation_id
FROM ${tableRef}`;
}

export type GenerateEventForwarderExposureQueriesParams =
  BuildEventForwarderExperimentViewedTableRefParams;

function isEquivalentExposureQuerySql(a: string, b: string): boolean {
  const normalize = (sql: string) => sql.trim().replace(/\s+/g, " ");
  return normalize(a) === normalize(b);
}

// True for generator output under any datatype cast, so a query written before
// an attribute's datatype changed still counts as unmodified.
function isGeneratedExposureQuerySql({
  query,
  sinkType,
  tableRef,
  sourceAttribute,
}: {
  query: ExposureQuery;
  sinkType: EventForwarderQuerySinkType;
  tableRef: string;
  sourceAttribute: string;
}): boolean {
  const candidateDatatypes: (SDKAttributeType | undefined)[] = [
    undefined,
    ...attributeDataTypes,
  ];
  return candidateDatatypes.some((attributeDatatype) =>
    isEquivalentExposureQuerySql(
      query.query,
      buildEventForwarderExposureQuerySql({
        sinkType,
        tableRef,
        userIdType: query.userIdType,
        sourceAttribute,
        attributeDatatype,
      }),
    ),
  );
}

/**
 * Gives every paired identifier type a managed assignment query. An existing
 * managed query is kept current; failing that, a query the user wrote carrying
 * the same SQL stands on its own and nothing is added beside it. Nothing is ever
 * removed, and a managed query keeps its id, name and userIdType for the life of
 * the record — those are referenced by experiments, reports, safe rollouts,
 * templates and ramp schedules.
 */
export function reconcileEventForwarderManagedExposureQueries({
  existing,
  pairs,
  params,
  attributeSchema,
}: {
  existing: ExposureQuery[];
  pairs: EventForwarderUserIdTypePair[];
  params: GenerateEventForwarderExposureQueriesParams;
  attributeSchema?: SDKAttributeSchema;
}): ExposureQuery[] {
  const tableRef = buildEventForwarderExperimentViewedTableReference(params);
  const result = [...existing];
  const takenNames = toNormalizedNameSet(existing.map((query) => query.name));

  for (const { attribute, userIdType } of pairs) {
    const attributeDatatype = findHashAttributeBySourceAttribute(
      attribute,
      attributeSchema,
    )?.datatype;
    const buildSql = (alias: string) =>
      buildEventForwarderExposureQuerySql({
        sinkType: params.sinkType,
        tableRef,
        userIdType: alias,
        sourceAttribute: attribute,
        attributeDatatype,
      });

    const onIdentifier = result
      .map((query, index) => ({ query, index }))
      .filter(
        ({ query }) =>
          normalizeUserIdTypeName(query.userIdType) ===
          normalizeUserIdTypeName(userIdType.userIdType),
      );

    const regenerate = ({
      query,
      index,
    }: {
      query: ExposureQuery;
      index: number;
    }) => {
      result[index] = { ...query, query: buildSql(query.userIdType) };
    };

    // Ours first: a look-alike query the user wrote must not stop the managed one
    // from tracking the attribute's current datatype.
    const managed = onIdentifier.find(({ query }) =>
      isEventForwarderManaged(query),
    );
    if (managed) {
      regenerate(managed);
      continue;
    }

    const generated = onIdentifier.find(({ query }) =>
      isGeneratedExposureQuerySql({
        query,
        sinkType: params.sinkType,
        tableRef,
        sourceAttribute: attribute,
      }),
    );
    if (generated) {
      continue;
    }

    const name = resolveEventForwarderManagedName(
      userIdType.userIdType,
      takenNames,
    );
    takenNames.add(normalizeUserIdTypeName(name));
    result.push({
      // Empty id → the model mints a stable exq_; reconcile preserves it after.
      id: "",
      userIdType: userIdType.userIdType,
      userIdTypes: [userIdType.userIdType],
      name,
      description: EVENT_FORWARDER_MANAGED_EXPOSURE_QUERY_DESCRIPTION,
      dimensions: [],
      managedBy: "api",
      query: buildSql(userIdType.userIdType),
    });
  }

  return result;
}

export function buildEventForwarderFeatureUsageQuerySql({
  sinkType,
  tableRef,
  pairs = [],
  attributeSchema,
}: {
  sinkType: EventForwarderQuerySinkType;
  tableRef: string;
  /** Identifier types to return a column for, read from `attributes`. */
  pairs?: EventForwarderUserIdTypePair[];
  attributeSchema?: SDKAttributeSchema;
}): string {
  // Always quoted on Snowflake, since reserved words like "order" can't be
  // unquoted aliases. Uppercasing a-z matches how Snowflake stores unquoted
  // names; results are lowercased when read.
  const quoteAlias =
    sinkType === "bigquery" || sinkType === "databricks"
      ? quoteBigQueryIdentifier
      : (alias: string) =>
          `"${alias.replace(/[a-z]+/g, (m) => m.toUpperCase()).replace(/"/g, '""')}"`;
  // Like the assignment queries: each identifier is read from `attributes`
  const identifierCols = pairs
    .map(
      ({ attribute, userIdType }) =>
        `,\n  ${buildEventForwarderAttributeValueSql({
          sinkType,
          userIdType: attribute,
          attributeDatatype: findHashAttributeBySourceAttribute(
            attribute,
            attributeSchema,
          )?.datatype,
        })} AS ${quoteAlias(userIdType.userIdType)}`,
    )
    .join("");

  if (sinkType === "bigquery" || sinkType === "databricks") {
    return `SELECT
  timestamp AS timestamp,
  feature_key AS feature_key,
  environment AS environment,
  ${buildEventForwarderPropertyValueSql({ sinkType, propertyKey: "value" })} AS value,
  ${buildEventForwarderPropertyValueSql({ sinkType, propertyKey: "source" })} AS source,
  ${buildEventForwarderPropertyValueSql({ sinkType, propertyKey: "ruleId" })} AS rule_id,
  ${buildEventForwarderPropertyValueSql({ sinkType, propertyKey: "variationId" })} AS variation_id${identifierCols}
FROM ${tableRef}
WHERE ${EVENT_FORWARDER_AVRO_PARTITION_FIELD} BETWEEN '{{startDate}}' AND '{{endDate}}'`;
  }

  return `SELECT
  TIMESTAMP AS timestamp,
  FEATURE_KEY AS feature_key,
  ENVIRONMENT AS environment,
  ${buildEventForwarderPropertyValueSql({ sinkType, propertyKey: "value" })} AS value,
  ${buildEventForwarderPropertyValueSql({ sinkType, propertyKey: "source" })} AS source,
  ${buildEventForwarderPropertyValueSql({ sinkType, propertyKey: "ruleId" })} AS rule_id,
  ${buildEventForwarderPropertyValueSql({ sinkType, propertyKey: "variationId" })} AS variation_id${identifierCols}
FROM ${tableRef}`;
}

// Columns the generated feature usage query always returns. An identifier type
// with one of these names would duplicate the column, so it's left out.
const EVENT_FORWARDER_FEATURE_USAGE_COLUMNS = [
  "timestamp",
  "feature_key",
  "environment",
  "value",
  "source",
  "rule_id",
  "variation_id",
];

export type GenerateEventForwarderFeatureUsageQueryParams =
  BuildEventForwarderFeatureUsageTableRefParams;

export function buildEventForwarderFeatureUsageQuery(
  params: GenerateEventForwarderFeatureUsageQueryParams,
  pairs: EventForwarderUserIdTypePair[] = [],
  attributeSchema?: SDKAttributeSchema,
): Pick<
  FeatureUsageQuery,
  "query" | "managedBy" | "description" | "userIdTypes"
> {
  const tableRef = buildEventForwarderFeatureUsageTableReference(params);
  const identifierPairs = pairs.filter(
    ({ userIdType }) =>
      !EVENT_FORWARDER_FEATURE_USAGE_COLUMNS.includes(
        userIdType.userIdType.toLowerCase(),
      ),
  );

  return {
    managedBy: "api",
    description: EVENT_FORWARDER_MANAGED_FEATURE_USAGE_QUERY_DESCRIPTION,
    userIdTypes: identifierPairs.map(({ userIdType }) => userIdType.userIdType),
    query: buildEventForwarderFeatureUsageQuerySql({
      sinkType: params.sinkType,
      tableRef,
      pairs: identifierPairs,
      attributeSchema,
    }),
  };
}

/**
 * Keeps a managed feature usage query current with the paired identifier
 * types, like reconcileEventForwarderManagedExposureQueries. A query the user
 * wrote is never touched.
 */
export function reconcileEventForwarderManagedFeatureUsageQueries({
  existing,
  pairs,
  params,
  attributeSchema,
}: {
  existing: FeatureUsageQuery[];
  pairs: EventForwarderUserIdTypePair[];
  params: GenerateEventForwarderFeatureUsageQueryParams;
  attributeSchema?: SDKAttributeSchema;
}): FeatureUsageQuery[] {
  return existing.map((query) =>
    isEventForwarderManaged(query)
      ? {
          ...query,
          ...buildEventForwarderFeatureUsageQuery(
            params,
            pairs,
            attributeSchema,
          ),
        }
      : query,
  );
}

export function getActiveFeatureUsageQuery(
  queries: FeatureUsageQuery[] | undefined,
): FeatureUsageQuery | undefined {
  if (!queries?.length) {
    return undefined;
  }

  return queries.find(isEventForwarderManaged) ?? queries[0];
}

import { z } from "zod";
import {
  DIMENSION_NULL_LABEL_MAX_LENGTH,
  MAX_DESCRIPTION_LENGTH,
} from "shared/constants";
import { ownerEmailField, ownerField, ownerInputField } from "./owner-field";
import { apiPaginationFieldsValidator, paginationQueryFields } from "./shared";

import { namedSchema } from "./openapi-helpers";
import { GENERIC_NAME_DESCRIPTION } from "./api-field-descriptions";

export const dimensionTimingValidator = z.enum([
  "none",
  "rowTimestamp",
  "validityRange",
]);
export type DimensionTiming = z.infer<typeof dimensionTimingValidator>;

// `exp:<column>` for an exposure dimension, or a SQL dimension's id
export const dimensionConfigSettingValidator = z
  .object({ dimension: z.string(), precompute: z.boolean() })
  .strict();
export type DimensionConfigSetting = z.infer<
  typeof dimensionConfigSettingValidator
>;

export const putDimensionConfigBodyValidator = z
  .object({ dimensionSettings: z.array(dimensionConfigSettingValidator) })
  .strict();

// Lets another kind of dimension source reuse the values endpoints
export const dimensionValuesSourceValidator = z
  .object({ type: z.literal("exposureQuery"), id: z.string() })
  .strict();
export type DimensionValuesSource = z.infer<
  typeof dimensionValuesSourceValidator
>;

// Dimensions are `exp:<column>` keys in priority order
const postStratificationListValidator = z
  .object({ id: z.string(), dimensions: z.array(z.string()) })
  .strict();
export type PostStratificationList = z.infer<
  typeof postStratificationListValidator
>;

export const putPostStratificationBodyValidator = z
  .object({
    queries: z.array(postStratificationListValidator).min(1),
    // What the user agreed to turn on, so an outdated page can't do it unasked
    precompute: z.array(z.string()),
  })
  .strict();

// Must match the dimension-slices query's per-dimension limit
export const MAX_DIMENSION_VALUES = 20;

export const dimensionValuesModeValidator = z.enum(["topValues", "custom"]);
export type DimensionValuesMode = z.infer<typeof dimensionValuesModeValidator>;

// Refreshes are only saved through a values update
const dimensionValuesRunIdValidator = z.string();

export const dimensionValuesUpdateValidator = z.discriminatedUnion("mode", [
  z
    .object({
      source: dimensionValuesSourceValidator,
      dimension: z.string(),
      mode: z.literal("topValues"),
      run: dimensionValuesRunIdValidator.optional(),
    })
    .strict(),
  z
    .object({
      source: dimensionValuesSourceValidator,
      dimension: z.string(),
      mode: z.literal("custom"),
      // "" is a value the warehouse can return, so it's allowed here
      values: z.array(z.string()).min(1).max(MAX_DIMENSION_VALUES),
      run: dimensionValuesRunIdValidator.optional(),
    })
    .strict(),
]);
export type DimensionValuesUpdate = z.infer<
  typeof dimensionValuesUpdateValidator
>;

export const putDimensionValuesBodyValidator = z
  .object({ updates: z.array(dimensionValuesUpdateValidator).min(1) })
  .strict();

export const postDimensionValuesRefreshBodyValidator = z
  .object({ source: dimensionValuesSourceValidator })
  .strict();

export const getDimensionValuesQueryValidator = z
  .object({ query: z.string().optional(), dimension: z.string().optional() })
  .strict();

export const dimensionValuesRunStatusValidator = z.enum([
  "running",
  "succeeded",
  "failed",
]);
export type DimensionValuesRunStatus = z.infer<
  typeof dimensionValuesRunStatusValidator
>;

// An exposure dimension's traffic from one values run
export type DimensionValuesTraffic = {
  topValues: { value: string; share: number }[];
  // How many values the column has in all, or null for older runs
  totalValues: number | null;
};

export type DimensionValuesEntry = {
  // Dimension key, `exp:<column>`
  dimension: string;
  column: string;
  mode: DimensionValuesMode;
  values: string[];
  // From the run the saved values came from
  traffic: DimensionValuesTraffic | null;
  // From the latest run when it finished but hasn't been saved
  pendingTraffic: DimensionValuesTraffic | null;
};

export type DimensionValuesQuery = {
  source: DimensionValuesSource;
  name: string;
  identifierTypes: string[];
  // When the run the saved values came from started
  lastUpdated: Date | null;
  // The most recent values run, whether or not it was applied
  latestRun: {
    id: string;
    status: DimensionValuesRunStatus;
    error: string;
    runStarted: Date;
    // Whether the query's values came from this run
    saved: boolean;
    // Succeeded, but no dimension had traffic, so there is nothing to save
    noTraffic: boolean;
    // Dimension keys whose Top Values saving the run would change
    changedDimensions: string[];
  } | null;
  dimensions: DimensionValuesEntry[];
};

export type GetDimensionValuesResponse = {
  status: 200;
  queries: DimensionValuesQuery[];
};

const DIMENSION_NULL_LABEL_DESCRIPTION =
  "Label used in experiment results for units with no dimension value. Leave empty to use the default null label.";

const DIMENSION_TIMING_DESCRIPTION =
  "What the query returns and how the value at a unit's first exposure is resolved. `none` (default): one value per unit, resolved with MAX(value). `rowTimestamp`: timestamped rows; the query also returns a `timestamp` column and the latest row at or before first exposure is used. `validityRange`: validity ranges; the query also returns `start_timestamp` and `end_timestamp` (NULL = still valid) columns and the row valid at first exposure is used. Only supported for SQL Data Sources.";

// Corresponds to schemas/Dimension.yaml
export const apiDimensionValidator = namedSchema(
  "Dimension",
  z
    .object({
      id: z.string(),
      dateCreated: z.string(),
      dateUpdated: z.string(),
      owner: ownerField,
      ownerEmail: ownerEmailField,
      datasourceId: z.string(),
      identifierType: z.string(),
      name: z.string(),
      description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
      query: z.string(),
      timing: dimensionTimingValidator
        .describe(DIMENSION_TIMING_DESCRIPTION)
        .optional(),
      nullLabel: z
        .string()
        .max(DIMENSION_NULL_LABEL_MAX_LENGTH)
        .describe(DIMENSION_NULL_LABEL_DESCRIPTION)
        .optional(),
      managedBy: z
        .enum(["", "api", "config"])
        .describe(
          "Where this dimension must be managed from. If not set (empty string), it can be managed from anywhere.",
        )
        .optional(),
    })
    .strict(),
);

export type ApiDimension = z.infer<typeof apiDimensionValidator>;

// Corresponds to payload-schemas/PostDimensionPayload.yaml
const postDimensionBody = z
  .object({
    name: z.string().describe(GENERIC_NAME_DESCRIPTION),
    description: z
      .string()
      .max(MAX_DESCRIPTION_LENGTH)
      .describe("Description of the dimension")
      .optional(),
    owner: ownerInputField.optional(),
    datasourceId: z
      .string()
      .describe("ID of the datasource this dimension belongs to"),
    identifierType: z
      .string()
      .describe("Type of identifier (user, anonymous, etc.)"),
    query: z.string().describe("SQL query or equivalent for the dimension"),
    timing: dimensionTimingValidator
      .describe(DIMENSION_TIMING_DESCRIPTION)
      .optional(),
    nullLabel: z
      .string()
      .max(DIMENSION_NULL_LABEL_MAX_LENGTH)
      .describe(DIMENSION_NULL_LABEL_DESCRIPTION)
      .optional(),
    managedBy: z
      .enum(["", "api"])
      .describe(
        "Where this dimension must be managed from. If not set (empty string), it can be managed from anywhere.",
      )
      .optional(),
  })
  .strict();

// Corresponds to payload-schemas/UpdateDimensionPayload.yaml
const updateDimensionBody = postDimensionBody.partial();

const idParams = z
  .object({
    id: z.string().describe("The id of the requested resource"),
  })
  .strict();

export const listDimensionsValidator = {
  bodySchema: z.never(),
  querySchema: z
    .object({
      ...paginationQueryFields,
      datasourceId: z.string().describe("Filter by Data Source").optional(),
    })
    .strict(),
  paramsSchema: z.never(),
  responseSchema: z.intersection(
    z.object({
      dimensions: z.array(apiDimensionValidator),
    }),
    apiPaginationFieldsValidator,
  ),
  summary: "Get all dimensions",
  operationId: "listDimensions",
  tags: ["dimensions"],
  method: "get" as const,
  path: "/dimensions",
};

export const postDimensionValidator = {
  bodySchema: postDimensionBody,
  querySchema: z.never(),
  paramsSchema: z.never(),
  responseSchema: z
    .object({
      dimension: apiDimensionValidator,
    })
    .strict(),
  summary: "Create a single dimension",
  confirmation: ["dimension.create"] as const,
  operationId: "postDimension",
  tags: ["dimensions"],
  method: "post" as const,
  path: "/dimensions",
  exampleRequest: {
    body: {
      name: "User Country",
      datasourceId: "ds_123abc",
      identifierType: "user",
      query: "SELECT country FROM users",
    },
  },
};

export const getDimensionValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: idParams,
  responseSchema: z
    .object({
      dimension: apiDimensionValidator,
    })
    .strict(),
  summary: "Get a single dimension",
  operationId: "getDimension",
  tags: ["dimensions"],
  method: "get" as const,
  path: "/dimensions/:id",
  exampleRequest: { params: { id: "abc123" } },
};

export const updateDimensionValidator = {
  bodySchema: updateDimensionBody,
  querySchema: z.never(),
  paramsSchema: idParams,
  responseSchema: z
    .object({
      dimension: apiDimensionValidator,
    })
    .strict(),
  summary: "Update a single dimension",
  confirmation: ["dimension.edit"] as const,
  operationId: "updateDimension",
  tags: ["dimensions"],
  method: "post" as const,
  path: "/dimensions/:id",
  exampleRequest: {
    params: { id: "abc123" },
    body: { name: "User Region" },
  },
};

export const deleteDimensionValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: idParams,
  responseSchema: z
    .object({
      deletedId: z
        .string()
        .describe("The ID of the deleted dimension")
        .meta({ example: "dim_123abc" }),
    })
    .strict(),
  summary: "Deletes a single dimension",
  confirmation: ["dimension.delete"] as const,
  operationId: "deleteDimension",
  tags: ["dimensions"],
  method: "delete" as const,
  path: "/dimensions/:id",
  exampleRequest: { params: { id: "abc123" } },
};

// Well above the exposure and SQL dimensions a Data Source has
const MAX_DIMENSION_CHANGES = 200;

const dataSourceIdParams = z
  .object({ id: z.string().describe("The id of the Data Source") })
  .strict();

const dimensionTrafficValidator = z
  .array(
    z
      .object({
        value: z.string(),
        share: z
          .number()
          .describe("The value's share of the units, between 0 and 1"),
      })
      .strict(),
  )
  .describe("The most common values, most common first");

const apiDimensionSettingsExposureValidator = z
  .object({
    type: z
      .literal("exposure")
      .describe("An Exposure Dimension: a column of assignment queries"),
    column: z.string().describe("The column name"),
    precompute: z
      .boolean()
      .describe(
        "Whether every experiment on the Data Source gets this dimension's breakdown with each results update. Without incremental refresh, the breakdown only runs on assignment queries where the dimension has values.",
      ),
    assignmentQueries: z
      .array(
        z
          .object({
            id: z.string().describe("The assignment query's id"),
            postStratified: z
              .boolean()
              .describe(
                "Whether experiments on this assignment query post-stratify by the dimension. An experiment over its cell limit can still drop it",
              ),
            valuesSource: dimensionValuesModeValidator.describe(
              "`topValues`: the most common values from a refresh. `custom`: a list someone set",
            ),
            values: z
              .array(z.string())
              .describe(
                "The values experiments break down by; units with any other value are grouped together. Empty when none are saved",
              ),
            traffic: dimensionTrafficValidator
              .nullable()
              .describe(
                "Read-only. The dimension's most common values and their share of units, from the saved refresh. Null when no refresh has been saved",
              ),
          })
          .strict(),
      )
      .describe("The assignment queries that have this dimension's column"),
  })
  .strict();

const apiDimensionSettingsSqlValidator = z
  .object({
    type: z.literal("sql").describe("A SQL Dimension"),
    dimensionId: z.string().describe("The SQL Dimension's id"),
    name: z.string().describe("The SQL Dimension's name. Read-only"),
    identifierType: z
      .string()
      .describe("The identifier type the SQL Dimension is keyed on. Read-only"),
    precompute: z
      .boolean()
      .describe(
        "Whether every experiment on the Data Source gets this dimension's breakdown with each results update. Requires a Data Source with Pipeline Mode, and at most 3 SQL Dimensions per identifier type can be pre-computed.",
      ),
  })
  .strict();

export const apiDimensionSettingsValidator = namedSchema(
  "DimensionSettings",
  z
    .object({
      dimensions: z
        .array(
          z.discriminatedUnion("type", [
            apiDimensionSettingsExposureValidator,
            apiDimensionSettingsSqlValidator,
          ]),
        )
        .describe(
          "Every Exposure Dimension of the Data Source's assignment queries, then every SQL Dimension on it",
        ),
      postStratificationOrder: z
        .array(
          z
            .object({
              assignmentQueryId: z.string(),
              columns: z
                .array(z.string())
                .describe(
                  "The assignment query's `postStratified` Exposure Dimensions in priority order. They're used in this order until the 1,000-cell limit is reached",
                ),
            })
            .strict(),
        )
        .describe("Every assignment query's post-stratification order"),
    })
    .strict(),
);
export type ApiDimensionSettings = z.infer<
  typeof apiDimensionSettingsValidator
>;

export const getDataSourceDimensionSettingsValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: dataSourceIdParams,
  responseSchema: z
    .object({ dimensionSettings: apiDimensionSettingsValidator })
    .strict(),
  summary: "Get a Data Source's dimension settings",
  description:
    "Lists every Exposure Dimension and SQL Dimension on the Data Source and whether each is pre-computed. For Exposure Dimensions it also lists the values and post-stratification on each assignment query. Until the settings are first saved, they are derived from saved values: an Exposure Dimension with values is pre-computed and post-stratified, unless the Data Source has too many dimension values to pre-compute them all.",
  operationId: "getDataSourceDimensionSettings",
  tags: ["dimensions"],
  method: "get" as const,
  path: "/data-sources/:id/dimension-settings",
  exampleRequest: { params: { id: "ds_abc123" } },
};

const assignmentQueryIdField = z.string().describe("The assignment query's id");
const postStratifiedField = z
  .boolean()
  .describe(
    "Whether experiments on this assignment query post-stratify by the dimension. Turning it on adds the dimension to the end of the order, and needs values on this assignment query and pre-compute, which can both be set in the same request. Turning it off removes the dimension from the order",
  );

const assignmentQueryValuesValidator = z.discriminatedUnion("valuesSource", [
  z
    .object({
      id: assignmentQueryIdField,
      postStratified: postStratifiedField.optional(),
      valuesSource: z
        .literal("topValues")
        .describe(
          "Use the dimension's most common values from a refresh of this assignment query. Saving a refresh updates every `topValues` Exposure Dimension of the query",
        ),
      runId: z
        .string()
        .describe(
          "The finished refresh to save. Leave out to save the assignment query's latest finished refresh; if none has finished, the saved values are kept",
        )
        .optional(),
    })
    .strict(),
  z
    .object({
      id: assignmentQueryIdField,
      postStratified: postStratifiedField.optional(),
      valuesSource: z.literal("custom").describe("Use the listed values"),
      values: z
        .array(z.string())
        .min(1)
        .max(MAX_DIMENSION_VALUES)
        .describe(`1 to ${MAX_DIMENSION_VALUES} values`),
    })
    .strict(),
]);

const assignmentQueryChangeValidator = z.union([
  assignmentQueryValuesValidator,
  z
    .object({ id: assignmentQueryIdField, postStratified: postStratifiedField })
    .strict()
    .describe("Keeps the saved values"),
]);

export const postDataSourceDimensionSettingsValidator = {
  bodySchema: z
    .object({
      dimensions: z
        .array(
          z.discriminatedUnion("type", [
            z
              .object({
                type: z.literal("exposure"),
                column: z.string().describe("The column name"),
                precompute: z.boolean().optional(),
                assignmentQueries: z
                  .array(assignmentQueryChangeValidator)
                  .max(MAX_DIMENSION_CHANGES)
                  .describe(
                    "Changes the dimension's values, post-stratification or both on each listed assignment query. Anything left out keeps its current value",
                  )
                  .optional(),
              })
              .strict(),
            z
              .object({
                type: z.literal("sql"),
                dimensionId: z.string().describe("The SQL Dimension's id"),
                precompute: z.boolean(),
              })
              .strict(),
          ]),
        )
        .max(MAX_DIMENSION_CHANGES)
        .describe(
          "Dimensions to change. Dimensions not listed keep their settings",
        )
        .optional(),
      postStratificationOrder: z
        .array(
          z
            .object({
              assignmentQueryId: z.string(),
              columns: z
                .array(z.string())
                .max(MAX_DIMENSION_CHANGES)
                .describe(
                  "Every Exposure Dimension that is `postStratified` on this assignment query after the request's other changes, in priority order",
                ),
            })
            .strict(),
        )
        .max(MAX_DIMENSION_CHANGES)
        .describe(
          "Assignment queries whose post-stratification order to change. It only sets the order: use `postStratified` to turn a dimension on or off",
        )
        .optional(),
      dryRun: z
        .boolean()
        .describe(
          "Run every check and return the response the write would produce, without saving anything",
        )
        .optional(),
    })
    .strict(),
  querySchema: z.never(),
  paramsSchema: dataSourceIdParams,
  responseSchema: z
    .object({
      dimensionSettings: apiDimensionSettingsValidator.describe(
        "The settings after the change, or what they would be on a dry run",
      ),
      dryRun: z
        .boolean()
        .describe("True when this was a dry run and nothing was saved"),
      warnings: z
        .array(
          z
            .object({
              path: z
                .string()
                .describe(
                  "The request entry the warning is about, such as `dimensions[0]` or `postStratificationOrder[0].columns[1]`",
                ),
              assignmentQueryId: z
                .string()
                .describe(
                  "The assignment query the warning is about. It may not be listed in the request",
                ),
              message: z.string(),
            })
            .strict(),
        )
        .describe(
          "Effects of this change worth checking, such as an Exposure Dimension that won't be pre-computed or post-stratified on an assignment query because it has no values there or goes over the 1,000-cell limit. The limit is checked for experiments with 2 variations, so experiments with more can still drop a dimension without a warning. The change is still saved. Empty when there are none",
        ),
    })
    .strict(),
  summary: "Change a Data Source's dimension settings",
  description: [
    "Sets pre-compute for Exposure and SQL Dimensions, and the values and post-stratification of Exposure Dimensions per assignment query, in one call. Everything merges: anything not listed keeps its current value.",
    "Values are applied before pre-compute. An Exposure Dimension's first values on an assignment query turn its pre-compute on, unless it was turned off, so an explicit `precompute: false` in the same request wins.",
    "The first request that sets `precompute`, `postStratified` or `postStratificationOrder` saves the Data Source's settings, even when nothing differs from the current ones. After that, pre-compute flags are no longer derived from saved values.",
    "Values are applied first, then pre-compute, then `postStratified`, then `postStratificationOrder`. Turning an Exposure Dimension's pre-compute on also post-stratifies by it wherever it has values, and turning it off stops that everywhere, unless `postStratified` says otherwise. Results of running experiments change at their next update.",
    "Every problem is checked before anything is saved. If any change can't be made, nothing is saved and one 400 lists each problem by field.",
  ].join("\n\n"),
  confirmation: ["settings.dataSources", "dimension.edit"] as const,
  confirmationInHandler: true,
  possibleErrors: ["invalid_dimension_changes"] as const,
  operationId: "postDataSourceDimensionSettings",
  tags: ["dimensions"],
  method: "post" as const,
  path: "/data-sources/:id/dimension-settings",
  exampleRequest: {
    params: { id: "ds_abc123" },
    body: {
      dimensions: [
        {
          type: "exposure" as const,
          column: "country",
          precompute: true,
          assignmentQueries: [
            {
              id: "user_id",
              postStratified: true,
              valuesSource: "custom" as const,
              values: ["US", "CA", "GB"],
            },
          ],
        },
        {
          type: "exposure" as const,
          column: "browser",
          assignmentQueries: [
            { id: "user_id", valuesSource: "topValues" as const },
          ],
        },
        { type: "sql" as const, dimensionId: "dim_123", precompute: false },
      ],
      postStratificationOrder: [
        { assignmentQueryId: "user_id", columns: ["country", "browser"] },
      ],
      dryRun: true,
    },
  },
};

export const apiTopValuesRunValidator = namedSchema(
  "TopValuesRun",
  z
    .object({
      runId: z
        .string()
        .describe(
          "The refresh's id. Use it to poll the refresh, or name it in a `topValues` update to save its values",
        ),
      assignmentQueryId: z
        .string()
        .describe("The assignment query the refresh is for"),
      status: dimensionValuesRunStatusValidator.describe(
        "Poll until it's no longer `running`",
      ),
      error: z
        .string()
        .describe(
          "Why the refresh failed or was cancelled. Empty when it didn't",
        ),
      applyWhenFinished: z
        .boolean()
        .describe("Whether the refresh saves its values once it succeeds"),
      columns: z
        .array(
          z
            .object({
              column: z.string(),
              topValues: dimensionTrafficValidator,
            })
            .strict(),
        )
        .describe(
          "The most common values per column. Empty until the refresh succeeds",
        ),
    })
    .strict(),
);
export type ApiTopValuesRun = z.infer<typeof apiTopValuesRunValidator>;

const topValuesRunResponse = z
  .object({ topValuesRun: apiTopValuesRunValidator })
  .strict();

export const postTopValuesRefreshValidator = {
  bodySchema: z
    .object({
      assignmentQueryIds: z
        .array(z.string())
        .min(1)
        .max(MAX_DIMENSION_CHANGES)
        .describe(
          "The assignment queries whose Exposure Dimensions to refresh",
        ),
      applyWhenFinished: z
        .boolean()
        .describe(
          "Save each refresh's values to the `topValues` Exposure Dimensions of its assignment query when it succeeds. Exposure Dimensions with `custom` values are left alone. Defaults to false, which saves nothing",
        )
        .optional(),
    })
    .strict(),
  querySchema: z.never(),
  paramsSchema: dataSourceIdParams,
  responseSchema: z
    .object({
      topValuesRuns: z
        .array(apiTopValuesRunValidator)
        .describe("One refresh per assignment query, in the order requested"),
    })
    .strict(),
  summary: "Start Top Values refreshes",
  description: [
    "Starts one warehouse query per assignment query. Each finds the most common values of every Exposure Dimension on that assignment query over the last 14 days. Poll each returned refresh until it finishes.",
    "If a refresh of an assignment query is already running, that refresh is returned instead of starting another.",
    "Every assignment query is checked first. If any can't be refreshed, none are started, and one 400 lists each problem by field. A refresh that passes the checks but fails to start is returned with status `failed` and its `error`; the others still run.",
  ].join("\n\n"),
  confirmation: ["settings.dataSources"] as const,
  confirmationInHandler: true,
  possibleErrors: ["invalid_dimension_changes"] as const,
  operationId: "postTopValuesRefresh",
  tags: ["dimensions"],
  method: "post" as const,
  path: "/data-sources/:id/dimension-settings/top-values/refresh",
  exampleRequest: {
    params: { id: "ds_abc123" },
    body: { assignmentQueryIds: ["user_id"] },
  },
};

export const getTopValuesRunValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: z
    .object({
      id: z.string().describe("The id of the Data Source"),
      topValuesRunId: z
        .string()
        .describe("The `runId` that starting the refresh returned"),
    })
    .strict(),
  responseSchema: topValuesRunResponse,
  summary: "Get a Top Values refresh",
  description:
    "Returns a refresh's status and, once it has succeeded, the most common values it found for each Exposure Dimension. Poll until `status` is no longer `running`.",
  operationId: "getTopValuesRun",
  tags: ["dimensions"],
  method: "get" as const,
  path: "/data-sources/:id/dimension-settings/top-values/refresh/runs/:topValuesRunId",
  exampleRequest: {
    params: { id: "ds_abc123", topValuesRunId: "dimslice_abc123" },
  },
};

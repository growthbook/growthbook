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

// A pre-compute flag from the Dimensions list: `exp:<column>` for an
// assignment query column, or a SQL dimension's id.
export const dimensionConfigSettingValidator = z
  .object({ dimension: z.string(), precompute: z.boolean() })
  .strict();
export type DimensionConfigSetting = z.infer<
  typeof dimensionConfigSettingValidator
>;

export const putDimensionConfigBodyValidator = z
  .object({ dimensionSettings: z.array(dimensionConfigSettingValidator) })
  .strict();

// Names where a dimension's values live, so another kind of dimension source
// can reuse the values endpoints.
export const dimensionValuesSourceValidator = z
  .object({ type: z.literal("exposureQuery"), id: z.string() })
  .strict();
export type DimensionValuesSource = z.infer<
  typeof dimensionValuesSourceValidator
>;

// Must match the dimension-slices query's per-dimension limit
export const MAX_DIMENSION_VALUES = 20;

export const dimensionValuesModeValidator = z.enum(["topValues", "custom"]);
export type DimensionValuesMode = z.infer<typeof dimensionValuesModeValidator>;

// A finished refresh to save to the query's Top Values dimensions along with
// the update. Refreshes are only saved this way.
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

// A column's traffic from one values run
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

const DIMENSION_PRECOMPUTE_DESCRIPTION =
  "Whether every experiment on the Data Source gets this dimension's breakdown with each results update, instead of only on request. Requires a Data Source with Pipeline Mode, and at most 3 dimensions per identifier type can be pre-computed. Has no effect for organizations that turned pre-computed dimensions off, for bandits, or for experiments that list their own dimensions.";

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
      precompute: z.boolean().describe(DIMENSION_PRECOMPUTE_DESCRIPTION),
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
    precompute: z
      .boolean()
      .describe(
        `${DIMENSION_PRECOMPUTE_DESCRIPTION} Defaults to false; on update, leaving it out keeps it unchanged.`,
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

// Well above the columns and SQL dimensions a Data Source has
const MAX_DIMENSION_CHANGES = 200;

const DIMENSION_KEY_DESCRIPTION =
  "Identifies the dimension in writes. Send it back exactly as returned: `exp:<column>` for an assignment query column, or the SQL dimension's id.";

const datasourceIdParams = z
  .object({
    datasourceId: z.string().describe("The id of the Data Source"),
  })
  .strict();

const dryRunField = z
  .boolean()
  .describe(
    "Run every check and return the response the write would produce, without saving anything.",
  )
  .optional();

const apiAssignmentColumnSettingValidator = z
  .object({
    key: z.string().describe(DIMENSION_KEY_DESCRIPTION),
    type: z
      .literal("assignmentColumn")
      .describe("A dimension column of one or more assignment queries"),
    column: z.string().describe("The column name"),
    precompute: z
      .boolean()
      .describe(
        "Whether every experiment on the Data Source gets this column's breakdown with each results update. A column only runs once it has saved values, which are set with `PUT /dimensions/values/{datasourceId}`.",
      ),
    assignmentQueries: z
      .array(
        z
          .object({
            id: z.string().describe("The assignment query's id"),
            postStratified: z
              .boolean()
              .describe(
                "Whether experiments on this assignment query are post-stratified by the column. Read-only for now: it follows `precompute` for queries where the column has saved values. It may become settable on its own later.",
              ),
          })
          .strict(),
      )
      .describe("The assignment queries that have this column"),
  })
  .strict();

const apiSqlDimensionSettingValidator = z
  .object({
    key: z.string().describe(DIMENSION_KEY_DESCRIPTION),
    type: z.literal("sql").describe("A SQL dimension"),
    name: z.string(),
    identifierType: z.string(),
    precompute: z.boolean().describe(DIMENSION_PRECOMPUTE_DESCRIPTION),
  })
  .strict();

export const apiDimensionSettingsValidator = namedSchema(
  "DimensionSettings",
  z
    .object({
      datasourceId: z.string(),
      dimensions: z
        .array(
          z.discriminatedUnion("type", [
            apiAssignmentColumnSettingValidator,
            apiSqlDimensionSettingValidator,
          ]),
        )
        .describe(
          "Every assignment query column and SQL dimension on the Data Source, with the settings experiments get",
        ),
    })
    .strict(),
);
export type ApiDimensionSettings = z.infer<
  typeof apiDimensionSettingsValidator
>;

const dimensionSettingsChangeValidator = z
  .object({
    key: z.string(),
    precompute: z.boolean().describe("The new value"),
    postStratificationAddedTo: z
      .array(z.string())
      .describe(
        "Assignment queries whose experiments start being post-stratified by the column",
      )
      .optional(),
    postStratificationRemovedFrom: z
      .array(z.string())
      .describe(
        "Assignment queries whose experiments stop being post-stratified by the column",
      )
      .optional(),
  })
  .strict();
export type ApiDimensionSettingsChange = z.infer<
  typeof dimensionSettingsChangeValidator
>;

export const getDimensionSettingsValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: datasourceIdParams,
  responseSchema: z
    .object({ dimensionSettings: apiDimensionSettingsValidator })
    .strict(),
  summary: "Get which dimensions a Data Source pre-computes",
  description:
    "Lists every assignment query column and SQL dimension on the Data Source, with whether experiments get its breakdown with each results update. Until the settings are first saved, columns follow their saved values: a column with values is pre-computed and post-stratified, within the Data Source's breakdown budget.",
  operationId: "getDimensionSettings",
  tags: ["dimensions"],
  method: "get" as const,
  path: "/dimensions/settings/:datasourceId",
  exampleRequest: { params: { datasourceId: "ds_abc123" } },
};

export const postDimensionSettingsValidator = {
  bodySchema: z
    .object({
      dimensions: z
        .array(
          z
            .object({
              key: z.string().describe(DIMENSION_KEY_DESCRIPTION),
              precompute: z.boolean(),
            })
            .strict(),
        )
        .min(1)
        .max(MAX_DIMENSION_CHANGES)
        .describe(
          "The dimensions to change. Dimensions not listed keep their settings.",
        ),
      dryRun: dryRunField,
    })
    .strict(),
  querySchema: z.never(),
  paramsSchema: datasourceIdParams,
  responseSchema: z
    .object({
      dimensionSettings: apiDimensionSettingsValidator.describe(
        "The settings after the change",
      ),
      changes: z
        .array(dimensionSettingsChangeValidator)
        .describe(
          "The dimensions whose settings changed. Dimensions that already had the requested value are left out",
        ),
      dryRun: z.boolean(),
    })
    .strict(),
  summary: "Set which dimensions a Data Source pre-computes",
  description: [
    "Sets `precompute` by key for assignment query columns and SQL dimensions in one call. Dimensions not listed keep their settings, so sending the same body twice changes nothing.",
    "For now, post-stratification follows pre-compute: turning a column on post-stratifies the experiments of every assignment query where it has saved values, and turning it off stops that. Post-stratification may become settable on its own later. Results of running experiments change at their next update.",
    "Once a Data Source's settings have been saved through this endpoint or the Dimensions page, columns stop following their saved values automatically, except that a column's first values still turn its pre-compute on. Columns not listed keep the settings they had then.",
    "Every problem is checked before anything is saved. If any change can't be made, nothing is saved and one 400 lists each problem with its key.",
  ].join("\n\n"),
  confirmation: ["settings.dataSources", "dimension.edit"] as const,
  confirmationInHandler: true,
  possibleErrors: ["invalid_dimension_changes"] as const,
  operationId: "postDimensionSettings",
  tags: ["dimensions"],
  method: "post" as const,
  path: "/dimensions/settings/:datasourceId",
  exampleRequest: {
    params: { datasourceId: "ds_abc123" },
    body: {
      dimensions: [
        { key: "exp:country", precompute: true },
        { key: "dim_456", precompute: false },
      ],
      dryRun: true,
    },
  },
};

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

const apiDimensionValuesEntryValidator = z
  .object({
    key: z.string().describe(DIMENSION_KEY_DESCRIPTION),
    column: z.string(),
    assignmentQueryId: z.string(),
    mode: dimensionValuesModeValidator.describe(
      "`topValues`: the most common values from a refresh. `custom`: a list someone set",
    ),
    values: z
      .array(z.string())
      .describe(
        "The values experiments break down by; units with any other value are grouped together. Empty when none are saved, and a pre-computed column doesn't run without values",
      ),
    traffic: dimensionTrafficValidator
      .nullable()
      .describe(
        "The column's most common values in the refresh the saved values come from, or null if none",
      ),
  })
  .strict();

export const apiDimensionValuesValidator = namedSchema(
  "DimensionValues",
  z
    .object({
      datasourceId: z.string(),
      dimensions: z
        .array(apiDimensionValuesEntryValidator)
        .describe("One entry per assignment query and column"),
    })
    .strict(),
);
export type ApiDimensionValues = z.infer<typeof apiDimensionValuesValidator>;

export const getDimensionValuesValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: datasourceIdParams,
  responseSchema: z
    .object({ dimensionValues: apiDimensionValuesValidator })
    .strict(),
  summary: "Get the values of a Data Source's assignment query columns",
  operationId: "getDimensionValues",
  tags: ["dimensions"],
  method: "get" as const,
  path: "/dimensions/values/:datasourceId",
  exampleRequest: { params: { datasourceId: "ds_abc123" } },
};

const dimensionValuesTarget = {
  assignmentQueryId: z.string().describe("The assignment query's id"),
  key: z.string().describe("The column's key, `exp:<column>`"),
};

const putDimensionValuesUpdateValidator = z.discriminatedUnion("mode", [
  z
    .object({
      ...dimensionValuesTarget,
      mode: z
        .literal("topValues")
        .describe(
          "Use the column's most common values from the assignment query's latest finished refresh. Saving that refresh updates every `topValues` column of the query. If no refresh has finished since the values were last saved, they're kept",
        ),
    })
    .strict(),
  z
    .object({
      ...dimensionValuesTarget,
      mode: z.literal("custom").describe("Use the listed values"),
      values: z
        .array(z.string())
        .min(1)
        .max(MAX_DIMENSION_VALUES)
        .describe(`1 to ${MAX_DIMENSION_VALUES} values`),
    })
    .strict(),
]);

export const putDimensionValuesValidator = {
  bodySchema: z
    .object({
      updates: z
        .array(putDimensionValuesUpdateValidator)
        .min(1)
        .max(MAX_DIMENSION_CHANGES)
        .describe(
          "Replaces the values of each listed column. Columns not listed keep their values.",
        ),
      dryRun: dryRunField,
    })
    .strict(),
  querySchema: z.never(),
  paramsSchema: datasourceIdParams,
  responseSchema: z
    .object({
      dimensionValues: apiDimensionValuesValidator.describe(
        "The values after the change",
      ),
      dryRun: z.boolean(),
    })
    .strict(),
  summary: "Set the values of assignment query columns",
  description: [
    "Replaces the values of each listed column. A pre-computed column only runs once it has values.",
    "A column's first values turn its pre-compute on, unless it was turned off with `POST /dimensions/settings/{datasourceId}`. Until a Data Source's settings are first saved, a column with values is pre-computed and post-stratified, within the Data Source's breakdown budget.",
    "To use fresh most common values: start a refresh with `POST /dimensions/values/{datasourceId}/refresh`, poll it until it succeeds, then send `topValues`. A refresh still running is skipped in favor of the latest one that finished.",
    "Every problem is checked before anything is saved. If any update can't be made, nothing is saved and one 400 lists each problem with its key.",
  ].join("\n\n"),
  confirmation: ["settings.dataSources"] as const,
  confirmationInHandler: true,
  possibleErrors: ["invalid_dimension_changes"] as const,
  operationId: "putDimensionValues",
  tags: ["dimensions"],
  method: "put" as const,
  path: "/dimensions/values/:datasourceId",
  exampleRequest: {
    params: { datasourceId: "ds_abc123" },
    body: {
      updates: [
        {
          assignmentQueryId: "user_id",
          key: "exp:country",
          mode: "custom" as const,
          values: ["US", "CA", "GB"],
        },
        {
          assignmentQueryId: "user_id",
          key: "exp:browser",
          mode: "topValues" as const,
        },
      ],
      dryRun: true,
    },
  },
};

const dimensionValuesRefreshStatusValidator =
  dimensionValuesRunStatusValidator.describe(
    "Poll until it's no longer `running`",
  );

export const postDimensionValuesRefreshValidator = {
  bodySchema: z
    .object({
      assignmentQueryId: z
        .string()
        .describe("The assignment query whose columns to refresh"),
    })
    .strict(),
  querySchema: z.never(),
  paramsSchema: datasourceIdParams,
  responseSchema: z
    .object({
      runId: z.string(),
      status: dimensionValuesRefreshStatusValidator,
    })
    .strict(),
  summary: "Start a refresh of an assignment query's most common values",
  description:
    "Runs a query on the warehouse that finds the most common values of each of the assignment query's columns over the last 14 days. Saves nothing: once it succeeds, save its values by sending `topValues` to `PUT /dimensions/values/{datasourceId}`. If a refresh of the query is already running, returns that one.",
  confirmation: ["settings.dataSources"] as const,
  operationId: "postDimensionValuesRefresh",
  tags: ["dimensions"],
  method: "post" as const,
  path: "/dimensions/values/:datasourceId/refresh",
  exampleRequest: {
    params: { datasourceId: "ds_abc123" },
    body: { assignmentQueryId: "user_id" },
  },
};

export const getDimensionValuesRefreshValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: z
    .object({
      datasourceId: z.string().describe("The id of the Data Source"),
      refreshId: z
        .string()
        .describe("The `runId` that starting the refresh returned"),
    })
    .strict(),
  responseSchema: z
    .object({
      runId: z.string(),
      assignmentQueryId: z.string(),
      status: dimensionValuesRefreshStatusValidator,
      error: z.string().describe("Why the refresh failed, if it did"),
      dimensions: z
        .array(
          z
            .object({
              key: z.string().describe("The column's key, `exp:<column>`"),
              column: z.string(),
              topValues: dimensionTrafficValidator,
            })
            .strict(),
        )
        .describe("Each column's most common values. Empty until it succeeds"),
    })
    .strict(),
  summary: "Get a refresh of an assignment query's most common values",
  operationId: "getDimensionValuesRefresh",
  tags: ["dimensions"],
  method: "get" as const,
  path: "/dimensions/values/:datasourceId/refresh/:refreshId",
  exampleRequest: {
    params: { datasourceId: "ds_abc123", refreshId: "dimslice_123" },
  },
};

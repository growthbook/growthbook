import { z } from "zod";
import {
  createFactFilterPropsValidator,
  createColumnPropsValidator,
  createVirtualColumnPropsValidator,
  createFactTablePropsValidator,
  numberFormatValidator,
  updateFactFilterPropsValidator,
  updateColumnPropsValidator,
  updateFactTablePropsValidator,
  putFactTableBodyValidator,
  columnRefValidator,
  metricTypeValidator,
  factTableColumnTypeValidator,
  factTableTypeValidator,
  factManagedByValidator,
  testFactFilterPropsValidator,
  testRowFiltersPropsValidator,
  testVirtualColumnPropsValidator,
  conversionWindowUnitValidator,
  cappingSettingsValidator,
  windowSettingsValidator,
  cappingTypeValidator,
  quantileSettingsValidator,
  priorSettingsValidator,
  columnAggregationValidator,
  legacyWindowSettingsValidator,
  jsonColumnFieldsValidator,
  rowFilterValidator,
  aggregatedFactTableSettingsValidator,
  StandardFactMetric,
  FunnelFactMetric,
  CompoundFactMetric,
  compoundComponentValidator,
  compoundSettingsValidator,
  conversionWindowValidator,
  funnelStepValidator,
  funnelOrderingValidator,
  funnelSettingsValidator,
  conditionalInlineFiltersValidator,
} from "shared/validators";
import type { DatasetType } from "shared/validators";
import { CreateProps, UpdateProps } from "shared/types/base-model";
import { TestQueryRow } from "shared/types/integrations";

export type FactTableColumnType = z.infer<typeof factTableColumnTypeValidator>;
export type FactTableType = z.infer<typeof factTableTypeValidator>;
export type FactManagedBy = z.infer<typeof factManagedByValidator>;

// Funnel step / settings types (validators live in validators/fact-table).
export type ConversionWindow = z.infer<typeof conversionWindowValidator>;
export type FunnelStep = z.infer<typeof funnelStepValidator>;
export type FunnelOrdering = z.infer<typeof funnelOrderingValidator>;
export type FunnelSettings = z.infer<typeof funnelSettingsValidator>;
export type CompoundComponent = z.infer<typeof compoundComponentValidator>;
export type CompoundSettings = z.infer<typeof compoundSettingsValidator>;
export type NumberFormat = z.infer<typeof numberFormatValidator>;

export type JSONColumnFields = z.infer<typeof jsonColumnFieldsValidator>;

// One top values query result. A column stores it as topValueCounts and
// topValuesDate.
export type TopValuesSnapshot = {
  values: { value: string; count?: number }[];
  refreshedAt: Date;
};

export interface ColumnInterface {
  dateCreated: Date;
  dateUpdated: Date;
  name: string;
  description: string;
  column: string;
  datatype: FactTableColumnType;
  dataTypeFromWarehouse?: FactTableColumnType;
  numberFormat: NumberFormat;
  alwaysInlineFilter?: boolean;
  // value -> extra column to prompt for when this column is filtered to that
  // value; see getInlineFilterPromptColumns in shared/experiments.
  conditionalInlineFilters?: ConditionalInlineFilters;
  topValues?: string[];
  topValuesDate?: Date;
  // The stored top values, ranked, each with its row count when the query
  // returned one. Counts are approximate on warehouses with a native top-k
  // aggregate. Older rows have no counts. topValues is derived from this on
  // read.
  topValueCounts?: { value: string; count?: number }[];
  jsonFields?: JSONColumnFields;
  deleted: boolean;
  // Unset is no saved choice, so a managed warehouse preset may turn them off
  disableTopValues?: boolean;
  isAutoSliceColumn?: boolean;
  autoSlices?: string[];
  lockedAutoSlices?: string[];
  // Virtual (computed) columns are user-defined SQL expressions over other
  // columns in the fact table, rather than columns detected from the SQL.
  isVirtual?: boolean;
  // The raw SQL expression for a virtual column, e.g. "price * quantity".
  // Inlined into generated SQL by getColumnExpression.
  sql?: string;
}

export interface FactFilterInterface {
  id: string;
  dateCreated: Date;
  dateUpdated: Date;
  name: string;
  description: string;
  value: string;
  managedBy?: "" | "api";
}

export interface FactTableInterface {
  organization: string;
  id: string;
  managedBy?: FactManagedBy;
  dateCreated: Date | null;
  dateUpdated: Date | null;
  // Last time `sql` changed. dateUpdated also moves on column and filter
  // writes, so cached query results compare against this instead. Absent on
  // fact tables whose SQL hasn't changed since this field was added.
  sqlUpdated?: Date;
  name: string;
  description: string;
  owner: string;
  projects: string[];
  tags: string[];
  datasource: string;
  userIdTypes: string[];
  userIdColumns?: Record<string, string>; // defaults to the id type names
  sql: string;
  timestampColumn?: string; // defaults to "timestamp"
  eventName: string;
  // Set when the table was created through a flow that asked. Absent on older
  // fact tables, which predate the question.
  tableType?: FactTableType;
  columns: ColumnInterface[];
  columnsError?: string | null;
  columnRefreshPending?: boolean;
  filters: FactFilterInterface[];
  archived?: boolean;
  autoSliceUpdatesEnabled?: boolean;
  // Null/undefined means the pipeline is disabled for this fact table.
  aggregatedFactTableSettings?: z.infer<
    typeof aggregatedFactTableSettingsValidator
  > | null;
}

// A column with the heavy `jsonFields` map excluded. Fetch the full fact table
// by id (useFullFactTable) when JSON sub-fields are needed (e.g. the
// metric/filter editors). Direct `.jsonFields` access on this type is a compile
// error, but the guard is only structural: because `jsonFields` is optional on
// ColumnInterface, a slim column still assigns to a `ColumnInterface` /
// `Pick<FactTableInterface, "columns">` param, so passing a definitions fact
// table into a helper that reads `jsonFields` internally (e.g.
// getColumnExpression) is NOT caught by the compiler — always source such
// helpers from the full fact table.
export type FactTableColumnDefinition = Omit<ColumnInterface, "jsonFields">;

// Slimmed fact table returned by the definitions endpoint. The `sql` field is
// excluded and each column omits `jsonFields`; fetch the full fact table by id
// when either is needed.
export type FactTableDefinition = Omit<
  FactTableInterface,
  "sql" | "columns"
> & {
  columns: FactTableColumnDefinition[];
};

// Slim shape returned by GET /fact-tables?ids= — just enough to resolve
// dimension/column availability (real `jsonFields`, unlike FactTableDefinition)
// for a small id set, without shipping `sql` or the rest of the org-wide
// metadata (name, datasource, tags, ...).
export type FullFactTableColumns = Pick<
  FactTableInterface,
  "id" | "columns" | "userIdTypes"
>;

export type AggregatedFactTableSettings = z.infer<
  typeof aggregatedFactTableSettingsValidator
>;

export type ColumnRef = z.infer<typeof columnRefValidator>;

// Public share pages get the column's number format in place of its name.
export type PublicColumnRef = ColumnRef & { numberFormat?: NumberFormat };

export type FactMetricType = z.infer<typeof metricTypeValidator>;

export type ColumnAggregation = z.infer<typeof columnAggregationValidator>;

export type MetricQuantileSettings = z.infer<typeof quantileSettingsValidator>;

export type CappingType = z.infer<typeof cappingTypeValidator>;
export type MetricCappingSettings = z.infer<typeof cappingSettingsValidator>;

export type ConversionWindowUnit = z.infer<
  typeof conversionWindowUnitValidator
>;
export type MetricWindowSettings = z.infer<typeof windowSettingsValidator>;
export type LegacyMetricWindowSettings = z.infer<
  typeof legacyWindowSettingsValidator
>;
export type MetricPriorSettings = z.infer<typeof priorSettingsValidator>;

export type StandardFactMetricInterface = StandardFactMetric;
export type FunnelFactMetricInterface = FunnelFactMetric;
export type CompoundFactMetricInterface = CompoundFactMetric;

export type FactMetricInterface =
  | StandardFactMetricInterface
  | FunnelFactMetricInterface
  | CompoundFactMetricInterface;

export type LegacyColumnRef = ColumnRef & {
  filters?: string[];
  inlineFilters?: Record<string, string[]>;
};

export type RowFilter = z.infer<typeof rowFilterValidator>;
export type ConditionalInlineFilters = z.infer<
  typeof conditionalInlineFiltersValidator
>;

export type LegacyFactMetricInterface = Omit<
  FactMetricInterface,
  "windowSettings"
> & {
  windowSettings: LegacyMetricWindowSettings;
  capping?: CappingType;
  capValue?: number;

  conversionDelayHours?: number;
  hasConversionWindow?: boolean;
  conversionWindowValue?: number;
  conversionWindowUnit?: ConversionWindowUnit;
  winRisk?: number;
  loseRisk?: number;

  numerator: LegacyColumnRef;
  denominator: LegacyColumnRef | null;
};

export type CreateFactTableProps = z.infer<
  typeof createFactTablePropsValidator
>;
export type UpdateFactTableProps = z.infer<
  typeof updateFactTablePropsValidator
>;
export type PutFactTableBody = z.infer<typeof putFactTableBodyValidator>;
export type CreateFactFilterProps = z.infer<
  typeof createFactFilterPropsValidator
>;
export type UpdateFactFilterProps = z.infer<
  typeof updateFactFilterPropsValidator
>;
export type TestFactFilterProps = z.infer<typeof testFactFilterPropsValidator>;
export type TestRowFiltersProps = z.infer<typeof testRowFiltersPropsValidator>;
export type TestVirtualColumnProps = z.infer<
  typeof testVirtualColumnPropsValidator
>;
export type UpdateColumnProps = z.infer<typeof updateColumnPropsValidator>;
export type CreateColumnProps = z.infer<typeof createColumnPropsValidator>;
export type CreateVirtualColumnProps = z.infer<
  typeof createVirtualColumnPropsValidator
>;

export type CreateFactMetricProps = CreateProps<FactMetricInterface>;
export type UpdateFactMetricProps = UpdateProps<FactMetricInterface>;

/**
 * Columns detected by running a SQL query (e.g. a Fact Table or Experiment
 * Assignment Query), with their types. Returned by the test-query endpoint.
 */
export type DetectedColumn = {
  column: string;
  datatype: FactTableColumnType;
  jsonFields?: JSONColumnFields;
};

export type FactTableMap = Map<string, FactTableInterface>;

// Accepts both full fact tables and slimmed definitions. Use for utils that
// don't read `sql` or per-column `jsonFields`.
export type FactTableDefinitionMap = Map<string, FactTableDefinition>;

export type FactFilterTestResults = {
  sql: string;
  duration?: number;
  error?: string;
  results?: TestQueryRow[];
};

export type RowFilterTestResults = FactFilterTestResults & {
  // The generated WHERE clause body, shown next to the sample rows so the user
  // can see what their filters compile to. Only the dialect can build it, so it
  // comes back with the results rather than being derived on the front-end.
  where: string;
  // The whole query, when the filters apply to SQL we generated
  generatedSql?: string;
};

// Cached explorations that use a virtual column, shown before it's deleted.
export type ColumnCachedExplorations = {
  total: number;
  explorations: {
    id: string;
    datasetType: DatasetType;
    dateUpdated: Date;
    url: string;
  }[];
};

import { TemplateVariables } from "shared/types/sql";
import {
  CappingType,
  LegacyMetricWindowSettings,
  MetricCappingSettings,
  MetricPriorSettings,
  MetricWindowSettings,
} from "./fact-table";
import { Queries } from "./query";

export type Operator = "=" | "!=" | "~" | "!~" | ">" | "<" | "<=" | ">=" | "=>";
export type MetricType = "binomial" | "count" | "duration" | "revenue";
export type MetricStatus = "active" | "archived";

// Keep MetricStats in sync with gbstats
export interface MetricStats {
  users: number;
  count: number;
  stddev: number;
  mean: number;
  //used in cluster experiments.
  sub_count?: number;
}

export interface LegacyMetricAnalysis {
  createdAt: Date;
  segment?: string;
  average: number;
  stddev?: number;
  count?: number;
  histogram?: { b: string; c: number }[];
  dates: { d: Date; v: number; s?: number; c?: number }[];
}

export interface Condition {
  column: string;
  operator: Operator;
  value: string;
}

// admin is used for Official Metrics and can be managed by any admin, even in the UI
// We have deprecated legacy metrics from having managedBy set to "admin". Existing legacy metrics will still work.
export type ManagedBy = "" | "config" | "api" | "admin";

export interface MetricInterface {
  id: string;
  organization: string;
  managedBy?: ManagedBy;
  owner: string;
  datasource: string;
  dateCreated: Date | null;
  dateUpdated: Date | null;
  name: string;
  description: string;
  tags?: string[];
  projects?: string[];
  status?: MetricStatus;

  userIdTypes?: string[];
  userIdColumns?: Record<string, string>;
  sql?: string;
  templateVariables?: TemplateVariables;
  segment?: string;
  type: MetricType;
  denominator?: string;
  inverse: boolean;
  aggregation?: string;

  ignoreNulls: boolean;
  earlyStart?: boolean;

  cappingSettings: MetricCappingSettings;
  windowSettings: MetricWindowSettings;
  priorSettings: MetricPriorSettings;

  maxPercentChange?: number;
  minPercentChange?: number;
  minSampleSize?: number;
  targetMDE?: number;

  regressionAdjustmentOverride?: boolean;
  regressionAdjustmentEnabled?: boolean;
  regressionAdjustmentDays?: number;

  // metric analysis fields
  queries: Queries;
  runStarted: Date | null;
  analysis?: LegacyMetricAnalysis;
  analysisError?: string;

  // Query Builder Props (alternative to sql)
  table?: string;
  column?: string;
  timestampColumn?: string;
  conditions?: Condition[];
  queryFormat?: "sql" | "builder";
}

// Slimmed metric returned by the definitions endpoint. Heavy fields are
// excluded; fetch the full metric by id when they're needed.
export type MetricDefinitionInterface = Omit<
  MetricInterface,
  | "sql"
  | "templateVariables"
  | "conditions"
  | "queries"
  | "analysis"
  | "analysisError"
>;

export type LegacyMetricInterface = Omit<
  MetricInterface,
  "cappingSettings" | "windowSettings" | "priorSettings"
> & {
  // make new mandatory fields optional
  cappingSettings?: MetricCappingSettings;
  windowSettings?: LegacyMetricWindowSettings;
  priorSettings?: MetricPriorSettings;

  // keep old fields around for migration
  cap?: number;
  capping?: CappingType;
  capValue?: number;
  conversionWindowHours?: number;
  conversionDelayHours?: number;
  winRisk?: number;
  loseRisk?: number;
  userIdType?: "anonymous" | "user" | "either";
  userIdColumn?: string;
  anonymousIdColumn?: string;
};

export type InsertMetricProps = Pick<
  MetricInterface,
  | "name"
  | "type"
  | "sql"
  | "id"
  | "organization"
  | "datasource"
  | "dateCreated"
  | "dateUpdated"
  | "userIdTypes"
  | "managedBy"
  | "projects"
>;

export type MetricUsageSummary = {
  metricId: string;
  usageCount: number;
  // ISO date of the latest snapshot attempt among the experiments
  lastUsed: string | null;
};

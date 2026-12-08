import type { DimensionTiming } from "shared/validators";
import { Queries } from "./query";

export interface DimensionInterface {
  id: string;
  organization: string;
  managedBy?: "" | "api" | "config";
  owner: string;
  datasource: string;
  description?: string;
  userIdType: string;
  name: string;
  sql: string;
  // Absent means "none"
  timing?: DimensionTiming;
  // Shown in results for units with no value; absent/empty uses the default sentinel
  nullLabel?: string;
  // Absent means off
  precompute?: boolean;
  // Absent or empty means all projects
  projects?: string[];
  dateCreated: Date | null;
  dateUpdated: Date | null;
}

export interface DimensionSlicesResult {
  dimension: string;
  dimensionSlices: { name: string; percent: number }[];
}

export interface DimensionSlicesInterface {
  id: string;
  organization: string;

  runStarted: Date;
  queries: Queries;
  error?: string;

  datasource: string;
  exposureQueryId: string;

  results: DimensionSlicesResult[];
  // Runs started from the Dimensions page save their results to the
  // assignment query's Top Values dimensions when they finish
  applyValues?: boolean;
  // Dimension keys whose values the run changed, once applied
  changedDimensions?: string[];
}

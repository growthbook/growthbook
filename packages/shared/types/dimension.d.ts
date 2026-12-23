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
  // How many values the dimension has, missing on older runs
  totalValues?: number;
}

export interface DimensionSlicesInterface {
  id: string;
  organization: string;

  runStarted: Date;
  queries: Queries;
  error?: string;
  // Set by a cancel; the runner never writes it, so starting can't clear it
  cancelledAt?: Date;
  // Save to the query's Top Values exposure dimensions once it succeeds
  applyWhenFinished?: boolean;

  datasource: string;
  exposureQueryId: string;

  results: DimensionSlicesResult[];
}

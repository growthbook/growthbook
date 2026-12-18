import { DimensionFindingComputedRow } from "shared/enterprise";

export type ResolvedDimensionStatus =
  | "pending"
  | "succeeded"
  | "failed"
  | "skipped";

export type ResolvedDimensionFindings = {
  experiment: string;
  phase: number;
  snapshotId: string;
  status: "analyzing" | "done";
  dimensions: Record<
    string,
    { status: ResolvedDimensionStatus; snapshotId: string | null }
  >;
  familySize: number;
  testsByMetric: Record<string, number>;
  rows: DimensionFindingComputedRow[];
};

export type DimensionFindingsStatus = {
  snapshotId: string;
  status: "analyzing" | "done";
};

export type DimensionFindingsResponse = {
  status: 200;
  findings: ResolvedDimensionFindings | null;
  latest: DimensionFindingsStatus | null;
};

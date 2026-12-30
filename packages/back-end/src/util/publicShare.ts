import { maxBy, pick } from "lodash";
import {
  ExperimentMetricInterface,
  getColumnRefNumberFormat,
  getFactTableIdColumns,
  getMetricAutoSliceFactTableIds,
  isFactMetric,
} from "shared/experiments";
import {
  CustomMetricSlice,
  ExperimentInterface,
} from "shared/types/experiment";
import {
  ExperimentSnapshotInterface,
  ExperimentSnapshotTraffic,
} from "shared/types/experiment-snapshot";
import { ExperimentSnapshotReportInterface } from "shared/types/report";
import {
  ColumnRef,
  FactMetricInterface,
  FactTableInterface,
  PublicColumnRef,
} from "shared/types/fact-table";
import { DimensionInterface } from "shared/types/dimension";
import { MetricGroupInterface } from "shared/types/metric-groups";
import { ProjectInterface } from "shared/types/project";

// What a public share link returns to anyone holding it, no account needed.
// Each function lists the fields the public pages read; a field added to one of
// these documents later stays private until it is listed here. Nothing that
// holds SQL, filter values, or values sampled from the warehouse belongs here.

export function toPublicExperiment(experiment: ExperimentInterface) {
  return {
    ...pick(experiment, [
      "id",
      "uid",
      "organization",
      "project",
      "name",
      "description",
      "hypothesis",
      "type",
      "status",
      "archived",
      "results",
      "shareLevel",
      "trackingKey",
      "dateCreated",
      "userIdType",
      "isClusterExperiment",
      "goalMetrics",
      "secondaryMetrics",
      "guardrailMetrics",
      "activationMetric",
      "metricOverrides",
      "customMetricSlices",
      "regressionAdjustmentEnabled",
      "decisionFrameworkSettings",
      "statusUpdateSchedule",
      "dismissedWarnings",
      "banditStage",
      "banditStageDateStarted",
      "banditScheduleValue",
      "banditScheduleUnit",
      "banditBurnInValue",
      "banditBurnInUnit",
      "banditConversionWindowValue",
      "banditConversionWindowUnit",
    ]),
    // Pages read only whether one is set: without it the status is "No data".
    datasource: experiment.datasource ? "hidden" : "",
    nextScheduledStatusUpdate: experiment.nextScheduledStatusUpdate
      ? pick(experiment.nextScheduledStatusUpdate, ["type", "date"])
      : undefined,
    analysisSummary: experiment.analysisSummary
      ? pick(experiment.analysisSummary, ["phase", "health", "resultsStatus"])
      : undefined,
    variations: experiment.variations.map((v) =>
      pick(v, ["id", "key", "name", "description", "screenshots"]),
    ),
    phases: experiment.phases.map((p) =>
      pick(p, [
        "dateStarted",
        "dateEnded",
        "variationWeights",
        "variations",
        "banditEvents",
      ]),
    ),
  };
}

// Query and analysis errors can quote the failed SQL. Only the fixed codes the
// pages understand pass through.
const publicError = (error: string | undefined) =>
  !error
    ? undefined
    : ["NO_ROWS_IN_UNIT_QUERY", "TOO_MANY_ROWS"].includes(error)
      ? error
      : "Failed";

const withPublicError = <T extends { error?: string }>(value: T | undefined) =>
  value ? { ...value, error: publicError(value.error) } : undefined;

// The per-dimension breakdown names warehouse values and no public page reads it.
const toPublicTraffic = (traffic: ExperimentSnapshotTraffic | undefined) =>
  traffic
    ? {
        ...pick(traffic, ["overall", "multipleExposures"]),
        dimension: {},
        error: publicError(traffic.error),
      }
    : undefined;

export function toPublicSnapshot(snapshot: ExperimentSnapshotInterface) {
  const { settings, health } = snapshot;
  return {
    ...pick(snapshot, [
      "id",
      "experiment",
      "phase",
      "dimension",
      "dateCreated",
      "status",
      "type",
      "multipleExposures",
    ]),
    error: snapshot.error ? "Snapshot failed" : undefined,
    analyses: snapshot.analyses.map((a) => ({
      ...pick(a, [
        "analysisKey",
        "settings",
        "dateCreated",
        "status",
        "results",
      ]),
      error: publicError(a.error),
    })),
    health: health
      ? {
          ...pick(health, ["power", "covariateImbalance"]),
          traffic: toPublicTraffic(health.traffic),
          clusterTraffic: toPublicTraffic(health.clusterTraffic),
          // Cluster ids are warehouse values; the pages show only the largest.
          clusterUnits: health.clusterUnits
            ? {
                clusters: [maxBy(health.clusterUnits.clusters, "pct")].filter(
                  (c) => !!c,
                ),
                error: publicError(health.clusterUnits.error),
              }
            : undefined,
          clusterAssignment: withPublicError(health.clusterAssignment),
          clusterSubUnitMapping: withPublicError(health.clusterSubUnitMapping),
          subUnitMultipleExposures: withPublicError(
            health.subUnitMultipleExposures,
          ),
        }
      : undefined,
    updateScope: snapshot.updateScope
      ? {
          kind: snapshot.updateScope.kind,
          base: pick(snapshot.updateScope.base, ["dateCreated"]),
        }
      : undefined,
    queries: snapshot.queries.map((q) => pick(q, ["name", "status"])),
    settings: {
      ...pick(settings, [
        "startDate",
        "endDate",
        "goalMetrics",
        "secondaryMetrics",
        "guardrailMetrics",
        "activationMetric",
        "attributionModel",
        "lookbackOverride",
        "regressionAdjustmentEnabled",
        "precomputedUnitDimensionIds",
        "exposureQueryIdentifierType",
        "isClusterExperiment",
        "clusterSubUnitIdentifier",
        "clusterLevelMetricIds",
      ]),
      dimensions: settings.dimensions.map((d) => pick(d, ["id"])),
      metricSettings: settings.metricSettings.map((m) => ({
        id: m.id,
        computedSettings: m.computedSettings
          ? pick(m.computedSettings, [
              "properPrior",
              "properPriorMean",
              "properPriorStdDev",
              "regressionAdjustmentReason",
              "regressionAdjustmentDays",
              "regressionAdjustmentEnabled",
              "regressionAdjustmentAvailable",
            ])
          : undefined,
      })),
    },
  };
}

export function toPublicReport(report: ExperimentSnapshotReportInterface) {
  return {
    ...pick(report, [
      "id",
      "uid",
      "organization",
      "type",
      "title",
      "description",
      "shareLevel",
      "editLevel",
      "dateCreated",
      "experimentId",
    ]),
    experimentMetadata: {
      type: report.experimentMetadata.type,
      phases: report.experimentMetadata.phases.map((p) =>
        pick(p, ["dateStarted", "dateEnded", "variationWeights"]),
      ),
      variations: report.experimentMetadata.variations.map((v) =>
        pick(v, ["id", "key", "name"]),
      ),
    },
    experimentAnalysisSettings: pick(report.experimentAnalysisSettings, [
      "goalMetrics",
      "secondaryMetrics",
      "guardrailMetrics",
      "activationMetric",
      "metricOverrides",
      "customMetricSlices",
      "attributionModel",
      "lookbackOverride",
      "differenceType",
      "userIdType",
      "exposureQueryIdentifierType",
    ]),
  };
}

const toPublicColumnRef = (
  ref: ColumnRef | null,
  getFactTable: (id: string) => FactTableInterface | undefined,
): PublicColumnRef | null =>
  ref
    ? {
        ...pick(ref, ["factTableId", "aggregation"]),
        // "$$count" and the like are ours; anything else names a real column.
        column: ref.column.startsWith("$$") ? ref.column : "",
        numberFormat: getColumnRefNumberFormat(ref, getFactTable),
      }
    : null;

export function toPublicMetric(
  metric: ExperimentMetricInterface,
  getFactTable: (id: string) => FactTableInterface | undefined,
) {
  const common = pick(metric, [
    "id",
    "name",
    "description",
    "tags",
    "managedBy",
    "inverse",
    "cappingSettings",
    "windowSettings",
    "priorSettings",
    "minSampleSize",
    "minPercentChange",
    "maxPercentChange",
    "targetMDE",
    "regressionAdjustmentOverride",
    "regressionAdjustmentEnabled",
    "regressionAdjustmentDays",
  ]);
  if (!isFactMetric(metric)) {
    return { ...common, ...pick(metric, ["type", "denominator"]) };
  }
  return {
    ...common,
    ...pick(metric, [
      "metricType",
      "displayAsPercentage",
      "replaces",
      "metricAutoSlices",
      "lowerCappingSettings",
      "quantileSettings",
    ]),
    numerator: toPublicColumnRef(metric.numerator, getFactTable),
    denominator: toPublicColumnRef(metric.denominator, getFactTable),
    // Row filters hold warehouse values; the pages need the lists to exist.
    funnelSettings: metric.funnelSettings
      ? {
          steps: metric.funnelSettings.steps.map((s) => ({
            ...pick(s, ["name", "optional", "factTableId"]),
            rowFilters: [],
          })),
        }
      : undefined,
    compoundSettings: metric.compoundSettings
      ? {
          components: metric.compoundSettings.components.map((c) => ({
            factTableId: c.factTableId,
            rowFilters: [],
          })),
        }
      : undefined,
  };
}

// Identifier columns are dropped here because the pages can't tell which they are.
export function toPublicFactTable(
  factTable: FactTableInterface,
  factMetrics: FactMetricInterface[],
  customMetricSlices: CustomMetricSlice[] = [],
) {
  const slicingMetrics = factMetrics.filter((m) =>
    getMetricAutoSliceFactTableIds(m).includes(factTable.id),
  );
  const autoSliceColumns = slicingMetrics.flatMap(
    (m) => m.metricAutoSlices ?? [],
  );
  const customSliceColumns = slicingMetrics.length
    ? customMetricSlices.flatMap((s) => s.slices.map(({ column }) => column))
    : [];
  const slicedColumns = new Set([...autoSliceColumns, ...customSliceColumns]);
  const idColumns = getFactTableIdColumns(factTable);

  return {
    ...pick(factTable, ["id", "userIdTypes"]),
    columns: factTable.columns
      .filter(
        (c) => slicedColumns.has(c.column) && !idColumns.includes(c.column),
      )
      .map((c) => ({
        ...pick(c, [
          "column",
          "name",
          "datatype",
          "deleted",
          "isAutoSliceColumn",
        ]),
        // Slice levels are values sampled from the warehouse.
        ...(autoSliceColumns.includes(c.column) ? pick(c, ["autoSlices"]) : {}),
      })),
  };
}

export const toPublicDimension = (dimension: DimensionInterface) =>
  pick(dimension, ["id", "name"]);

export const toPublicMetricGroup = (group: MetricGroupInterface) =>
  pick(group, ["id", "metrics"]);

export const toPublicProject = (project: ProjectInterface) => ({
  id: project.id,
  settings: pick(project.settings ?? {}, [
    "statsEngine",
    "confidenceLevel",
    "pValueThreshold",
  ]),
});

import { mapValues, maxBy, pick } from "lodash";
import { ExperimentMetricInterface, isFactMetric } from "shared/experiments";
import { ExperimentInterface } from "shared/types/experiment";
import {
  ExperimentSnapshotInterface,
  ExperimentSnapshotTraffic,
  SnapshotMetric,
} from "shared/types/experiment-snapshot";
import { ExperimentSnapshotReportInterface } from "shared/types/report";
import { ColumnRef, FactTableInterface } from "shared/types/fact-table";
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
      // Only whether one is set is read: without it the status reads "No data".
      "datasource",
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

const toPublicMetricResult = (metric: SnapshotMetric): SnapshotMetric =>
  metric.computeFailed
    ? {
        ...metric,
        errorMessage: metric.queryFailed ? "Query failed" : "Analysis failed",
      }
    : metric;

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
      ...pick(a, ["analysisKey", "settings", "dateCreated", "status"]),
      results: a.results.map((dimension) => ({
        ...dimension,
        variations: dimension.variations.map((variation) => ({
          ...variation,
          metrics: mapValues(variation.metrics, toPublicMetricResult),
        })),
      })),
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

// The column is kept because number formatting is looked up by it.
const toPublicColumnRef = (ref: ColumnRef | null) =>
  ref
    ? pick(ref, [
        "factTableId",
        "column",
        "aggregation",
        "aggregateFilterColumn",
      ])
    : null;

export function toPublicMetric(metric: ExperimentMetricInterface) {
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
    numerator: toPublicColumnRef(metric.numerator),
    denominator: toPublicColumnRef(metric.denominator),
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

// Slice levels are values sampled from the warehouse, so they are kept only for
// the columns the shared metrics slice on.
export function toPublicFactTable(
  factTable: FactTableInterface,
  slicedColumns: string[],
) {
  return {
    ...pick(factTable, ["id", "userIdTypes", "userIdColumns"]),
    columns: factTable.columns.map((c) => ({
      ...pick(c, [
        "column",
        "name",
        "datatype",
        "numberFormat",
        "deleted",
        "isAutoSliceColumn",
      ]),
      ...(slicedColumns.includes(c.column) ? pick(c, ["autoSlices"]) : {}),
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

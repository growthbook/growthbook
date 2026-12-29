import { DEFAULT_PROPER_PRIOR_STDDEV } from "shared/constants";
import { ExperimentMetricInterface } from "shared/experiments";
import { POWER_CALCULATION_LOOKBACK_WEEKS } from "shared/power";
import { ExperimentSnapshotSettings } from "shared/types/experiment-snapshot";
import { PopulationDataInterface } from "shared/types/population-data";
import type { PopulationDataQuerySettings } from "shared/types/query";
import { ReqContext } from "back-end/types/request";
import {
  FactTableMap,
  getFactTableMap,
} from "back-end/src/models/FactTableModel";
import { getMetricMap } from "back-end/src/models/MetricModel";
import { PopulationDataQueryRunner } from "back-end/src/queryRunners/PopulationDataQueryRunner";
import { SourceIntegrationInterface } from "back-end/src/types/Integration";

// TODO customizable lookback window
const POPULATION_LOOKBACK_DAYS = 7 * POWER_CALCULATION_LOOKBACK_WEEKS;

export type PopulationDataRunProps = Pick<
  PopulationDataInterface,
  | "datasourceId"
  | "sourceType"
  | "sourceId"
  | "userIdType"
  | "rowFilters"
  | "trackingKey"
  | "populationId"
> & { metricIds: string[] };

/**
 * Creates a PopulationData document and starts its queries. Shared by the
 * legacy POST /population-data route and power calculations. Whether an
 * earlier result can be reused is the caller's decision.
 */
export async function startPopulationDataRun(
  context: ReqContext,
  integration: SourceIntegrationInterface,
  {
    metricIds,
    datasourceId,
    sourceType,
    sourceId,
    userIdType,
    rowFilters,
    trackingKey,
    populationId,
  }: PopulationDataRunProps,
  {
    metricMap,
    factTableMap,
  }: {
    metricMap?: Map<string, ExperimentMetricInterface>;
    factTableMap?: FactTableMap;
  } = {},
): Promise<PopulationDataQueryRunner> {
  const today = new Date();
  const lookbackStart = new Date(today);
  lookbackStart.setDate(lookbackStart.getDate() - POPULATION_LOOKBACK_DAYS);

  const snapshotSettings: ExperimentSnapshotSettings = {
    dimensions: [],
    metricSettings: [],
    goalMetrics: metricIds,
    secondaryMetrics: [],
    guardrailMetrics: [],
    activationMetric: null,
    defaultMetricPriorSettings: {
      proper: false,
      mean: 0,
      stddev: DEFAULT_PROPER_PRIOR_STDDEV,
      override: false,
    },
    regressionAdjustmentEnabled: false,
    attributionModel: "firstExposure",
    experimentId: "",
    queryFilter: "",
    segment: "",
    skipPartialData: false,
    datasourceId,
    exposureQueryId: "",
    startDate: lookbackStart,
    endDate: today,
    variations: [],
  };

  const populationSettings: PopulationDataQuerySettings = {
    startDate: lookbackStart,
    endDate: today,
    userIdType,
    sourceType,
    sourceId,
    ...(rowFilters?.length ? { rowFilters } : {}),
    ...(trackingKey ? { trackingKey } : {}),
    ...(populationId ? { populationId } : {}),
  };

  const model = await context.models.populationData.create({
    ...populationSettings,

    datasourceId,
    queries: [],
    runStarted: null,
    status: "running",

    units: [],
    metrics: [],
  });
  const queryRunner = new PopulationDataQueryRunner(
    context,
    model,
    integration,
    true,
  );

  await queryRunner
    .startAnalysis({
      populationSettings,
      snapshotSettings,
      metricMap: metricMap ?? (await getMetricMap(context)),
      factTableMap: factTableMap ?? (await getFactTableMap(context)),
    })
    .catch((e) => {
      context.models.populationData.updateById(model.id, {
        status: "error",
        error: e.message,
      });
    });

  return queryRunner;
}

import { postFactMetricAnalysisValidator } from "shared/validators";
import { MetricAnalysisSettings } from "shared/types/metric-analysis";
import { isFactCompoundMetric, isFactFunnelMetric } from "shared/experiments";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { createMetricAnalysis } from "back-end/src/services/metric-analysis";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getFactTableMap } from "back-end/src/models/FactTableModel";
import { NotFoundError } from "back-end/src/util/errors";

export const postFactMetricAnalysis = createApiRequestHandler(
  postFactMetricAnalysisValidator,
)(async (req) => {
  const context = req.context;
  const id = req.params.id;

  const {
    userIdType,
    lookbackDays,
    populationType = "factTable",
    populationId,
    useCache,
    additionalNumeratorFilters,
    additionalDenominatorFilters,
  } = req.body ?? {};

  const factMetric = await context.models.factMetrics.getById(id);

  if (!factMetric) {
    throw new NotFoundError("Fact metric not found");
  }

  const datasource = await getDataSourceById(context, factMetric.datasource);

  if (!datasource) {
    throw new Error("Datasource not found");
  }

  if (!req.context.permissions.canRunMetricQueries(datasource)) {
    req.context.permissions.throwPermissionError();
  }

  if (
    !context.hasPremiumFeature("metric-populations") &&
    populationType !== "factTable"
  ) {
    throw new Error("Custom metric populations are a premium feature");
  }

  if (isFactFunnelMetric(factMetric)) {
    throw new Error("Metric analysis is not supported for funnel metrics");
  }
  if (isFactCompoundMetric(factMetric)) {
    throw new Error("Metric analysis is not supported for compound metrics");
  }

  // Get fact table to determine default user ID types
  const factTableMap = await getFactTableMap(context);
  const factTable = factTableMap.get(factMetric.numerator.factTableId);
  if (!factTable) {
    throw new Error("Fact table not found");
  }

  // Create default settings similar to frontend defaults (getAnalysisSettingsForm)
  const endOfToday = new Date();
  endOfToday.setHours(23, 59, 59, 999);

  const lookbackDaysValue = lookbackDays ?? 30;
  const startDate = new Date(endOfToday);
  startDate.setDate(startDate.getDate() - lookbackDaysValue);
  startDate.setHours(0, 0, 0, 0);

  const metricAnalysisSettings: MetricAnalysisSettings = {
    userIdType: userIdType ?? factTable.userIdTypes?.[0] ?? "",
    startDate,
    endDate: endOfToday,
    lookbackDays: lookbackDaysValue,
    populationType,
    populationId: populationId ?? null,
    additionalNumeratorFilters,
    additionalDenominatorFilters,
  };

  // Create the metric analysis
  const queryRunner = await createMetricAnalysis(
    context,
    factMetric,
    metricAnalysisSettings,
    "metric",
    useCache ?? true,
  );

  return {
    metricAnalysis: {
      id: queryRunner.model.id,
      status: queryRunner.model.status,
      settings: queryRunner.model.settings,
      queryIds: queryRunner.model.queries.map((q) => q.query),
    },
  };
});

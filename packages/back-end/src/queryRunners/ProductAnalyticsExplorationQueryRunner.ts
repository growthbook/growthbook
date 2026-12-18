import { ProductAnalyticsExplorationParams } from "shared/types/integrations";
import {
  ProductAnalyticsExploration,
  ProductAnalyticsResult,
  PopulationQueryInput,
} from "shared/validators";
import { FactMetricInterface, FactTableMap } from "shared/types/fact-table";
import { Queries, QueryStatus } from "shared/types/query";
import { hasPopulationSourceType } from "shared/populations";
import {
  nameVariationDimensionValues,
  transformProductAnalyticsRowsToResult,
} from "shared/enterprise";
import { UpdateProps } from "shared/types/base-model";
import { SQL_ROW_LIMIT } from "shared/sql";
import SqlIntegration from "back-end/src/integrations/SqlIntegration";
import { QueryRunner } from "./QueryRunner";
import { QueryMap } from "./QueryExecutor";

export class ProductAnalyticsExplorationQueryRunner extends QueryRunner<
  ProductAnalyticsExploration,
  ProductAnalyticsExplorationParams,
  ProductAnalyticsResult
> {
  private factTableMap?: FactTableMap;
  private factMetricMap?: Map<string, FactMetricInterface>;
  private population: PopulationQueryInput | null = null;

  checkPermissions(): boolean {
    const datasetType = this.model.config?.dataset?.type;
    if (!datasetType) return false;
    return this.context.permissions.canRunProductAnalyticsExplorationQueries(
      this.integration.datasource,
      datasetType,
    );
  }

  async startQueries(
    params: ProductAnalyticsExplorationParams,
  ): Promise<Queries> {
    this.factTableMap = params.factTableMap;
    this.factMetricMap = params.factMetricMap;
    this.population = params.population;

    if (!(this.integration instanceof SqlIntegration)) {
      throw new Error("Product Analytics only supports SQL data sources");
    }

    const { sql } = this.integration.getProductAnalyticsQuery(
      this.model.config,
      {
        factTableMap: this.factTableMap,
        metricMap: this.factMetricMap,
        population: this.population,
      },
    );
    return [
      await this.startQuery({
        name: "productAnalyticsExploration",
        query: sql,
        dependencies: [],
        run: (query, setExternalId, queryMetadata) =>
          (this.integration as SqlIntegration).runProductAnalyticsQuery(
            query,
            setExternalId,
            queryMetadata,
          ),
        metadata: { factTableIds: Array.from(params.factTableMap.keys()) },
        queryType: "productAnalyticsExploration",
      }),
    ];
  }
  async runAnalysis(queryMap: QueryMap): Promise<ProductAnalyticsResult> {
    const query = queryMap.get("productAnalyticsExploration");
    if (!query) {
      throw new Error("Product analytics exploration query not found");
    }
    const rows = query.result as Record<string, unknown>[];
    if (!rows) {
      throw new Error("Product analytics exploration query result not found");
    }
    if (this.model.config.chartType === "rawTable") {
      return {
        rows: [],
        rawRows: rows.slice(0, SQL_ROW_LIMIT),
        truncated: rows.length > SQL_ROW_LIMIT,
      };
    }
    const { orderedMetricIds } = (
      this.integration as SqlIntegration
    ).getProductAnalyticsQuery(this.model.config, {
      factTableMap: this.factTableMap as FactTableMap,
      metricMap: this.factMetricMap as Map<string, FactMetricInterface>,
      population: this.population,
    });

    const resp = transformProductAnalyticsRowsToResult(
      this.model.config,
      rows,
      orderedMetricIds,
    );
    if (
      !this.population ||
      !hasPopulationSourceType(this.population, "experimentExposure")
    ) {
      return { rows: resp.rows };
    }
    return {
      rows: nameVariationDimensionValues(
        this.model.config.dimensions,
        resp.rows,
        this.population.variations,
      ),
      populationPhase: this.population.phase,
    };
  }
  async getLatestModel(): Promise<ProductAnalyticsExploration> {
    const model = await this.context.models.analyticsExplorations.getById(
      this.model.id,
    );
    if (!model) {
      throw new Error("Product analytics exploration not found");
    }
    return model;
  }
  async updateModel({
    status,
    queries,
    runStarted,
    result,
    error,
  }: {
    status: QueryStatus;
    queries: Queries;
    runStarted?: Date | undefined;
    result?: ProductAnalyticsResult | undefined;
    error?: string | undefined;
  }): Promise<ProductAnalyticsExploration> {
    const updates: UpdateProps<ProductAnalyticsExploration> = {
      queries,
      error,
      result,
      status:
        status === "running"
          ? "running"
          : status === "failed"
            ? "error"
            : "success",
    };
    if (runStarted) {
      updates.runStarted = runStarted;
    }

    const latest = await this.getLatestModel();
    const updated = await this.context.models.analyticsExplorations.update(
      latest,
      updates,
    );
    return updated;
  }
}

import {
  ExperimentDimension,
  DimensionSlicesQueryResponseRows,
} from "shared/types/integrations";
import {
  DimensionSlicesInterface,
  DimensionSlicesResult,
} from "shared/types/dimension";
import { Queries } from "shared/types/query";
import { ExposureQuery } from "shared/types/datasource";
import { getExposureQueryIdentifierTypes } from "shared/util";
import {
  getDimensionSlicesById,
  updateDimensionSlices,
} from "back-end/src/models/DimensionSlicesModel";
import { applyDimensionValuesRun } from "back-end/src/services/dimensions";
import { logger } from "back-end/src/util/logger";
import { QueryRunner } from "./QueryRunner";
import { QueryMap } from "./QueryExecutor";
export type DimensionSlicesParams = {
  exposureQueryId: string;
  lookbackDays: number;
};

/**
 * Level counts work on any identifier the query declares. Prefers the legacy
 * `userIdType` so reordering doesn't change the slices, but not once the query
 * stops declaring it.
 */
export function getDimensionSlicesIdentifierType(
  query: Pick<ExposureQuery, "userIdType" | "userIdTypes">,
): string {
  const declared = getExposureQueryIdentifierTypes(query);
  return declared.includes(query.userIdType)
    ? query.userIdType
    : (declared[0] ?? "");
}

export class DimensionSlicesQueryRunner extends QueryRunner<
  DimensionSlicesInterface,
  DimensionSlicesParams,
  DimensionSlicesResult[]
> {
  checkPermissions(): boolean {
    return this.context.permissions.canRunHealthQueries(
      this.integration.datasource,
    );
  }

  async startQueries(params: DimensionSlicesParams): Promise<Queries> {
    const exposureQuery = (
      this.integration.datasource.settings?.queries?.exposure || []
    ).find((q) => q.id === params.exposureQueryId);

    const dimensions: ExperimentDimension[] = (
      exposureQuery?.dimensions || []
    ).map((id) => ({
      type: "experiment",
      id,
    }));

    if (!dimensions.length) {
      throw new Error(
        "Exposure query must have at least 1 dimension to get dimension slices.",
      );
    }

    return [
      await this.startQuery({
        name: "dimensionSlices",
        query: this.integration.getDimensionSlicesQuery({
          exposureQuery: {
            query: exposureQuery?.query ?? "",
            identifierType: exposureQuery
              ? getDimensionSlicesIdentifierType(exposureQuery)
              : "",
            columnMapping: exposureQuery?.columnMapping,
          },
          dimensions: dimensions,
          lookbackDays: params.lookbackDays,
        }),
        dependencies: [],
        run: (query, setExternalId, queryMetadata) =>
          this.integration.runDimensionSlicesQuery(
            query,
            setExternalId,
            queryMetadata,
          ),
        queryType: "dimensionSlices",
      }),
    ];
  }
  async runAnalysis(queryMap: QueryMap): Promise<DimensionSlicesResult[]> {
    const dimensionSlices = queryMap.get("dimensionSlices")
      ?.result as DimensionSlicesQueryResponseRows;

    // Group by experiment and exposureQuery
    const dimValueMap = new Map<string, { name: string; percent: number }[]>();
    dimensionSlices.forEach((d) => {
      const dimName = d.dimension_name.replace(/^dim_exp_/g, "");
      const dimArray = dimValueMap.get(dimName);
      if (dimArray) {
        dimArray.push({
          name: d.dimension_value,
          percent: 100.0 * (d.units / d.total_units),
        });
      } else {
        dimValueMap.set(dimName, [
          {
            name: d.dimension_value,
            percent: 100.0 * (d.units / d.total_units),
          },
        ]);
      }
    });

    const results: DimensionSlicesResult[] = [];
    dimValueMap.forEach((dimValues, dimName) => {
      results.push({
        dimension: dimName,
        dimensionSlices: dimValues,
      });
    });
    return results;
  }
  async getLatestModel(): Promise<DimensionSlicesInterface> {
    const model = await getDimensionSlicesById(
      this.model.organization,
      this.model.id,
    );
    if (!model) throw new Error("Could not find automatic dimension model");
    return model;
  }
  async updateModel({
    queries,
    runStarted,
    result: results,
    error,
  }: {
    queries: Queries;
    runStarted?: Date | undefined;
    result?: DimensionSlicesResult[] | undefined;
    error?: string | undefined;
  }): Promise<DimensionSlicesInterface> {
    const model = await updateDimensionSlices(this.model, {
      queries,
      runStarted,
      results,
      error,
    });
    // Once, when a run from the Dimensions page finishes
    if (
      !model.applyValues ||
      !results ||
      error ||
      model.changedDimensions !== undefined
    ) {
      return model;
    }
    try {
      const changedDimensions = await applyDimensionValuesRun(
        this.context,
        model,
        results,
      );
      return updateDimensionSlices(model, { changedDimensions });
    } catch (e) {
      logger.error(e, "Failed to save dimension values from run " + model.id);
      return updateDimensionSlices(model, {
        changedDimensions: [],
        error: `Values could not be saved: ${e.message}`,
      });
    }
  }
}

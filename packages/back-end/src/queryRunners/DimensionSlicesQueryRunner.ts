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
    const totalValues = new Map<string, number>();
    dimensionSlices.forEach((d) => {
      const dimName = d.dimension_name.replace(/^dim_exp_/g, "");
      if (d.total_values !== undefined) {
        totalValues.set(dimName, d.total_values);
      }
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
        ...(totalValues.has(dimName)
          ? { totalValues: totalValues.get(dimName) }
          : {}),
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
    if (results?.length && !error && model.applyWhenFinished) {
      // Imported here because the dimensions service imports this runner
      const { applyFinishedDimensionValuesRun } = await import(
        "back-end/src/services/dimensions"
      );
      await applyFinishedDimensionValuesRun(this.context, model).catch((e) =>
        logger.error(e, "Failed to save a finished Top Values refresh"),
      );
    }
    return model;
  }
}

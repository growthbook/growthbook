import type {
  DataSourceInterface,
  ExposureQuery,
} from "shared/types/datasource";
import {
  findExperimentExposureQuery,
  getExperimentExposureQueryId,
} from "shared/util";

export function getExposureQuery(
  datasource: DataSourceInterface,
  exposureQueryId: string,
  userIdType?: "anonymous" | "user",
): ExposureQuery {
  const experiment = { exposureQueryId, userIdType };
  const match = findExperimentExposureQuery(datasource, experiment);

  if (!match) {
    throw new Error(
      "Unknown experiment assignment table - " +
        getExperimentExposureQueryId(experiment),
    );
  }

  return match;
}

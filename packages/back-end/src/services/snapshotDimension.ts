import { parseDimensionId } from "shared/experiments";
import { DataSourceInterface } from "shared/types/datasource";
import { ExperimentInterface } from "shared/types/experiment";
import { ApiReqContext } from "back-end/types/api";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { ReqContext } from "back-end/types/request";
import {
  canReadDimension,
  findDimensionById,
} from "back-end/src/models/DimensionModel";

function validateExperimentDimension({
  experiment,
  datasource,
  column,
}: {
  experiment: ExperimentInterface;
  datasource: DataSourceInterface;
  column: string;
}): void {
  if (!experiment.exposureQueryId) {
    throw new Error(
      `Cannot use an "exp:" dimension because this experiment has no exposure query configured.`,
    );
  }
  const exposureQuery = datasource.settings?.queries?.exposure?.find(
    (q) => q.id === experiment.exposureQueryId,
  );
  if (!exposureQuery?.dimensions?.includes(column)) {
    throw new Error(
      `Experiment dimension "${column}" is not available on the experiment's exposure query.`,
    );
  }
}

async function validateUserDimension({
  context,
  datasource,
  dimension,
}: {
  context: ReqContext | ApiReqContext;
  datasource: DataSourceInterface;
  dimension: string;
}): Promise<void> {
  const dimensionDoc = await findDimensionById(dimension, context.org.id);
  if (
    !dimensionDoc ||
    !context.permissions.canReadMultiProjectResource(dimensionDoc.projects)
  ) {
    throw new Error(`Dimension ${dimension} not found`);
  }
  if (!canReadDimension(context, dimensionDoc, new Set([datasource.id]))) {
    throw new Error(
      `Dimension ${dimension} belongs to a different Data Source than this experiment.`,
    );
  }
}

// Checks only the SQL dimensions a dimension string names.
async function validateSqlDimensionAccess({
  context,
  datasource,
  dimension,
}: {
  context: ReqContext | ApiReqContext;
  datasource: DataSourceInterface;
  dimension: string;
}): Promise<void> {
  const parsed = parseDimensionId(dimension);
  const ids =
    parsed.kind === "user"
      ? [parsed.id]
      : parsed.kind === "combo"
        ? parsed.constituentIds.flatMap((c) => {
            const constituent = parseDimensionId(c);
            return constituent.kind === "user" ? [constituent.id] : [];
          })
        : [];
  for (const id of ids) {
    await validateUserDimension({ context, datasource, dimension: id });
  }
}

type ReportDimensionScope = {
  dimension?: string | null;
  datasource: string;
};

// Every report path that sets a dimension calls this. An unchanged dimension
// and data source aren't checked again, so existing reports keep working.
export async function validateReportDimension(
  context: ReqContext | ApiReqContext,
  next: ReportDimensionScope,
  previous: ReportDimensionScope | null,
): Promise<void> {
  if (!next.dimension) return;
  if (
    previous &&
    previous.dimension === next.dimension &&
    previous.datasource === next.datasource
  ) {
    return;
  }
  const datasource = await getDataSourceById(context, next.datasource);
  if (!datasource)
    throw new Error(`Could not find Data Source ${next.datasource}`);
  await validateSqlDimensionAccess({
    context,
    datasource,
    dimension: next.dimension,
  });
}

/**
 * Validates a user-supplied dimension string for a snapshot create request.
 *
 * @throws {Error} if the dimension is not valid
 */
export async function validateSnapshotDimension({
  experiment,
  datasource,
  dimension,
  context,
  phase,
}: {
  experiment: ExperimentInterface;
  datasource: DataSourceInterface;
  dimension: string;
  context: ReqContext | ApiReqContext;
  phase?: number;
}): Promise<void> {
  const parsed = parseDimensionId(dimension);
  switch (parsed.kind) {
    case "invalid":
      throw new Error(parsed.reason);
    case "date":
      return;
    case "activation":
      if (!experiment.activationMetric) {
        throw new Error(
          `Cannot use "pre:activation" because this experiment has no activation metric configured.`,
        );
      }
      return;
    case "experiment":
      validateExperimentDimension({
        experiment,
        datasource,
        column: parsed.column,
      });
      return;
    case "datecutoff": {
      const phaseObj = experiment.phases[phase ?? experiment.phases.length - 1];
      const start = phaseObj?.dateStarted;
      const end = phaseObj?.dateEnded ?? new Date();
      if (start && (parsed.cutoff <= start || parsed.cutoff >= end)) {
        throw new Error(
          `The cutoff datetime must fall within the experiment phase, between ${start.toISOString()} and ${end.toISOString()}.`,
        );
      }
      return;
    }
    case "combo":
      for (const constituentId of parsed.constituentIds) {
        const constituent = parseDimensionId(constituentId);
        if (constituent.kind === "experiment") {
          validateExperimentDimension({
            experiment,
            datasource,
            column: constituent.column,
          });
        } else if (constituent.kind === "user") {
          await validateUserDimension({
            context,
            datasource,
            dimension: constituent.id,
          });
        } else {
          throw new Error(
            `Invalid combination dimension "${constituentId}". Each must be an experiment dimension ("exp:<name>") or a unit dimension id.`,
          );
        }
      }
      return;
    case "user":
      await validateUserDimension({
        context,
        datasource,
        dimension: parsed.id,
      });
      return;
  }
}

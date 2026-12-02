import { NULL_DIMENSION_VALUE } from "shared/constants";
import { getDimensionNullValue } from "shared/experiments";
import {
  Dimension,
  ExperimentDimension,
  UserDimension,
} from "shared/types/integrations";
import type { SqlDialect } from "shared/types/sql";
import { concatSql } from "back-end/src/integrations/sql/primitives/concat";

export function getDimensionValuePerUnit(
  dialect: SqlDialect,
  dimension: UserDimension | ExperimentDimension | null,
  experimentDimensionPrefix?: string,
): string {
  if (!dimension) {
    return dialect.castToString("''");
  }
  if (dimension.type === "user") {
    return `COALESCE(MAX(${dialect.castToString(
      `__dim_unit_${dimension.dimension.id}.value`,
    )}),'${dialect.escapeStringLiteral(
      getDimensionNullValue(dimension.dimension, NULL_DIMENSION_VALUE),
    )}')`;
  }
  if (dimension.type === "experiment") {
    return `SUBSTRING(
        MIN(
          ${concatSql(
            `SUBSTRING(${dialect.formatDateTimeString("e.timestamp")}, 1, 19)`,
            `coalesce(${dialect.castToString(
              `e.${experimentDimensionPrefix ?? "dim_"}${dimension.id}`,
            )}, ${dialect.castToString(`'${NULL_DIMENSION_VALUE}'`)})`,
          )}
        ),
        20,
        99999
      )`;
  }

  throw new Error("Unknown dimension type: " + (dimension as Dimension).type);
}

export function broadcastDimensionToGlobalFirstExposure(
  valueColumn: string,
  unitColumn: string,
  firstExposureTimestampColumn: string,
): string {
  return `FIRST_VALUE(${valueColumn}) OVER (
        PARTITION BY ${unitColumn}
        ORDER BY ${firstExposureTimestampColumn}
        ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
      )`;
}

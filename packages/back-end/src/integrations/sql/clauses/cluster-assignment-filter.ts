export const MULTIPLE_VARIATION_SENTINEL = "__multiple__";

const CONSISTENT_CLUSTER_INNER_ALIAS = "__cc";

export function getConsistentClusterJoin({
  sourceTable,
  clusterIdColumn,
  variationColumn = "variation",
  tableAlias,
  partitionColumns = [],
}: {
  sourceTable: string;
  clusterIdColumn: string;
  variationColumn?: string;
  tableAlias: string;
  partitionColumns?: string[];
}): string {
  const inner = CONSISTENT_CLUSTER_INNER_ALIAS;
  const keyColumns = [clusterIdColumn, ...partitionColumns];
  const groupBy = keyColumns.join(", ");
  const keyAlias = (col: string) => `${inner}_${col}`;
  const selectKeys = keyColumns
    .map((col) => `${col} AS ${keyAlias(col)}`)
    .join(", ");
  const joinOn = keyColumns
    .map((col) => `${inner}.${keyAlias(col)} = ${tableAlias}.${col}`)
    .join("\n        AND ");
  return `INNER JOIN (
      SELECT ${selectKeys}
      FROM ${sourceTable}
      GROUP BY ${groupBy}
      HAVING MIN(${variationColumn}) = MAX(${variationColumn})
        AND MAX(${variationColumn}) <> '${MULTIPLE_VARIATION_SENTINEL}'
    ) ${inner}
      ON ${joinOn}`;
}

export const MULTIPLE_CLUSTER_SENTINEL = "__multiple__";

export function getSingleClusterPerUnitCondition({
  clusterIdColumn,
  tableAlias,
}: {
  clusterIdColumn: string;
  tableAlias?: string;
}): string {
  const column = tableAlias
    ? `${tableAlias}.${clusterIdColumn}`
    : clusterIdColumn;
  return `${column} <> '${MULTIPLE_CLUSTER_SENTINEL}'`;
}

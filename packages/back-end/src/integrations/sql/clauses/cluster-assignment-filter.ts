export const MULTIPLE_VARIATION_SENTINEL = "__multiple__";

const CONSISTENT_CLUSTER_INNER_ALIAS = "__cc";

export function getConsistentClusterCondition({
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
  const correlation = [clusterIdColumn, ...partitionColumns]
    .map((col) => `${inner}.${col} = ${tableAlias}.${col}`)
    .join("\n        AND ");
  return `NOT EXISTS (
      SELECT 1
      FROM ${sourceTable} ${inner}
      WHERE ${correlation}
        AND (
          ${inner}.${variationColumn} <> ${tableAlias}.${variationColumn}
          OR ${tableAlias}.${variationColumn} = '${MULTIPLE_VARIATION_SENTINEL}'
        )
    )`;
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

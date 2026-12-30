import { FeatureInterface } from "shared/types/feature";
import { useState, useMemo, useRef, useEffect } from "react";
import { isManagedWarehouseAwaitingProvisioning } from "shared/util";
import { FeatureEvalDiagnosticsQueryResponseRows } from "shared/types/integrations";
import { QueryStatistics } from "shared/types/query";
import { Box, Flex } from "@radix-ui/themes";
import { getValidDate } from "shared/dates";
import { format } from "date-fns";
import { isNull } from "lodash";
import Button from "@/ui/Button";
import FeatureUsageSourcePickers from "@/components/Features/FeatureUsageSourcePickers";
import useFeatureUsageSource from "@/components/Features/useFeatureUsageSource";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useAuth } from "@/services/auth";
import LinkButton from "@/ui/LinkButton";
import { useAddComputedFields, useSearch } from "@/services/search";
import Callout from "@/ui/Callout";
import Frame from "@/ui/Frame";
import Link from "@/ui/Link";
import EmptyState from "@/components/EmptyState";
import { FEATURE_USAGE_ANCHOR_ID } from "@/components/Settings/EditDataSource/anchorIds";
import ManagedWarehouseNoEventsCallout from "@/components/ManagedWarehouse/ManagedWarehouseNoEventsCallout";
import Table, { TableBody, TableCell, TableHeader, TableRow } from "@/ui/Table";
import Field from "@/components/Forms/Field";
import DisplayTestQueryResults from "@/components/Settings/DisplayTestQueryResults";

type FeatureEvaluationDiagnosticsQueryResults = {
  rows?: FeatureEvalDiagnosticsQueryResponseRows;
  statistics?: QueryStatistics;
};

// Helper function to format a value for display
const formatDisplayValue = (value: unknown): string => {
  if (value === null) {
    return "null";
  } else if (value === undefined) {
    return "undefined";
  } else if (typeof value === "boolean") {
    return String(value);
  } else if (typeof value === "object") {
    return JSON.stringify(value);
  } else {
    return String(value);
  }
};

const columnField = (column: string) => `col:${column}`;

/** Diagnostics rows, with the Data Source and environments they were run for. */
export type FeatureDiagnosticsResults = {
  source: string;
  rows: Array<
    FeatureEvalDiagnosticsQueryResponseRows[number] & { __rowKey: string }
  >;
};

export default function FeatureDiagnostics({
  feature,
  savedResults,
  setSavedResults,
}: {
  feature: FeatureInterface;
  savedResults: FeatureDiagnosticsResults | null;
  setSavedResults: (results: FeatureDiagnosticsResults | null) => void;
}) {
  /** The source of the query being run, if any */
  const [loadingSource, setLoadingSource] = useState<string | null>(null);
  const [savedError, setSavedError] = useState<{
    source: string;
    message: string;
    sql: string | null;
  } | null>(null);

  const { apiCall } = useAuth();
  const settings = useOrgSettings();
  const source = useFeatureUsageSource(feature);
  const { projectDataSources, datasource, environments } = source;
  // The choice is shared with Overview, so results for another choice are hidden
  const sourceKey = JSON.stringify([
    feature.id,
    datasource?.id,
    [...environments].sort(),
  ]);
  const results = savedResults?.source === sourceKey ? savedResults.rows : null;
  const error = savedError?.source === sourceKey ? savedError.message : null;
  const errorSql = savedError?.source === sourceKey ? savedError.sql : null;
  const loading = loadingSource === sourceKey;
  // A query can finish after the choice changes; its results are then dropped
  const currentSource = useRef(sourceKey);
  useEffect(() => {
    currentSource.current = sourceKey;
  }, [sourceKey]);

  const awaitingProvisioning = datasource
    ? isManagedWarehouseAwaitingProvisioning(datasource)
    : false;
  const datasourceHasFeatureUsageQuery = !!datasource && !awaitingProvisioning;
  // Where to set up a feature usage query when no Data Source has one
  const setupDataSource = datasource
    ? null
    : (projectDataSources.find((d) => d.id === settings.defaultDataSource) ??
      projectDataSources[0]);

  // Extract all unique keys from results
  const columns = useMemo(() => {
    if (results === null || results.length === 0) return [];
    const keysSet = new Set<string>();
    // Only iterate over the first row since all rows have the same structure
    Object.keys(results[0]).forEach((key) => {
      if (key !== "__rowKey" && key !== "timestamp" && key !== "feature_key") {
        keysSet.add(key);
      }
    });

    return Array.from(keysSet);
  }, [results]);

  const evalItems = useAddComputedFields(
    results ?? [],
    (row) => {
      const timestampDate = getValidDate(row.timestamp);
      // Compute display values for all columns
      // Prefixed so a result column named "id" doesn't clash with the row key
      const displayValues: Record<string, string> = {};
      columns.forEach((key) => {
        displayValues[columnField(key)] = formatDisplayValue(row[key]);
      });

      return {
        id: row.__rowKey,
        timestamp: format(timestampDate, "PPpp"),
        timestampSort: timestampDate.getTime(),
        ...displayValues,
      } as {
        id: string;
        timestamp: string;
        timestampSort: number;
      } & Record<string, string | number>;
    },
    [results, columns],
  );

  const { items, pagination, SortableTH, searchInputProps } = useSearch({
    items: evalItems,
    defaultSortField: "timestampSort",
    defaultSortDir: -1,
    localStorageKey: "feature-diagnostics-v3",
    searchFields: ["timestamp", ...columns.map(columnField)],
    pageSize: 25,
  });

  const onRunFeatureUsageQuery = async () => {
    const source = sourceKey;
    let sql: string | null = null;
    setLoadingSource(source);
    setSavedError(null);
    try {
      const results = await apiCall<FeatureEvaluationDiagnosticsQueryResults>(
        "/query/feature-eval-diagnostic",
        {
          method: "POST",
          body: JSON.stringify({
            feature: feature.id,
            datasourceId: datasource?.id,
            environments,
          }),
        },
        (responseData) => {
          if (typeof responseData?.sql === "string") {
            sql = responseData.sql;
          }
        },
      );
      if (currentSource.current !== source) return;
      setSavedResults({
        source,
        rows: (results.rows ?? []).map((row, index) => ({
          ...row,
          __rowKey: index.toString(),
        })),
      });
    } catch (e) {
      if (currentSource.current !== source) return;
      setSavedError({
        source,
        message: e instanceof Error ? e.message : String(e),
        sql,
      });
    } finally {
      setLoadingSource((current) => (current === source ? null : current));
    }
  };

  // Empty State: Prompt user to set up a data source to view diagnostics for this feature
  if (projectDataSources.length === 0) {
    return (
      <Box className="contents container-fluid pagecontents">
        <EmptyState
          title="Feature Evaluation Diagnostics"
          description="Set up a data source to view diagnostics for this feature."
          leftButton={
            <LinkButton href="/datasources">Set up a Data Source</LinkButton>
          }
          rightButton={null}
        />
      </Box>
    );
  }

  return (
    <Box className="contents container-fluid pagecontents">
      <p>
        View recent feature evaluations along with any custom metadata
        you&apos;ve added.
      </p>

      <FeatureUsageSourcePickers source={source} />

      {datasource && awaitingProvisioning && (
        <ManagedWarehouseNoEventsCallout />
      )}

      {setupDataSource && (
        <Callout
          status="info"
          mb="4"
          action={
            <Link
              href={`/datasources/${setupDataSource.id}#${FEATURE_USAGE_ANCHOR_ID}`}
            >
              Set up a feature usage query
            </Link>
          }
        >
          Feature Evaluation Diagnostics needs a feature usage query on a Data
          Source.
        </Callout>
      )}

      {datasource && datasourceHasFeatureUsageQuery && (
        <Frame mt="4">
          {isNull(results) ? (
            <Flex justify="center">
              <Button
                onClick={onRunFeatureUsageQuery}
                disabled={loading || !datasourceHasFeatureUsageQuery}
                size="lg"
              >
                {loading
                  ? "Running..."
                  : !results
                    ? "View recent feature evaluations"
                    : "Refresh feature evaluations"}
              </Button>
            </Flex>
          ) : (
            <Flex direction="row" justify="between" my="3">
              <Box flexBasis="40%" flexShrink="1" flexGrow="0">
                <Field
                  size="legacy"
                  placeholder="Search..."
                  type="search"
                  {...searchInputProps}
                />
              </Box>

              <Button
                onClick={onRunFeatureUsageQuery}
                disabled={loading || !datasourceHasFeatureUsageQuery}
              >
                {loading ? "Running..." : "Refresh feature evaluations"}
              </Button>
            </Flex>
          )}
          {error && errorSql ? (
            <Box my="3">
              <DisplayTestQueryResults
                results={[]}
                duration={0}
                sql={errorSql}
                error={error}
                expandable={true}
              />
            </Box>
          ) : error ? (
            <Callout status="error" my="3">
              <strong>Error:</strong> {error}
            </Callout>
          ) : null}
          {!error && results && results.length === 0 && (
            <Callout status="info" my="3">
              No feature evaluations found.
            </Callout>
          )}

          {items.length > 0 && (
            <>
              <Table mt="6" className="table gbtable responsive-table">
                <TableHeader>
                  <TableRow>
                    <SortableTH field="timestampSort">Timestamp</SortableTH>
                    {columns.map((key) => (
                      <SortableTH key={key} field={columnField(key)}>
                        {key
                          .split("_")
                          .map(
                            (word) =>
                              word.charAt(0).toUpperCase() +
                              word.slice(1).toLowerCase(),
                          )
                          .join(" ")}
                      </SortableTH>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell>{row.timestamp}</TableCell>
                      {columns.map((key) => (
                        <TableCell key={key}>{row[columnField(key)]}</TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {pagination}
            </>
          )}
        </Frame>
      )}
    </Box>
  );
}

import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import {
  isManagedWarehouseAwaitingProvisioning,
  MANAGED_WAREHOUSE_EVENTS_TABLE,
} from "shared/util";
import { MANAGED_WAREHOUSE_EVENTS_FACT_TABLE_ID } from "shared/constants";
import { InformationSchemaTablesInterface } from "shared/types/integrations";
import { JSONColumnFields } from "shared/types/fact-table";
import { useEffect, useMemo, useState } from "react";
import { PiTable } from "react-icons/pi";
import { Box } from "@radix-ui/themes";
import clsx from "clsx";
import ScrollArea from "@/ui/ScrollArea";
import ManagedWarehouseNoEventsCallout from "@/components/ManagedWarehouse/ManagedWarehouseNoEventsCallout";
import useFullFactTable from "@/hooks/useFullFactTable";
import { useAuth } from "@/services/auth";
import TruncatedText from "@/ui/TruncatedText";
import useApi from "@/hooks/useApi";
import LoadingSpinner from "@/components/LoadingSpinner";
import Field from "@/components/Forms/Field";
import {
  columnInsertDisabledReason,
  insertColumnIntoSelect,
} from "@/services/schemaBrowserSql";
import AreaWithHeader from "./AreaWithHeader";
import SchemaPanelHeader, { SchemaRefreshButton } from "./SchemaPanelHeader";
import {
  SchemaCopyButton,
  SchemaSqlInsertButton,
} from "./SchemaBrowserSqlActions";
import actionStyles from "./SchemaBrowserSqlActions.module.scss";

type Props = {
  datasource: DataSourceInterfaceWithParams;
  currentTable: { id: string; path: string };
  setError: (error: string | null) => void;
  canRunQueries: boolean;
  sql?: string;
  updateSqlInput?: (sql: string) => void;
  onBack?: () => void;
};

export default function DatasourceSchema({
  datasource,
  currentTable,
  setError,
  canRunQueries,
  sql = "",
  updateSqlInput,
  onBack,
}: Props) {
  const managedWarehousePending =
    isManagedWarehouseAwaitingProvisioning(datasource);

  const { data, mutate } = useApi<{
    table: InformationSchemaTablesInterface;
  }>(`/datasource/${datasource.id}/schema/table/${currentTable.id}`, {
    shouldRun: () => !!currentTable.id && !managedWarehousePending,
  });

  const table = data?.table;
  const [fetching, setFetching] = useState(false);
  const [retryCount, setRetryCount] = useState(1);
  const [dateLastUpdated, setDateLastUpdated] = useState<Date | null>(null);
  const [columnFilter, setColumnFilter] = useState("");
  const { apiCall } = useAuth();
  // For a managed warehouse, the raw information schema reports `attributes` /
  // `properties` as single JSON columns. Pull the detected sub-fields from the
  // built-in `ch_events` fact table so they show as `attributes.<field>` rows,
  // matching the fact-table column list. jsonFields is slimmed out of the
  // definitions copy, so fetch the full fact table by id.
  const isManagedWarehouseEventsTable =
    datasource.type === "growthbook_clickhouse" &&
    table?.tableName === MANAGED_WAREHOUSE_EVENTS_TABLE;
  const { factTable: eventsFactTable } = useFullFactTable(
    isManagedWarehouseEventsTable
      ? MANAGED_WAREHOUSE_EVENTS_FACT_TABLE_ID
      : null,
  );
  const jsonFieldsByColumn = useMemo<Record<string, JSONColumnFields>>(() => {
    if (!eventsFactTable || eventsFactTable.datasource !== datasource.id) {
      return {};
    }
    const map: Record<string, JSONColumnFields> = {};
    for (const col of eventsFactTable.columns) {
      if (col.datatype === "json" && !col.deleted && col.jsonFields) {
        map[col.column] = col.jsonFields;
      }
    }
    return map;
  }, [eventsFactTable, datasource.id]);

  // Information-schema columns with JSON sub-fields expanded into their own
  // pseudo-column rows (`attributes.<field>`).
  const expandedColumns = useMemo(() => {
    const out: { columnName: string; dataType: string; jsonField?: boolean }[] =
      [];
    // A warehouse that materializes JSON sub-fields as native subcolumns
    // already reports them here, so the expansion below would list them twice.
    const seen = new Set((table?.columns || []).map((c) => c.columnName));
    for (const column of table?.columns || []) {
      out.push({ columnName: column.columnName, dataType: column.dataType });
      const jsonFields = jsonFieldsByColumn[column.columnName];
      if (jsonFields) {
        for (const [field, data] of Object.entries(jsonFields)) {
          const columnName = `${column.columnName}.${field}`;
          if (seen.has(columnName)) continue;
          seen.add(columnName);
          out.push({
            columnName,
            dataType: data.datatype,
            jsonField: true,
          });
        }
      }
    }
    return out;
  }, [table?.columns, jsonFieldsByColumn]);

  const filteredColumns = useMemo(() => {
    if (!columnFilter) return expandedColumns;

    return expandedColumns.filter((column) => {
      return column.columnName
        .toLowerCase()
        .includes(columnFilter.trim().toLowerCase());
    });
  }, [columnFilter, expandedColumns]);

  useEffect(() => {
    if (fetching) {
      if (
        retryCount > 1 &&
        retryCount < 8 &&
        // @ts-expect-error TS(2531) If you come across this, please fix it!: Object is possibly 'null'.
        dateLastUpdated < table?.dateUpdated
      ) {
        setFetching(false);
        setRetryCount(1);
      } else if (retryCount > 8) {
        setFetching(false);
        setError(
          "This query is taking quite a while. We're building this in the background. Feel free to leave this page and check back in a few minutes.",
        );
        setRetryCount(1);
      } else {
        const timer = setTimeout(() => {
          mutate();
          setRetryCount(retryCount * 2);
        }, retryCount * 1000);
        return () => {
          clearTimeout(timer);
        };
      }
    }
  }, [dateLastUpdated, fetching, mutate, retryCount, setError, table]);

  useEffect(() => {
    setFetching(false);
    setColumnFilter("");
  }, [currentTable.id]);

  if (managedWarehousePending) {
    return (
      <div
        className="p-2"
        style={{
          height: "50%",
          flex: 1,
        }}
      >
        <ManagedWarehouseNoEventsCallout />
      </div>
    );
  }

  if (currentTable.id && !table)
    return (
      <div
        className="p-2"
        style={{
          height: "50%",
          flex: 1,
        }}
      >
        <LoadingSpinner />
        <span className="pl-2">Loading Table Data...</span>
      </div>
    );

  if (!table) return null;
  return (
    <AreaWithHeader
      backgroundColor="var(--color-surface)"
      header={
        <>
          <SchemaPanelHeader
            icon={<PiTable className={actionStyles.icon} />}
            onBack={onBack}
            title={
              datasource.type === "growthbook_clickhouse"
                ? table.tableName
                : `${table.tableSchema}.${table.tableName}`
            }
            actions={
              <SchemaRefreshButton
                label="Refresh columns"
                dateUpdated={table.dateUpdated}
                blockedReason={
                  canRunQueries
                    ? undefined
                    : "You do not have permission to refresh this information schema."
                }
                fetching={fetching}
                onClick={async () => {
                  setDateLastUpdated(table.dateUpdated);
                  setError(null);
                  try {
                    await apiCall<{
                      status: number;
                      table?: InformationSchemaTablesInterface;
                    }>(
                      `/datasource/${datasource.id}/schema/table/${table.id}`,
                      {
                        method: "PUT",
                      },
                    );
                    setFetching(true);
                  } catch (e) {
                    setError(e.message);
                  }
                }}
              />
            }
          />
          <Box mt="2">
            <Field
              size="legacy"
              containerStyle={{ marginBottom: 0 }}
              type="search"
              value={columnFilter}
              onChange={(e) => setColumnFilter(e.target.value)}
              placeholder="Filter columns..."
              // A drill-in is a phone, where focus would open the keyboard.
              autoFocus={!onBack}
            />
          </Box>
        </>
      }
    >
      <ScrollArea direction="both" style={{ height: "100%" }}>
        <table className={clsx("table", "table-sm", actionStyles.columnTable)}>
          <tbody>
            {filteredColumns.length > 0 ? (
              <>
                {filteredColumns?.map((column, i) => {
                  const insertDisabledReason = columnInsertDisabledReason(
                    sql,
                    currentTable.path,
                    column.columnName,
                  );
                  return (
                    // Index-suffixed: a duplicate name would otherwise give two
                    // rows one key, and React strands them on filter updates.
                    <tr key={`${table.tableName}:${column.columnName}:${i}`}>
                      <td className="pl-3">
                        <div className={actionStyles.row}>
                          {column.jsonField ? (
                            <Box pl="4" minWidth="0">
                              <TruncatedText
                                text={column.columnName}
                                color="text-low"
                              />
                            </Box>
                          ) : (
                            <TruncatedText text={column.columnName} />
                          )}
                          <span
                            className={clsx(
                              actionStyles.actions,
                              actionStyles.actionsEnd,
                            )}
                          >
                            <SchemaCopyButton
                              value={column.columnName}
                              tooltip="Copy column name"
                              ariaLabel={`Copy column name ${column.columnName}`}
                            />
                            {updateSqlInput && !column.jsonField ? (
                              <SchemaSqlInsertButton
                                tooltip="Add to SELECT"
                                ariaLabel={`Add ${column.columnName} to SELECT`}
                                disabled={!!insertDisabledReason}
                                disabledTooltip={
                                  insertDisabledReason ?? undefined
                                }
                                onClick={() => {
                                  updateSqlInput(
                                    insertColumnIntoSelect(
                                      sql,
                                      column.columnName,
                                      currentTable.path,
                                    ),
                                  );
                                }}
                              />
                            ) : null}
                          </span>
                        </div>
                      </td>
                      <td className="pr-3 text-right text-muted">
                        {column.dataType}
                      </td>
                    </tr>
                  );
                })}
              </>
            ) : (
              <tr>
                <td colSpan={2} className="text-muted p-2">
                  No columns found.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </ScrollArea>
    </AreaWithHeader>
  );
}

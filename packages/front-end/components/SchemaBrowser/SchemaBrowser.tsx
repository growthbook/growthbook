import { InformationSchemaInterfaceWithPaths } from "shared/types/integrations";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import { isManagedWarehouseAwaitingProvisioning } from "shared/util";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Collapsible from "react-collapsible";
import { Box, Flex } from "@radix-ui/themes";
import { PiCaretDown, PiCaretRight, PiTable } from "react-icons/pi";
import clsx from "clsx";
import ManagedWarehouseNoEventsCallout from "@/components/ManagedWarehouse/ManagedWarehouseNoEventsCallout";
import { useAuth } from "@/services/auth";
import useApi from "@/hooks/useApi";
import LoadingSpinner from "@/components/LoadingSpinner";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import {
  Panel,
  PanelGroup,
  PanelResizeHandle,
} from "@/components/ResizablePanels";
import Callout from "@/ui/Callout";
import ScrollArea from "@/ui/ScrollArea";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import { PHONE_QUERY } from "@/components/Layout/constants";
import useMediaQuery from "@/hooks/useMediaQuery";
import SchemaBrowserWrapper from "./SchemaBrowserWrapper";
import RetryInformationSchemaCard from "./RetryInformationSchemaCard";
import PendingInformationSchemaCard from "./PendingInformationSchemaCard";
import BuildInformationSchemaCard from "./BuildInformationSchemaCard";
import DatasourceTableData from "./DatasourceTableData";
import {
  SchemaCopyButton,
  SchemaSqlInsertButton,
} from "./SchemaBrowserSqlActions";
import actionStyles from "./SchemaBrowserSqlActions.module.scss";

function isActivateKey(key: string): boolean {
  return key === "Enter" || key === " ";
}

type Props = {
  datasource: DataSourceInterfaceWithParams;
  sql?: string;
  updateSqlInput?: (sql: string) => void;
};

export default function SchemaBrowser({
  datasource,
  updateSqlInput,
  sql = "",
}: Props) {
  const managedWarehousePending =
    isManagedWarehouseAwaitingProvisioning(datasource);

  const {
    data,
    error: fetchError,
    mutate,
  } = useApi<{
    informationSchema: InformationSchemaInterfaceWithPaths;
  }>(`/datasource/${datasource.id}/schema`, {
    shouldRun: () => !managedWarehousePending,
  });

  const informationSchema = data?.informationSchema;
  const permissionsUtil = usePermissionsUtil();
  const canRunQueries = permissionsUtil.canRunSchemaQueries(datasource);

  const { apiCall } = useAuth();
  // Too short on a phone to split, so a picked table replaces the list.
  const drillIn = useMediaQuery(PHONE_QUERY);
  const [currentTable, setCurrentTable] = useState<{
    id: string;
    path: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fetching, setFetching] = useState<boolean>(false);
  const [tableFilter, setTableFilter] = useState("");
  const [schemaOpenState, setSchemaOpenState] = useState<
    Record<string, boolean>
  >({});
  const hasQueuedStaleRefreshRef = useRef(false);

  const [retryCount, setRetryCount] = useState(1);

  const normalizedTableFilter = tableFilter.trim().toLowerCase();
  const isFiltering = normalizedTableFilter.length > 0;
  const filteredDatabases = useMemo(() => {
    if (!informationSchema?.databases) return [];
    if (!normalizedTableFilter) return informationSchema.databases;

    return informationSchema.databases
      .map((database) => {
        const filteredSchemas = database.schemas
          .map((schema) => {
            const filteredTables = schema.tables.filter((table) =>
              table.path.toLowerCase().includes(normalizedTableFilter),
            );

            return {
              ...schema,
              tables: filteredTables,
            };
          })
          .filter((schema) => schema.tables.length > 0);

        return {
          ...database,
          schemas: filteredSchemas,
        };
      })
      .filter((database) => database.schemas.length > 0);
  }, [informationSchema?.databases, normalizedTableFilter]);

  const getSchemaKey = useCallback(
    (schemaPath: string, databaseName: string, schemaName: string) => {
      return schemaPath || `${databaseName}:${schemaName}`;
    },
    [],
  );

  const onSchemaOpening = useCallback(
    async (schemaKey: string) => {
      if (!isFiltering) {
        setSchemaOpenState((state) => ({
          ...state,
          [schemaKey]: true,
        }));
      }

      // During filter-driven expansion we don't want to trigger bulk refresh calls.
      if (
        isFiltering ||
        hasQueuedStaleRefreshRef.current ||
        !informationSchema
      ) {
        return;
      }

      const currentDate = new Date();
      const dateLastUpdated = new Date(informationSchema.dateUpdated);
      const diffInMilliseconds =
        currentDate.getTime() - dateLastUpdated.getTime();
      const diffInDays = Math.floor(diffInMilliseconds / (1000 * 3600 * 24));

      if (diffInDays <= 30) return;

      hasQueuedStaleRefreshRef.current = true;
      try {
        await apiCall<{
          status: number;
          message?: string;
        }>(`/datasource/${datasource.id}/schema`, {
          method: "PUT",
          body: JSON.stringify({
            informationSchemaId: informationSchema.id,
          }),
        });
      } catch {
        // Allow retry on a future open if queueing fails.
        hasQueuedStaleRefreshRef.current = false;
      }
    },
    [apiCall, datasource.id, informationSchema, isFiltering],
  );

  const refreshOrCreateInfoSchema = useCallback(
    async (type: "PUT" | "POST") => {
      setError(null);
      try {
        await apiCall<{
          status: number;
          message?: string;
        }>(`/datasource/${datasource.id}/schema`, {
          method: type,
          body: JSON.stringify({
            informationSchemaId: informationSchema?.id,
          }),
        });
        setFetching(true);
      } catch (e) {
        setError(e.message);
      }
    },
    [apiCall, datasource.id, informationSchema?.id],
  );

  const selectTable = useCallback((id: string, path: string) => {
    setError(null);
    setCurrentTable({ id, path });
  }, []);

  useEffect(() => {
    if (fetching) {
      if (
        retryCount > 1 &&
        retryCount < 8 &&
        informationSchema?.status === "COMPLETE"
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
  }, [fetching, mutate, retryCount, informationSchema]);

  useEffect(() => {
    setCurrentTable(null);
    setTableFilter("");
    setSchemaOpenState({});
    hasQueuedStaleRefreshRef.current = false;
  }, [datasource]);

  // This is hacky - since we updated the logic to support BigQuery data sources with multiple schemas there are some old data sources that have a now outdated error
  // This check looks for that, and if it finds it, it will refresh the schema automatically
  useEffect(() => {
    if (
      !fetching &&
      informationSchema?.error &&
      informationSchema?.error.message ===
        "No schema provided. Please edit the connection settings and try again." &&
      datasource.type === "bigquery"
    ) {
      refreshOrCreateInfoSchema("PUT");
    }
  }, [
    datasource.type,
    fetching,
    informationSchema?.error,
    refreshOrCreateInfoSchema,
  ]);

  if (managedWarehousePending) {
    return (
      <div className="d-flex flex-column h-100 p-2">
        <ManagedWarehouseNoEventsCallout />
      </div>
    );
  }

  if (!data) {
    return fetchError ? (
      <Callout status="error">{fetchError.message}</Callout>
    ) : (
      <LoadingSpinner />
    );
  }

  if (drillIn && currentTable) {
    return (
      <Flex direction="column" height="100%">
        <DatasourceTableData
          datasource={datasource}
          canRunQueries={canRunQueries}
          currentTable={currentTable}
          setError={setError}
          sql={sql}
          updateSqlInput={updateSqlInput}
          onBack={() => setCurrentTable(null)}
        />
        {error && (
          <Callout status="error" mt="2" mb="0">
            {error}
          </Callout>
        )}
      </Flex>
    );
  }

  return (
    <Flex direction="column" height="100%">
      <PanelGroup direction="vertical">
        <Panel
          id="schema-browser"
          order={1}
          defaultSize={currentTable ? 50 : 100}
          minSize={11}
        >
          <SchemaBrowserWrapper
            datasourceName={datasource.name}
            datasourceId={datasource.id}
            canRunQueries={canRunQueries}
            informationSchema={informationSchema}
            setFetching={setFetching}
            fetching={fetching}
            setError={setError}
            tableFilter={tableFilter}
            onTableFilterChange={setTableFilter}
          >
            {!informationSchema?.error &&
            informationSchema?.status === "COMPLETE" ? (
              <ScrollArea style={{ height: "100%" }}>
                <Box p="1">
                  {filteredDatabases.length > 0 ? (
                    filteredDatabases.map((database) => {
                      return (
                        <Fragment key={database.path || database.databaseName}>
                          {database.schemas.map((schema) => {
                            const schemaKey = getSchemaKey(
                              schema.path,
                              database.databaseName,
                              schema.schemaName,
                            );
                            const schemaLabel = [
                              "bigquery",
                              "postgres",
                            ].includes(datasource.type)
                              ? `${database.databaseName}.${schema.schemaName}`
                              : datasource.type === "growthbook_clickhouse"
                                ? "Tables"
                                : schema.schemaName;
                            return (
                              <div key={schemaKey}>
                                <Collapsible
                                  className="pb-1"
                                  lazyRender={true}
                                  // The trigger is a span, so it takes this to
                                  // be reachable and opened from a keyboard.
                                  tabIndex={0}
                                  open={
                                    isFiltering
                                      ? true
                                      : !!schemaOpenState[schemaKey]
                                  }
                                  onOpening={() => {
                                    void onSchemaOpening(schemaKey);
                                  }}
                                  onClosing={() => {
                                    if (isFiltering) return;
                                    setSchemaOpenState((state) => ({
                                      ...state,
                                      [schemaKey]: false,
                                    }));
                                  }}
                                  triggerClassName={actionStyles.schemaTrigger}
                                  triggerOpenedClassName={
                                    actionStyles.schemaTrigger
                                  }
                                  trigger={
                                    <>
                                      <Text color="text-low">
                                        <PiCaretRight
                                          className={actionStyles.icon}
                                        />
                                      </Text>
                                      <TruncatedText
                                        text={schemaLabel}
                                        weight="semibold"
                                        focusable={false}
                                      />
                                    </>
                                  }
                                  triggerWhenOpen={
                                    <>
                                      <Text color="text-low">
                                        <PiCaretDown
                                          className={actionStyles.icon}
                                        />
                                      </Text>
                                      <TruncatedText
                                        text={schemaLabel}
                                        weight="semibold"
                                        focusable={false}
                                      />
                                    </>
                                  }
                                  transitionTime={100}
                                >
                                  {schema.tables.map((table) => {
                                    const tablePath = table.path;
                                    const selected =
                                      table.id === currentTable?.id;
                                    return (
                                      <div
                                        className={clsx(
                                          actionStyles.row,
                                          actionStyles.hoverRow,
                                          selected && actionStyles.selectedRow,
                                        )}
                                        style={{ userSelect: "none" }}
                                        tabIndex={0}
                                        key={table.id || table.tableName}
                                        onClick={() =>
                                          selectTable(table.id, tablePath)
                                        }
                                        onKeyDown={(e) => {
                                          if (e.target !== e.currentTarget) {
                                            return;
                                          }
                                          if (isActivateKey(e.key)) {
                                            e.preventDefault();
                                            selectTable(table.id, tablePath);
                                          }
                                        }}
                                      >
                                        <Text color="text-low">
                                          <PiTable
                                            className={actionStyles.icon}
                                          />
                                        </Text>
                                        <TruncatedText
                                          text={table.tableName}
                                          focusable={false}
                                        />
                                        <span
                                          className={clsx(
                                            actionStyles.actions,
                                            actionStyles.actionsEnd,
                                          )}
                                        >
                                          <SchemaCopyButton
                                            value={tablePath}
                                            tooltip="Copy full table path"
                                            ariaLabel={`Copy full path of ${table.tableName}`}
                                          />
                                          {updateSqlInput ? (
                                            <SchemaSqlInsertButton
                                              tooltip={`Insert SELECT * FROM ${tablePath} query into editor`}
                                              ariaLabel={`Insert SELECT * FROM ${tablePath} query into editor`}
                                              onClick={() => {
                                                selectTable(
                                                  table.id,
                                                  tablePath,
                                                );
                                                updateSqlInput(
                                                  `SELECT * FROM ${tablePath}`,
                                                );
                                              }}
                                            />
                                          ) : null}
                                        </span>
                                      </div>
                                    );
                                  })}
                                </Collapsible>
                              </div>
                            );
                          })}
                        </Fragment>
                      );
                    })
                  ) : (
                    <Box p="2">
                      <Text color="text-low">No tables found</Text>
                    </Box>
                  )}
                </Box>
              </ScrollArea>
            ) : (
              <div className="p-2">
                {!informationSchema && !fetching && (
                  <BuildInformationSchemaCard
                    error={error}
                    canRunQueries={canRunQueries}
                    refreshOrCreateInfoSchema={(type) =>
                      refreshOrCreateInfoSchema(type)
                    }
                  />
                )}
                {(informationSchema?.status === "PENDING" || fetching) && (
                  <PendingInformationSchemaCard mutate={mutate} />
                )}
                {!fetching && informationSchema?.error && (
                  <RetryInformationSchemaCard
                    error={error}
                    canRunQueries={canRunQueries}
                    informationSchema={informationSchema}
                    refreshOrCreateInfoSchema={(type) =>
                      refreshOrCreateInfoSchema(type)
                    }
                  />
                )}
              </div>
            )}
          </SchemaBrowserWrapper>
        </Panel>

        {currentTable && (
          <>
            <PanelResizeHandle />
            <Panel id="table-data" order={2} defaultSize={50} minSize={5}>
              <DatasourceTableData
                datasource={datasource}
                canRunQueries={canRunQueries}
                currentTable={currentTable}
                setError={setError}
                sql={sql}
                updateSqlInput={updateSqlInput}
              />
            </Panel>
          </>
        )}
      </PanelGroup>

      {error && (
        <Callout status="error" mt="2" mb="0">
          {error}
        </Callout>
      )}
    </Flex>
  );
}

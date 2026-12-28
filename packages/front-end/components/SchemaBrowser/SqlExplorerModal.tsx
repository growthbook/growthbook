import { useCallback, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { FaPlay, FaExclamationTriangle } from "react-icons/fa";
import {
  PiCaretDoubleRight,
  PiCheck,
  PiFileSql,
  PiPencilSimpleFill,
  PiX,
} from "react-icons/pi";
import {
  DataVizConfig,
  SavedQuery,
  QueryExecutionResult,
} from "shared/validators";
import { computeAIUsageData } from "shared/ai";
import { PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS } from "shared/constants";
import { Box, Flex } from "@radix-ui/themes";
import { getValidDate } from "shared/dates";
import { isReadOnlySQL, SQL_ROW_LIMIT } from "shared/sql";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import { isManagedWarehouseAwaitingProvisioning } from "shared/util";
import ManagedWarehouseNoEventsCallout from "@/components/ManagedWarehouse/ManagedWarehouseNoEventsCallout";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import CodeTextArea from "@/components/Forms/CodeTextArea";
import DisplayTestQueryResults from "@/components/Settings/DisplayTestQueryResults";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import { SelectItem } from "@/ui/Select";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import {
  formatSql,
  canFormatSql,
  getFormatSqlShortcutLabel,
} from "@/services/sqlFormatter";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/Tabs";
import {
  Panel,
  PanelGroup,
  PanelResizeHandle,
} from "@/components/ResizablePanels";
import track from "@/services/track";
import useOrgSettings from "@/hooks/useOrgSettings";
import { VisualizationAddIcon } from "@/components/Icons";
import { requiresXAxes, requiresXAxis } from "@/services/dataVizTypeGuards";
import {
  getXAxisConfig,
  setXAxisConfig,
} from "@/services/dataVizConfigUtilities";
import {
  DropdownMenu,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import { SqlExplorerDataVisualization } from "@/components/DataViz/SqlExplorerDataVisualization";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Checkbox from "@/ui/Checkbox";
import LoadingOverlay from "@/components/LoadingOverlay";
import SelectField from "@/components/Forms/SelectField";
import Tooltip from "@/ui/Tooltip";
import { filterOptions } from "@/components/DataViz/DataVizFilter";
import Text from "@/ui/Text";
import AiSqlGenerator from "./AiSqlGenerator";
import AreaWithHeader from "./AreaWithHeader";
import SchemaBrowser from "./SchemaBrowser";
import useSqlAutocomplete from "./useSqlAutocomplete";
import styles from "./EditSqlModal.module.scss";
import { useSqlPanelLayout } from "./EditSqlModal";

export interface SqlExplorerModalInitial {
  sql?: string;
  name?: string;
  datasourceId?: string;
  results?: QueryExecutionResult;
  dateLastRan?: Date | string;
  dataVizConfig?: DataVizConfig[];
  resultsExpiredAt?: Date | string | null;
}

export interface Props {
  dashboardId?: string;
  close: () => void;
  initial?: SqlExplorerModalInitial;
  id?: string;
  mutate: () => void;
  disableSave?: boolean; // Controls if user can save query AND also controls if they can create/save visualizations
  header?: string;
  lockDatasource?: boolean; // Prevents changing data source. Useful if an org opens this from a data source id page, or when editing an experiment query that requires a certain data source
  trackingEventModalSource?: string;
  onSave?: (data: {
    savedQueryId: string | undefined;
    name: string | undefined;
    newVisualizationIds: string[];
    allVisualizationIds: string[];
  }) => Promise<void>;
  projects?: string[];
  // Saves an edit as a new query, leaving the existing one as it is.
  saveAsCopy?: boolean;
}

export default function SqlExplorerModal({
  dashboardId,
  close,
  initial,
  id,
  mutate,
  disableSave = false,
  header,
  lockDatasource = false,
  trackingEventModalSource = "",
  onSave,
  projects = [],
  saveAsCopy = false,
}: Props) {
  const [showSidePanel, setSidePanel] = useState(true);
  const [dirty, setDirty] = useState(id ? false : true);
  const [loading, setLoading] = useState(false);
  const [isRunningQuery, setIsRunningQuery] = useState(false);
  // An expired report opens with no rows; say why until the query is run
  const [hasRunQuery, setHasRunQuery] = useState(false);
  const [isEditingName, setIsEditingName] = useState(false);
  const [tempName, setTempName] = useState("");
  const [tab, setTab] = useState(
    initial?.dataVizConfig?.length && !disableSave ? "visualization-0" : "sql",
  );
  const { getDatasourceById, datasources } = useDefinitions();
  const { defaultDataSource } = useOrgSettings();

  let filteredDatasources: DataSourceInterfaceWithParams[] = [];

  // If the dashboard has a projects list, only include datasources that are contain all of the projects in the list or are in 'All Projects'
  if (projects.length) {
    filteredDatasources = datasources.filter((d) => {
      if (!d.projects || !d.projects.length) {
        return true;
      }

      // Always include the existing datasource if it exists, this will prevent issues if the datasource or the dashboard's projects have changed since the query was created.
      if (initial?.datasourceId && d.id === initial?.datasourceId) {
        return true;
      }

      return projects.every((p) => d.projects?.includes(p));
    });
  } else {
    filteredDatasources = datasources;
  }

  let initialDatasourceId = filteredDatasources[0]?.id;
  if (
    initial?.datasourceId &&
    filteredDatasources.find((d) => d.id === initial?.datasourceId)
  ) {
    initialDatasourceId = initial.datasourceId;
  } else if (
    defaultDataSource &&
    filteredDatasources.find((d) => d.id === defaultDataSource)
  ) {
    initialDatasourceId = defaultDataSource;
  }

  const form = useForm<
    Omit<SavedQuery, "dateCreated" | "dateUpdated" | "dataVizConfig"> & {
      dataVizConfig?: Partial<DataVizConfig>[];
    }
  >({
    defaultValues: {
      name: initial?.name || "New Query",
      sql: initial?.sql || "",
      dateLastRan: initial?.dateLastRan
        ? getValidDate(initial?.dateLastRan)
        : undefined,
      dataVizConfig: initial?.dataVizConfig || [],
      datasourceId: initialDatasourceId || "",
      results: initial?.results || {
        results: [],
        error: undefined,
        duration: undefined,
        sql: undefined,
      },
    },
  });

  const datasourceId = form.watch("datasourceId");
  const {
    autoCompletions,
    isAutocompleteEnabled,
    setCursorData,
    setIsAutocompleteEnabled,
  } = useSqlAutocomplete({
    datasourceId,
    source: "SqlExplorer",
    skipManagedWarehouseUnavailable: true,
  });

  const { apiCall } = useAuth();
  const { hasCommercialFeature } = useUser();
  const aiSuggestionRef = useRef<string | undefined>(undefined);
  const permissionsUtil = usePermissionsUtil();
  const [formatError, setFormatError] = useState<string | null>(null);
  const [showModal, setShowModal] = useState<boolean>(true);

  const datasource = getDatasourceById(form.watch("datasourceId"));
  const initialDatasource = initialDatasourceId
    ? getDatasourceById(initialDatasourceId)
    : undefined;

  // If the modal opens with a datasource that the user doesn't have permission to query,
  // we'll show the modal in read only mode
  const readOnlyMode = initialDatasource
    ? !permissionsUtil.canRunSqlExplorerQueries(initialDatasource)
    : false;

  const hasUpdatePermissions = datasource
    ? permissionsUtil.canUpdateSqlExplorerQueries(datasource, {})
    : false;

  const hasCreatePermissions = datasource
    ? permissionsUtil.canCreateSqlExplorerQueries(datasource)
    : false;

  const hasPermission = id ? hasUpdatePermissions : hasCreatePermissions;

  const supportsSchemaBrowser =
    datasource?.properties?.supportsInformationSchema;

  const managedWarehousePendingEvents =
    !!datasource && isManagedWarehouseAwaitingProvisioning(datasource);

  const canFormat = datasource ? canFormatSql(datasource.type) : false;

  const hasResults =
    !!form.watch("results")?.sql && !form.watch("results")?.error;

  const canSave: boolean =
    hasPermission &&
    hasCommercialFeature("saveSqlExplorerQueries") &&
    (!dashboardId || hasResults) &&
    !!form.watch("sql").trim();

  const runQuery = useCallback(
    async (sql: string) => {
      if (!isReadOnlySQL(sql)) {
        throw new Error("Only SELECT queries are allowed.");
      }

      form.setValue("dateLastRan", new Date());
      const res = await apiCall<QueryExecutionResult>("/query/run", {
        method: "POST",
        body: JSON.stringify({
          query: sql,
          datasourceId: form.watch("datasourceId"),
          limit: SQL_ROW_LIMIT,
        }),
      });
      return res;
    },
    [apiCall, form],
  );

  const handleSubmit = async () => {
    setLoading(true);
    try {
      await saveQuery();
    } finally {
      setLoading(false);
    }
  };

  const saveQuery = async () => {
    // Validate required name field
    const currentName = form.watch("name")?.trim();
    if (!currentName) {
      setIsEditingName(true);
      setTempName("");
      throw new Error("You must enter a name for your query");
    }

    // If we have an empty object for dataVizConfig, set it to an empty array
    const dataVizConfig = form.watch("dataVizConfig") || [];

    // Normalize dataVizConfig to ensure pivot tables have xAxis as arrays
    // and other charts have xAxis as single objects (for API compatibility)
    const normalizedDataVizConfig = dataVizConfig.map((config) => {
      // If the chart type doesn't support displaySettings, remove the displaySettings property
      // Only line and scatter charts support displaySettings
      const chartType = config.chartType;
      if (
        chartType &&
        !["line", "scatter"].includes(chartType) &&
        "displaySettings" in config
      ) {
        const { displaySettings: _displaySettings, ...rest } = config;
        return rest as DataVizConfig;
      }
      if (!requiresXAxis(config) || !config.xAxis) {
        return config as DataVizConfig;
      }

      // Get xAxis as array (internal representation)
      const xAxisConfigs = getXAxisConfig(config);

      if (xAxisConfigs.length === 0) {
        return config as DataVizConfig;
      }

      // Use setXAxisConfig to ensure correct format for API (array for pivot, single for others)
      return setXAxisConfig(config, xAxisConfigs) as DataVizConfig;
    }) as DataVizConfig[];

    // Validate each dataVizConfig object
    normalizedDataVizConfig.forEach((config, index) => {
      // Check if chart type requires xAxis but doesn't have one
      if (requiresXAxis(config) && !config.xAxis) {
        setTab(`visualization-${index}`);
        throw new Error(
          `X axis is required for Visualization ${
            config.title ? config.title : `${index + 1}`
          }. Please add an X axis or remove the visualization to save the query.`,
        );
      }
      if (requiresXAxes(config) && !config.xAxes) {
        setTab(`visualization-${index}`);
        throw new Error(
          `Columns are required for Visualization ${
            config.title ? config.title : `${index + 1}`
          }. Please add a column or remove the visualization to save the query.`,
        );
      }
      if (!config.yAxis) {
        setTab(`visualization-${index}`);
        throw new Error(
          `Y axis is required for Visualization ${
            config.title ? config.title : `${index + 1}`
          }. Please add a y axis or remove the visualization to save the query.`,
        );
      }

      // Validate filters
      if (config.filters && config.filters.length > 0) {
        config.filters.forEach((filter, filterIndex) => {
          const vizTitle = config.title || `${index + 1}`;

          // Validate required filter fields
          if (!filter.column) {
            setTab(`visualization-${index}`);
            throw new Error(
              `Filter ${filterIndex + 1} in Visualization ${vizTitle} is missing a column selection.`,
            );
          }

          if (!filter.columnType) {
            setTab(`visualization-${index}`);
            throw new Error(
              `Filter ${filterIndex + 1} in Visualization ${vizTitle} is missing a type selection.`,
            );
          }

          if (!filter.filterMethod) {
            setTab(`visualization-${index}`);
            throw new Error(
              `Filter ${filterIndex + 1} in Visualization ${vizTitle} is missing a filter type selection.`,
            );
          }

          // // Validate filter type matches the data type
          const filterOptionIndex = filterOptions.findIndex(
            (option) => option.value === filter.filterMethod,
          );

          if (filterOptionIndex === -1) {
            setTab(`visualization-${index}`);
            throw new Error(
              `Filter ${filterIndex + 1} in Visualization ${vizTitle} has an invalid filter type "${filter.filterMethod}" for data type "${filter.columnType}".`,
            );
          }

          const validFilterTypes =
            filterOptions[filterOptionIndex].supportedTypes;

          if (!validFilterTypes.includes(filter.columnType)) {
            setTab(`visualization-${index}`);
            throw new Error(
              `Filter ${filterIndex + 1} in Visualization ${vizTitle} has an invalid filter type "${filter.filterMethod}" for data type "${filter.columnType}".`,
            );
          }

          // Validate required config values based on filter type using discriminated union
          switch (filter.filterMethod) {
            case "dateRange":
              if (!filter.config.startDate && !filter.config.endDate) {
                setTab(`visualization-${index}`);
                throw new Error(
                  `Date range filter ${filterIndex + 1} in Visualization ${vizTitle} requires at least a start date or end date.`,
                );
              }
              break;

            case "numberRange":
              if (
                filter.config.min === undefined &&
                filter.config.max === undefined
              ) {
                setTab(`visualization-${index}`);
                throw new Error(
                  `Number range filter ${filterIndex + 1} in Visualization ${vizTitle} requires at least a minimum or maximum value.`,
                );
              }
              break;

            case "greaterThan":
            case "greaterThanOrEqualTo":
            case "lessThan":
            case "lessThanOrEqualTo":
            case "equalTo":
              if (
                filter.config.value === undefined ||
                filter.config.value === ""
              ) {
                setTab(`visualization-${index}`);
                throw new Error(
                  `Filter ${filterIndex + 1} in Visualization ${vizTitle} requires a value.`,
                );
              }
              break;

            case "today":
            case "last7Days":
            case "last30Days":
              break;

            case "contains":
              if (
                !filter.config.value ||
                String(filter.config.value).trim() === ""
              ) {
                setTab(`visualization-${index}`);
                throw new Error(
                  `Text search filter ${filterIndex + 1} in Visualization ${vizTitle} requires search text.`,
                );
              }
              break;

            case "includes":
              if (
                !Array.isArray(filter.config.values) ||
                filter.config.values.length === 0
              ) {
                setTab(`visualization-${index}`);
                throw new Error(
                  `Multi-select filter ${filterIndex + 1} in Visualization ${vizTitle} requires at least one selected value.`,
                );
              }
              break;
          }
        });
      }
    });

    // If it's a new query (no savedQuery.id), always save
    if (!id) {
      try {
        const res = await apiCall<{
          savedQuery: SavedQuery;
          status: number;
        }>("/saved-queries", {
          method: "POST",
          body: JSON.stringify({
            name: currentName,
            sql: form.watch("sql"),
            datasourceId: form.watch("datasourceId"),
            dateLastRan: form.watch("dateLastRan"),
            results: form.watch("results"),
            dataVizConfig: normalizedDataVizConfig,
            linkedDashboardIds:
              dashboardId && dashboardId !== "new" ? [dashboardId] : [],
          }),
        });
        mutate();
        if (onSave) {
          const visualizationIds =
            res?.savedQuery?.dataVizConfig
              ?.map((viz) => viz.id)
              .filter((id): id is string => !!id) || [];
          await onSave({
            savedQueryId: res?.savedQuery?.id,
            name: currentName,
            newVisualizationIds: visualizationIds,
            allVisualizationIds: visualizationIds,
          });
        }
        if (aiSuggestionRef.current) {
          track("sql-query-saved-after-ai-suggestion", {
            aiUsageData: computeAIUsageData({
              value: form.watch("sql"),
              aiSuggestionText: aiSuggestionRef.current,
            }),
          });
        }
      } catch (error) {
        throw new Error("Failed to save the query. Reason: " + error);
      }
      return;
    }

    // If nothing changed, just close without making API call
    if (!dirty) return;

    // Something changed, so save the updates
    try {
      const results = form.watch("results");
      const { savedQuery: updatedSavedQuery } = await apiCall<{
        status: number;
        savedQuery: SavedQuery;
      }>(saveAsCopy ? "/saved-queries" : `/saved-queries/${id}`, {
        method: saveAsCopy ? "POST" : "PUT",
        body: JSON.stringify({
          ...(saveAsCopy && dashboardId && dashboardId !== "new"
            ? { linkedDashboardIds: [dashboardId] }
            : {}),
          name: currentName,
          sql: form.watch("sql"),
          datasourceId: form.watch("datasourceId"),
          dateLastRan: form.watch("dateLastRan"),
          dataVizConfig: normalizedDataVizConfig,
          results: {
            ...results,
            error: results.error || undefined, // Convert null/empty to undefined
          },
        }),
      });
      mutate();
      // Calculate existing and new visualization IDs
      // Existing IDs come from the initial dataVizConfig (what was there before)
      const existingVizIds =
        initial?.dataVizConfig
          ?.map((viz) => viz.id)
          .filter((id): id is string => !!id) || [];
      // Current IDs come from the response (all visualization IDs that exist now)
      const allCurrentVizIds =
        updatedSavedQuery?.dataVizConfig
          ?.map((viz) => viz.id)
          .filter((id): id is string => !!id) || [];
      // Find which IDs are newly added (in current but not in existing)
      const newlyAddedVizIds = allCurrentVizIds.filter(
        (id) => !existingVizIds.includes(id),
      );
      if (onSave) {
        await onSave({
          savedQueryId: saveAsCopy ? updatedSavedQuery.id : id,
          name: currentName,
          newVisualizationIds: newlyAddedVizIds,
          allVisualizationIds: allCurrentVizIds,
        });
      }
      if (aiSuggestionRef.current) {
        track("sql-query-saved-after-ai-suggestion", {
          aiUsageData: computeAIUsageData({
            value: form.watch("sql"),
            aiSuggestionText: aiSuggestionRef.current,
          }),
        });
      }
    } catch (error) {
      throw new Error("Failed to save the query. Reason: " + error);
    }
  };

  const handleQuery = useCallback(async () => {
    setDirty(true);
    setHasRunQuery(true);
    setIsRunningQuery(true);
    // Reset the results field so it's empty
    form.setValue("results", {
      results: [],
      error: undefined,
      duration: undefined,
      sql: undefined,
    });
    try {
      const { results, error, duration, sql } = await runQuery(
        form.watch("sql"),
      );
      // Update the form's results field
      form.setValue("results", {
        results: results || [],
        error,
        duration,
        sql,
      });
    } catch (e) {
      form.setValue("results", {
        results: [],
        error: e.message,
        duration: undefined,
        sql: form.watch("sql"),
      });
    }
    setIsRunningQuery(false);

    if (aiSuggestionRef.current) {
      track("SQL Query Run", {
        aiUsageData: computeAIUsageData({
          value: form.watch("sql"),
          aiSuggestionText: aiSuggestionRef.current,
        }),
      });
    }
  }, [form, runQuery]);

  const handleFormat = () => {
    const sql = form.watch("sql");
    if (!sql || !canFormat || readOnlyMode) return;
    const result = formatSql(sql, datasource?.type);
    if (result.error) {
      setFormatError(result.error);
    } else if (result.formattedSql) {
      form.setValue("sql", result.formattedSql);
      setFormatError(null);
    }
  };

  const getTruncatedTitle = (
    title: string,
    totalVisualizationCount: number,
  ): string => {
    // Only truncate if there are 4 or more visualizations
    if (totalVisualizationCount < 4) return title;

    const maxLength = 20;
    if (title.length <= maxLength) return title;
    return title.substring(0, maxLength) + "...";
  };

  // Filter datasources to only those that support SQL queries
  // Also only show datasources that the user has permission to query
  const validDatasources = filteredDatasources.filter(
    (d) =>
      d.type !== "google_analytics" &&
      permissionsUtil.canRunSqlExplorerQueries(d),
  );

  const dataVizConfig = form.watch("dataVizConfig") || [];
  const panelLayout = useSqlPanelLayout();
  const ctaDisabledReason = !hasCommercialFeature("saveSqlExplorerQueries")
    ? "Upgrade to a Pro or Enterprise plan to save your queries."
    : !hasPermission
      ? "You don't have permission to save this query."
      : dashboardId && !hasResults
        ? "Run the query first before saving."
        : undefined;

  return (
    <AiSqlGenerator
      datasourceId={datasourceId}
      onAgreementModalOpenChange={(open) => setShowModal(!open)}
      onLoadingChange={setLoading}
      onSqlGenerated={(sql) => {
        form.setValue("sql", sql);
        aiSuggestionRef.current = sql;
        setDirty(true);
      }}
    >
      {({ trigger }) => (
        <ModalStandard
          open={showModal}
          header={
            header ||
            (saveAsCopy
              ? "Save SQL Query as a Copy"
              : `${id ? "Update" : "Create"} SQL Query`)
          }
          close={close}
          size="max"
          fillOnPhone
          flushBody={!managedWarehousePendingEvents}
          dismissible={false}
          trackingEventModalType="sql-explorer"
          trackingEventModalSource={trackingEventModalSource}
          closeCta="Close"
          cta={saveAsCopy ? "Save copy & close" : "Save & Close"}
          ctaEnabled={canSave}
          ctaDisabledReason={ctaDisabledReason}
          submit={disableSave ? undefined : handleSubmit}
        >
          {loading && <LoadingOverlay />}
          {managedWarehousePendingEvents ? (
            <ManagedWarehouseNoEventsCallout />
          ) : (
            <Flex
              direction="column"
              flexGrow="1"
              minHeight="0"
              style={{
                padding: "var(--space-4) var(--modal-gutter) var(--space-5)",
              }}
            >
              <Tabs
                value={tab}
                onValueChange={(newTab) => {
                  // If old tab is sql and switching to visualization, show the side panel
                  if (tab === "sql") {
                    setSidePanel(true);
                  }
                  setTab(newTab);
                }}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  flexGrow: 1,
                  minHeight: 0,
                }}
              >
                {!disableSave ? (
                  <Flex
                    align="center"
                    mb="4"
                    gap="3"
                    style={{
                      borderBottom: "1px solid var(--gray-a6)",
                    }}
                  >
                    <TabsList>
                      <TabsTrigger value="sql">
                        <Flex align="center" gap="2">
                          {isEditingName ? (
                            <Flex align="center" gap="2">
                              <input
                                type="text"
                                value={tempName}
                                placeholder="Enter a name..."
                                onChange={(e) => setTempName(e.target.value)}
                                autoFocus
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    setDirty(true);
                                    form.setValue("name", tempName);
                                    setIsEditingName(false);
                                  } else if (e.key === "Escape") {
                                    setTempName(form.watch("name"));
                                    setIsEditingName(false);
                                  }
                                }}
                                style={{
                                  border: "none",
                                  outline: "none",
                                }}
                              />
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setDirty(true);
                                  form.setValue("name", tempName);
                                  setIsEditingName(false);
                                }}
                              >
                                <PiCheck />
                              </Button>
                              <Button
                                color="red"
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setTempName(form.watch("name"));
                                  setIsEditingName(false);
                                }}
                              >
                                <PiX />
                              </Button>
                            </Flex>
                          ) : (
                            <>
                              <PiFileSql size={20} />
                              {form.watch("name") || "Untitled Query..."}
                              {!readOnlyMode && tab === "sql" ? (
                                <Tooltip content="Edit name">
                                  <Box
                                    px="2"
                                    onClick={() => {
                                      setTempName(form.watch("name"));
                                      setIsEditingName(true);
                                    }}
                                  >
                                    <PiPencilSimpleFill color="var(--accent-11)" />
                                  </Box>
                                </Tooltip>
                              ) : null}
                            </>
                          )}
                        </Flex>
                      </TabsTrigger>
                      {dataVizConfig.map((config, index) => {
                        const title =
                          config.title || `Visualization ${index + 1}`;
                        const shownTitle = getTruncatedTitle(
                          title,
                          dataVizConfig.length,
                        );
                        return (
                          <TabsTrigger
                            value={`visualization-${index}`}
                            key={index}
                            style={{ paddingRight: "0px" }}
                          >
                            <Flex align="center" gap="2">
                              <Tooltip
                                content={title}
                                enabled={shownTitle !== title}
                              >
                                <span>{shownTitle}</span>
                              </Tooltip>
                              {!readOnlyMode &&
                              tab === `visualization-${index}` ? (
                                <DropdownMenu
                                  trigger={
                                    <MoreMenuTrigger
                                      size="sm"
                                      label="Visualization options"
                                    />
                                  }
                                >
                                  <Tooltip
                                    content="You can only add up to 10 visualizations to a query."
                                    enabled={dataVizConfig.length >= 10}
                                  >
                                    <DropdownMenuItem
                                      onClick={() => {
                                        setDirty(true);
                                        const newDataVizConfig = [
                                          ...dataVizConfig,
                                          {
                                            ...config,
                                            id: undefined, // Generate a new ID once the request hits the backend
                                            title: `${title} (Copy)`,
                                          },
                                        ];
                                        form.setValue(
                                          "dataVizConfig",
                                          newDataVizConfig,
                                        );
                                        setTab(
                                          `visualization-${dataVizConfig.length}`,
                                        );
                                      }}
                                      disabled={dataVizConfig.length >= 10}
                                    >
                                      Duplicate
                                    </DropdownMenuItem>
                                  </Tooltip>
                                  <DropdownMenuItem
                                    color="red"
                                    onClick={() => {
                                      setDirty(true);
                                      const currentConfig = [...dataVizConfig];
                                      currentConfig.splice(index, 1);
                                      form.setValue(
                                        "dataVizConfig",
                                        currentConfig,
                                      );
                                      setTab(
                                        index < dataVizConfig.length - 1
                                          ? `visualization-${index}`
                                          : index > 0
                                            ? `visualization-${index - 1}`
                                            : "sql",
                                      );
                                    }}
                                  >
                                    Delete
                                  </DropdownMenuItem>
                                </DropdownMenu>
                              ) : null}
                            </Flex>
                          </TabsTrigger>
                        );
                      })}
                    </TabsList>
                    {!readOnlyMode ? (
                      <Tooltip
                        enabled={dataVizConfig.length > 0}
                        content={
                          dataVizConfig.length >= 10
                            ? "You can only add up to 10 visualizations to a query."
                            : "Add Visualization"
                        }
                      >
                        <Button
                          variant="ghost"
                          size="md"
                          icon={<VisualizationAddIcon />}
                          onClick={() => {
                            setDirty(true);
                            const currentConfig = [...dataVizConfig];
                            form.setValue("dataVizConfig", [
                              ...currentConfig,
                              { chartType: "bar" },
                            ]);
                            setTab(`visualization-${currentConfig.length}`);
                            setSidePanel(true);
                          }}
                          disabled={
                            !form.watch("results").results ||
                            form.watch("results").results.length === 0 ||
                            dataVizConfig.length >= 10
                          }
                        >
                          {!dataVizConfig.length ? "Add Visualization" : null}
                        </Button>
                      </Tooltip>
                    ) : null}
                    <Box ml="auto" />
                    {!readOnlyMode ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setSidePanel(!showSidePanel)}
                      >
                        <PiCaretDoubleRight
                          style={{
                            transform: showSidePanel
                              ? "rotate(0deg)"
                              : "rotate(180deg)",
                            transition: "transform 0.5s ease",
                          }}
                        />
                      </Button>
                    ) : null}
                  </Flex>
                ) : null}
                <TabsContent
                  value="sql"
                  style={{ flex: 1, overflow: "hidden" }}
                >
                  <Box height="100%" ref={panelLayout.groupRef}>
                    <PanelGroup
                      key={panelLayout.direction}
                      direction={panelLayout.direction}
                    >
                      <Panel
                        id="main"
                        order={1}
                        defaultSize={showSidePanel ? 70 : 100}
                        minSize={
                          panelLayout.stacked ? panelLayout.minSize : undefined
                        }
                      >
                        <PanelGroup direction="vertical">
                          <Panel
                            id="sql-editor"
                            order={1}
                            defaultSize={form.watch("results").sql ? 30 : 100}
                            minSize={7}
                          >
                            <AreaWithHeader
                              header={
                                <Flex
                                  align="center"
                                  justify="between"
                                  wrap="wrap"
                                  gapX="5"
                                  gapY="2"
                                >
                                  <Flex gap="4" align="center">
                                    <Box>
                                      <Text weight="semibold" color="text-mid">
                                        SQL
                                      </Text>
                                    </Box>
                                    {!readOnlyMode && trigger}
                                  </Flex>
                                  {!readOnlyMode ? (
                                    <Flex gap="3" align="center" flexShrink="0">
                                      <Tooltip content="The SQL Explorer automatically applies a 1000 row limit to ensure optimal performance.">
                                        <Box pl="5">
                                          <Checkbox
                                            label={`Limit to ${SQL_ROW_LIMIT} rows`}
                                            weight="regular"
                                            value={true}
                                            setValue={() => {}}
                                            disabled
                                            mb="0"
                                          />
                                        </Box>
                                      </Tooltip>
                                      {formatError && (
                                        <Tooltip content={formatError}>
                                          <span>
                                            <FaExclamationTriangle
                                              style={{
                                                color: "var(--red-11)",
                                              }}
                                            />
                                          </span>
                                        </Tooltip>
                                      )}
                                      <Tooltip
                                        content={`Format SQL (${getFormatSqlShortcutLabel()})`}
                                      >
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          onClick={handleFormat}
                                          disabled={
                                            !form.watch("sql") || !canFormat
                                          }
                                        >
                                          Format
                                        </Button>
                                      </Tooltip>
                                      <Tooltip
                                        content="Select a Data Source to run your query"
                                        enabled={!form.watch("datasourceId")}
                                      >
                                        <Button
                                          size="sm"
                                          onClick={handleQuery}
                                          disabled={
                                            !form.watch("sql") ||
                                            !form.watch("datasourceId")
                                          }
                                          loading={isRunningQuery}
                                          icon={<FaPlay />}
                                        >
                                          Run
                                        </Button>
                                      </Tooltip>
                                      <DropdownMenu
                                        trigger={
                                          <MoreMenuTrigger
                                            type="button"
                                            size="lg"
                                            label="Query actions"
                                          />
                                        }
                                      >
                                        <DropdownMenuItem
                                          onClick={() => {
                                            setIsAutocompleteEnabled(
                                              !isAutocompleteEnabled,
                                            );
                                          }}
                                        >
                                          {isAutocompleteEnabled
                                            ? "Disable Autocomplete"
                                            : "Enable Autocomplete"}
                                        </DropdownMenuItem>
                                      </DropdownMenu>
                                    </Flex>
                                  ) : null}
                                </Flex>
                              }
                            >
                              <Flex direction="column" height="100%">
                                <Box flexGrow="1" minHeight="0">
                                  <CodeTextArea
                                    wrapperClassName={
                                      styles["sql-editor-wrapper"]
                                    }
                                    required
                                    language="sql"
                                    value={form.watch("sql")}
                                    setValue={(v) => {
                                      if (formatError) {
                                        setFormatError(null);
                                      }
                                      form.setValue("sql", v);
                                      setDirty(true);
                                    }}
                                    helpText={""}
                                    fullHeight
                                    setCursorData={setCursorData}
                                    onCtrlEnter={handleQuery}
                                    onFormatShortcut={handleFormat}
                                    disabled={readOnlyMode}
                                    completions={autoCompletions}
                                    matchValueDisplay
                                    printMargin
                                  />
                                </Box>
                              </Flex>
                            </AreaWithHeader>
                          </Panel>
                          {form.watch("results").sql && (
                            <>
                              <PanelResizeHandle />
                              <Panel
                                id="query-results"
                                order={2}
                                defaultSize={
                                  form.watch("results").results ? 70 : 0
                                }
                                minSize={10}
                              >
                                <DisplayTestQueryResults
                                  duration={form.watch("results").duration || 0}
                                  results={form.watch("results").results || []}
                                  sql={form.watch("results").sql || ""}
                                  error={form.watch("results").error || ""}
                                  allowDownload={true}
                                  showSampleHeader={false}
                                  emptyResultsContent={
                                    initial?.resultsExpiredAt &&
                                    !hasRunQuery ? (
                                      <Callout status="info" m="3">
                                        Results are removed after{" "}
                                        {
                                          PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS
                                        }{" "}
                                        days. Run the query to see them again.
                                      </Callout>
                                    ) : undefined
                                  }
                                />
                              </Panel>
                            </>
                          )}
                        </PanelGroup>
                      </Panel>

                      {showSidePanel && !readOnlyMode ? (
                        <>
                          <PanelResizeHandle />
                          <Panel
                            id="sidebar"
                            order={2}
                            defaultSize={Math.max(
                              panelLayout.stacked ? 40 : 30,
                              panelLayout.minSize,
                            )}
                            minSize={panelLayout.minSize}
                            maxSize={80}
                          >
                            <Flex direction="column" gap="3" height="100%">
                              <Tooltip
                                content="You cannot change the Data Source from this view."
                                enabled={lockDatasource}
                              >
                                <Box>
                                  <SelectField
                                    disabled={lockDatasource}
                                    containerStyle={{ marginBottom: 0 }}
                                    value={form.watch("datasourceId")}
                                    onChange={(value) => {
                                      setDirty(true);
                                      form.setValue("datasourceId", value);
                                    }}
                                    options={validDatasources.map((d) => ({
                                      value: d.id,
                                      label: `${d.name}${
                                        d.description
                                          ? ` — ${d.description}`
                                          : ""
                                      }`,
                                    }))}
                                    placeholder="Select a Data Source..."
                                  >
                                    {validDatasources.map((d) => (
                                      <SelectItem key={d.id} value={d.id}>
                                        {d.name}
                                        {d.description
                                          ? ` — ${d.description}`
                                          : ""}
                                      </SelectItem>
                                    ))}
                                  </SelectField>
                                </Box>
                              </Tooltip>
                              {supportsSchemaBrowser && (
                                <SchemaBrowser
                                  updateSqlInput={(sql: string) => {
                                    form.setValue("sql", sql);
                                  }}
                                  datasource={datasource}
                                  sql={form.watch("sql")}
                                />
                              )}
                            </Flex>
                          </Panel>
                        </>
                      ) : null}
                    </PanelGroup>
                  </Box>
                </TabsContent>

                {dataVizConfig.map((config, index) => (
                  <TabsContent
                    key={index}
                    value={`visualization-${index}`}
                    style={{ flex: 1, overflow: "hidden" }}
                  >
                    {!form.watch("results").results ||
                    form.watch("results").results.length === 0 ? (
                      <Flex justify="center" align="center" height="100%">
                        <Text align="center">
                          No results to visualize.
                          <br />
                          Ensure your query has results to add a visualization.
                        </Text>
                      </Flex>
                    ) : (
                      <SqlExplorerDataVisualization
                        rows={form.watch("results").results}
                        dataVizConfig={config}
                        onDataVizConfigChange={(updatedConfig) => {
                          const newDataVizConfig = [...dataVizConfig];
                          newDataVizConfig[index] = updatedConfig;
                          setDirty(true);
                          form.setValue("dataVizConfig", newDataVizConfig);
                        }}
                        showPanel={showSidePanel && !readOnlyMode}
                      />
                    )}
                  </TabsContent>
                ))}
              </Tabs>
            </Flex>
          )}
        </ModalStandard>
      )}
    </AiSqlGenerator>
  );
}

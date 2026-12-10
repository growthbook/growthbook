import { useCallback, useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { TestQueryRow } from "shared/types/integrations";
import { TemplateVariables } from "shared/types/sql";
import type { TestQueryType } from "shared/types/query";
import { Flex, Text, Box, IconButton } from "@radix-ui/themes";
import { BsThreeDotsVertical } from "react-icons/bs";
import { PiPlayFill, PiWarningFill } from "react-icons/pi";
import { SQL_ROW_LIMIT } from "shared/sql";
import { parseIntWithDefault } from "shared/util";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import { validateSQL } from "@/services/datasources";
import CodeTextArea from "@/components/Forms/CodeTextArea";
import UIText from "@/ui/Text";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { StopSubmit } from "@/ui/Modal/StopSubmit";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import DisplayTestQueryResults from "@/components/Settings/DisplayTestQueryResults";
import RadixButton from "@/ui/Button";
import {
  usesEventName,
  usesValueColumn,
} from "@/components/Metrics/MetricForm";
import Field from "@/components/Forms/Field";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Tooltip from "@/ui/Tooltip";
import {
  formatSql,
  canFormatSql,
  getFormatSqlShortcutLabel,
} from "@/services/sqlFormatter";
import {
  Panel,
  PanelGroup,
  PanelResizeHandle,
} from "@/components/ResizablePanels";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";
import Checkbox from "@/ui/Checkbox";
import ModalWarningBanner from "@/components/Modal/ModalWarningBanner";
import useMediaQuery from "@/hooks/useMediaQuery";
import { PHONE_QUERY } from "@/components/Layout/constants";
import AreaWithHeader from "./AreaWithHeader";
import SchemaBrowser from "./SchemaBrowser";
import useSqlAutocomplete from "./useSqlAutocomplete";
import styles from "./EditSqlModal.module.scss";

export type TestQueryResults = {
  duration?: string;
  error?: string;
  results?: TestQueryRow[];
  sql?: string;
};

export interface Props {
  value: string;
  datasourceId: string;
  save: (sql: string) => Promise<void>;
  close: () => void;
  requiredColumns: Set<string>;
  timestampColumn?: string;
  placeholder?: string;
  validateResponseOverride?: (response: TestQueryRow) => void;
  setTemplateVariables?: (templateVariables: TemplateVariables) => void;
  templateVariables?: {
    eventName?: string;
    valueColumn?: string;
  };
  sqlObjectInfo: {
    objectType:
      | "Dimension"
      | "Fact Table"
      | "Identity Join"
      | "Experiment Assignment Query"
      | "Contextual Bandit Assignment Query"
      | "Interleaving Exposure Query"
      | "Metric"
      | "Segment"
      | "Feature Usage Query";
    objectName?: string;
  };
}

const SCHEMA_PANEL_MIN_WIDTH = 240;
const STACKED_PANEL_MIN_HEIGHT = 200;

// Side by side, the schema panel keeps a usable width. On a phone the panels
// stack, the editor first, each keeping a usable height. Panel sizes are
// shares of the group, so the minimum follows the group's measured size.
export function useSqlPanelLayout() {
  const stacked = useMediaQuery(PHONE_QUERY);
  const [group, setGroup] = useState<HTMLDivElement | null>(null);
  const [length, setLength] = useState(0);
  useEffect(() => {
    if (!group) return;
    const observer = new ResizeObserver(([entry]) => {
      setLength(stacked ? entry.contentRect.height : entry.contentRect.width);
    });
    observer.observe(group);
    return () => observer.disconnect();
  }, [group, stacked]);
  const minPx = stacked ? STACKED_PANEL_MIN_HEIGHT : SCHEMA_PANEL_MIN_WIDTH;
  return {
    groupRef: setGroup,
    direction: stacked ? ("vertical" as const) : ("horizontal" as const),
    // Never more than half, so both panels still fit.
    minSize: length > 0 ? Math.min(50, Math.ceil((minPx / length) * 100)) : 20,
    stacked,
  };
}

// Each editor's test runs get their own query type in the query log
const TEST_QUERY_TYPES: Record<
  Props["sqlObjectInfo"]["objectType"],
  TestQueryType
> = {
  Dimension: "dimensionTest",
  "Fact Table": "factTableTest",
  "Identity Join": "identityJoinTest",
  "Experiment Assignment Query": "exposureQueryTest",
  "Contextual Bandit Assignment Query": "contextualBanditQueryTest",
  "Interleaving Exposure Query": "interleavingExposureQueryTest",
  Metric: "metricTest",
  Segment: "segmentTest",
  "Feature Usage Query": "featureUsageQueryTest",
};

export default function EditSqlModal({
  value,
  save,
  close,
  requiredColumns,
  timestampColumn,
  placeholder = "",
  datasourceId,
  validateResponseOverride,
  templateVariables,
  setTemplateVariables,
  sqlObjectInfo: modalInfo,
}: Props) {
  const [testQueryResults, setTestQueryResults] =
    useState<TestQueryResults | null>(null);
  const [testQueryBeforeSaving, setTestQueryBeforeSaving] = useState(true);
  const [apply5RowLimit, setApply5RowLimit] = useState(true);
  const form = useForm({
    defaultValues: {
      sql: value,
    },
  });

  const { getDatasourceById } = useDefinitions();
  const { apiCall } = useAuth();
  const {
    autoCompletions,
    isAutocompleteEnabled,
    setCursorData,
    setIsAutocompleteEnabled,
  } = useSqlAutocomplete({
    datasourceId,
    source: "EditSqlModal",
    eventName: templateVariables?.eventName,
  });
  const [testingQuery, setTestingQuery] = useState(false);
  const permissionsUtil = usePermissionsUtil();
  const [formatError, setFormatError] = useState<string | null>(null);

  const validateRequiredColumns = useCallback(
    (result: TestQueryRow) => {
      if (!result) return;

      const requiredColumnsArray = Array.from(requiredColumns);
      const missingColumns = requiredColumnsArray.filter(
        (col) => !((col as string) in result),
      );

      if (missingColumns.length > 0) {
        throw new Error(
          `You are missing the following columns: ${missingColumns.join(", ")}`,
        );
      }
    },
    // eslint-disable-next-line
    [Array.from(requiredColumns).join("")],
  );

  const runTestQuery = useCallback(
    async (sql: string) => {
      validateSQL(sql, []);
      setTestQueryResults(null);
      const res: TestQueryResults = await apiCall("/query/test", {
        method: "POST",
        body: JSON.stringify({
          query: sql,
          datasourceId: datasourceId,
          templateVariables: templateVariables,
          limit: apply5RowLimit ? 5 : undefined,
          timestampColumn:
            timestampColumn ??
            (requiredColumns.has("timestamp") ? "timestamp" : undefined),
          queryType: TEST_QUERY_TYPES[modalInfo.objectType],
        }),
      });

      if (res.results?.length) {
        if (validateResponseOverride) {
          validateResponseOverride(res.results[0]);
        } else {
          validateRequiredColumns(res.results[0]);
        }
      }

      return res;
    },
    // eslint-disable-next-line
    [
      apiCall,
      datasourceId,
      validateRequiredColumns,
      validateResponseOverride,
      apply5RowLimit,
      timestampColumn,
      modalInfo.objectType,
      // eslint-disable-next-line
      JSON.stringify(templateVariables),
    ],
  );

  const handleTestQuery = useCallback(async () => {
    setTestingQuery(true);
    const sql = form.getValues("sql");
    try {
      const res = await runTestQuery(sql);
      setTestQueryResults({ ...res, error: res.error ? res.error : "" });
    } catch (e) {
      setTestQueryResults({ sql: sql, error: e.message });
    }
    setTestingQuery(false);
  }, [form, runTestQuery]);

  const datasource = getDatasourceById(datasourceId);
  const canRunQueries = datasource
    ? permissionsUtil.canRunTestQueries(datasource)
    : null;
  const supportsSchemaBrowser =
    datasource?.properties?.supportsInformationSchema;
  const canFormat = datasource ? canFormatSql(datasource.type) : false;

  const hasEventName = usesEventName(form.watch("sql"));
  const hasValueCol = usesValueColumn(form.watch("sql"));

  const handleFormat = () => {
    const sql = form.watch("sql");
    if (!sql || !canFormat) return;
    const result = formatSql(sql, datasource?.type);
    if (result.error) {
      setFormatError(result.error);
    } else if (result.formattedSql) {
      form.setValue("sql", result.formattedSql);
      setFormatError(null);
    }
  };

  useEffect(() => {
    if (!canRunQueries) setTestQueryBeforeSaving(false);
  }, [canRunQueries]);

  const panelLayout = useSqlPanelLayout();
  const requiredColumnsList = Array.from(requiredColumns);
  const bannerStyle = {
    borderBottom: "1px solid var(--gray-a3)",
    backgroundColor: "var(--slate-a2)",
  };

  return (
    <ModalStandard
      open
      header={
        <>
          Edit SQL for {modalInfo.objectType}
          {modalInfo.objectName && (
            <>
              {" "}
              <i>{modalInfo.objectName}</i>
            </>
          )}
        </>
      }
      close={close}
      size="fill"
      flushBody
      trackingEventModalType=""
      closeCta="Back"
      cta="Confirm Changes"
      aboveFooterContent={
        <ModalWarningBanner
          status="info"
          controls={
            <Box style={{ color: "var(--violet-11)" }}>
              <Checkbox
                value={testQueryBeforeSaving}
                setValue={setTestQueryBeforeSaving}
                label="Test first"
                weight="medium"
                align="center"
                disabled={!canRunQueries}
                disabledMessage="You do not have permission to run test queries"
              />
            </Box>
          }
        >
          Test the query before confirming, and stop if it returns an error
        </ModalWarningBanner>
      }
      submit={validatedSubmit(form, async (value) => {
        if (testQueryBeforeSaving) {
          let res: TestQueryResults;
          try {
            res = await runTestQuery(value.sql);
          } catch (e) {
            setTestQueryResults({ sql: value.sql, error: e.message });
            // The results pane shows the error.
            throw new StopSubmit();
          }
          if (res.error) {
            setTestQueryResults(res);
            throw new StopSubmit();
          }
        }

        await save(value.sql);
      })}
    >
      <Flex
        direction="column"
        flexGrow="1"
        minHeight="0"
        style={{ padding: "var(--space-4) var(--modal-gutter) var(--space-5)" }}
      >
        <Box flexGrow="1" minHeight="0" ref={panelLayout.groupRef}>
          <PanelGroup
            key={panelLayout.direction}
            direction={panelLayout.direction}
          >
            <Panel
              defaultSize={supportsSchemaBrowser ? 75 : 100}
              minSize={panelLayout.stacked ? panelLayout.minSize : undefined}
            >
              <PanelGroup direction="vertical">
                <Panel defaultSize={testQueryResults ? 60 : 100} minSize={30}>
                  <AreaWithHeader
                    header={
                      <Flex
                        align="center"
                        justify="between"
                        wrap="wrap"
                        gapX="5"
                        gapY="2"
                      >
                        <UIText weight="semibold" color="text-mid">
                          SQL
                        </UIText>
                        <Flex gap="4" align="center" flexShrink="0">
                          {formatError && (
                            <Tooltip content={formatError}>
                              <span>
                                <PiWarningFill
                                  style={{ color: "var(--red-11)" }}
                                />
                              </span>
                            </Tooltip>
                          )}

                          <Tooltip
                            enabled={!!canRunQueries}
                            content={`If unchecked, GrowthBook will automatically apply a ${SQL_ROW_LIMIT} row limit for optimal performance.`}
                          >
                            <Checkbox
                              label="Limit 5"
                              weight="regular"
                              disabled={!canRunQueries}
                              value={apply5RowLimit}
                              setValue={(v) => {
                                setApply5RowLimit(v);
                              }}
                              mb="0"
                            />
                          </Tooltip>
                          {canFormat ? (
                            <Tooltip
                              content={`Format SQL (${getFormatSqlShortcutLabel()})`}
                            >
                              <RadixButton
                                size="md"
                                variant="ghost"
                                onClick={handleFormat}
                                disabled={!form.watch("sql")}
                              >
                                Format
                              </RadixButton>
                            </Tooltip>
                          ) : null}
                          <Tooltip
                            content="You do not have permission to run test queries"
                            enabled={!canRunQueries}
                          >
                            <RadixButton
                              size="md"
                              onClick={handleTestQuery}
                              loading={testingQuery}
                              disabled={!canRunQueries}
                              type="button"
                              icon={<PiPlayFill />}
                            >
                              Test Query
                            </RadixButton>
                          </Tooltip>
                          <DropdownMenu
                            trigger={
                              <IconButton
                                type="button"
                                variant="ghost"
                                color="gray"
                                radius="full"
                                size="3"
                              >
                                <BsThreeDotsVertical size={16} />
                              </IconButton>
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
                      </Flex>
                    }
                  >
                    <Flex direction="column" height="100%">
                      {requiredColumnsList.length > 0 && (
                        <Box p="2" flexShrink="0" style={bannerStyle}>
                          <Text size="2" weight="bold">
                            Required Columns:
                          </Text>
                          {requiredColumnsList.map((col) => (
                            <code
                              key={col}
                              style={{
                                margin: "0 var(--space-1)",
                                padding: "var(--space-1)",
                                border: "1px solid var(--gray-a5)",
                                backgroundColor: "var(--gray-a3)",
                                borderRadius: "var(--radius-2)",
                                fontSize: "12px",
                              }}
                            >
                              {col}
                            </code>
                          ))}
                        </Box>
                      )}
                      {setTemplateVariables &&
                        (hasEventName || hasValueCol) && (
                          <Box p="2" flexShrink="0" style={bannerStyle}>
                            <Flex align="center" gap="4" wrap="wrap">
                              <Text size="2" weight="bold">
                                SQL Template Variables:
                              </Text>
                              {hasEventName && (
                                <Field
                                  label="eventName"
                                  value={templateVariables?.eventName || ""}
                                  onChange={(e) =>
                                    setTemplateVariables({
                                      ...templateVariables,
                                      eventName: e.target.value,
                                    })
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" && e.ctrlKey) {
                                      handleTestQuery();
                                    }
                                  }}
                                  containerStyle={{ marginBottom: 0 }}
                                />
                              )}
                              {hasValueCol && (
                                <Field
                                  label="valueColumn"
                                  value={templateVariables?.valueColumn || ""}
                                  onChange={(e) =>
                                    setTemplateVariables({
                                      ...templateVariables,
                                      valueColumn: e.target.value,
                                    })
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" && e.ctrlKey) {
                                      handleTestQuery();
                                    }
                                  }}
                                  containerStyle={{ marginBottom: 0 }}
                                />
                              )}
                            </Flex>
                          </Box>
                        )}
                      <Box flexGrow="1" minHeight="0">
                        <CodeTextArea
                          wrapperClassName={styles["sql-editor-wrapper"]}
                          required
                          language="sql"
                          value={form.watch("sql")}
                          setValue={(v) => {
                            if (formatError) {
                              // If there is a format error, clear it when the user changes the SQL
                              setFormatError(null);
                            }
                            form.setValue("sql", v);
                          }}
                          placeholder={placeholder}
                          helpText={""}
                          fullHeight
                          matchValueDisplay
                          printMargin
                          setCursorData={setCursorData}
                          onCtrlEnter={handleTestQuery}
                          onFormatShortcut={handleFormat}
                          completions={autoCompletions}
                        />
                      </Box>
                    </Flex>
                  </AreaWithHeader>
                </Panel>
                {testQueryResults && (
                  <>
                    <PanelResizeHandle />
                    <Panel minSize={20}>
                      <DisplayTestQueryResults
                        duration={parseIntWithDefault(
                          testQueryResults.duration,
                          0,
                        )}
                        results={testQueryResults.results || []}
                        sql={testQueryResults.sql || ""}
                        error={testQueryResults.error || ""}
                        close={() => setTestQueryResults(null)}
                      />
                    </Panel>
                  </>
                )}
              </PanelGroup>
            </Panel>
            {supportsSchemaBrowser && (
              <>
                <PanelResizeHandle />
                <Panel
                  defaultSize={Math.max(
                    panelLayout.stacked ? 40 : 25,
                    panelLayout.minSize,
                  )}
                  minSize={panelLayout.minSize}
                  maxSize={panelLayout.stacked ? undefined : 50}
                >
                  <SchemaBrowser
                    updateSqlInput={(sql: string) => {
                      form.setValue("sql", sql);
                    }}
                    datasource={datasource}
                    sql={form.watch("sql")}
                  />
                </Panel>
              </>
            )}
          </PanelGroup>
        </Box>
      </Flex>
    </ModalStandard>
  );
}

import { Box, Flex } from "@radix-ui/themes";
import { RowFilter, RowFilterTestResults } from "shared/types/fact-table";
import { PiArrowClockwise, PiTable } from "react-icons/pi";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isEqual } from "lodash";
import { useAuth } from "@/services/auth";
import useFullFactTable from "@/hooks/useFullFactTable";
import Button from "@/ui/Button";
import Modal from "@/ui/Modal";
import Text from "@/ui/Text";
import HelperText from "@/ui/HelperText";
import EmptyStateMessage from "@/components/EmptyStateMessage";
import LoadingSpinner from "@/components/LoadingSpinner";
import { TestQueryResultsTable } from "@/components/Settings/DisplayTestQueryResults";
import Tooltip from "@/components/Tooltip/Tooltip";
import Code from "@/components/SyntaxHighlighting/Code";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/Tabs";
import {
  factTableToColumnSource,
  FilterColumnSource,
  isRowFilterComplete,
} from "./rowFilterUtils";
import { RowFilterEditorRows } from "./RowFilterFields";
import { RowFilterActions } from "./RowFilterActions";

export function SampleRowsModal({
  factTableId,
  ...props
}: {
  factTableId: string;
  rowFilters: RowFilter[];
  setRowFilters: (value: RowFilter[]) => void;
  close: () => void;
}) {
  const { apiCall } = useAuth();
  const { factTable } = useFullFactTable(factTableId);
  const columnSource = useMemo(
    () => (factTable ? factTableToColumnSource(factTable) : null),
    [factTable],
  );
  const testRowFilters = useCallback(
    async (rowFilters: RowFilter[]) =>
      (
        await apiCall<{ result: RowFilterTestResults }>(
          `/fact-tables/${factTableId}/test-row-filters`,
          {
            method: "POST",
            body: JSON.stringify({ rowFilters }),
          },
        )
      ).result,
    [apiCall, factTableId],
  );

  return (
    <RowFilterSampleRowsModal
      {...props}
      tableName={factTable?.name ?? factTableId}
      columnSource={columnSource}
      testRowFilters={testRowFilters}
    />
  );
}

const RESULTS_HEIGHT = "360px";

export function RowFilterSampleRowsModal({
  tableName,
  columnSource,
  testRowFilters,
  rowFilters,
  setRowFilters,
  close,
}: {
  tableName: string;
  columnSource: FilterColumnSource | null;
  testRowFilters: (rowFilters: RowFilter[]) => Promise<RowFilterTestResults>;
  rowFilters: RowFilter[];
  setRowFilters: (value: RowFilter[]) => void;
  close: () => void;
}) {
  const [draft, setDraft] = useState<RowFilter[]>(rowFilters);
  const [queried, setQueried] = useState<RowFilter[]>(rowFilters);
  const [result, setResult] = useState<RowFilterTestResults | null>(null);
  const [loading, setLoading] = useState(false);

  const cancelledRef = useRef(false);
  useEffect(() => {
    cancelledRef.current = false;
    return () => {
      cancelledRef.current = true;
    };
  }, []);

  const runQuery = useCallback(
    async (filters: RowFilter[]) => {
      setLoading(true);
      setQueried(filters);
      try {
        const res = await testRowFilters(filters);
        if (!cancelledRef.current) setResult(res);
      } catch (e) {
        if (!cancelledRef.current)
          setResult({ sql: "", where: "", error: e.message });
      }
      if (!cancelledRef.current) setLoading(false);
    },
    [testRowFilters],
  );

  useEffect(() => {
    runQuery(rowFilters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const resultsAreStale = !isEqual(draft, queried);
  const canRunQuery = draft.every(isRowFilterComplete) && !loading;
  const hasUnsavedChanges = !isEqual(draft, rowFilters);

  return (
    <Modal.Root
      trackingEventModalType="row-filter-sample-rows"
      open={true}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      size="xl"
      dismissible={!hasUnsavedChanges}
    >
      <Modal.Header>
        <Modal.Title>
          {tableName}{" "}
          <Text size="inherit" weight="regular" color="text-mid">
            – sample rows
          </Text>
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {columnSource ? (
          <Flex direction="column" gap="2" mb="5">
            <Text weight="medium">Filters</Text>
            <RowFilterEditorRows
              value={draft}
              setValue={setDraft}
              columnSource={columnSource}
              dateInputWidth={260}
            />
            <RowFilterActions
              onAdd={(filter) => setDraft([...draft, filter])}
            />
          </Flex>
        ) : null}

        <Tabs defaultValue="results">
          <Flex
            align="center"
            justify="between"
            gap="3"
            style={{ boxShadow: "inset 0 -1px 0 0 var(--slate-a3)" }}
          >
            <TabsList style={{ boxShadow: "none" }}>
              <TabsTrigger value="results">Sample rows</TabsTrigger>
              <TabsTrigger value="where">Generated SQL</TabsTrigger>
            </TabsList>
            <Flex align="center" gap="3" pl="2" flexShrink="0">
              {resultsAreStale ? (
                <HelperText status="warning" size="sm">
                  Filters changed
                </HelperText>
              ) : null}
              <Tooltip
                shouldDisplay={!canRunQuery && !loading}
                body="Fill out all filters first"
              >
                <Button
                  variant="ghost"
                  disabled={!canRunQuery}
                  loading={loading}
                  icon={<PiArrowClockwise />}
                  onClick={() => runQuery(draft)}
                >
                  Refresh
                </Button>
              </Tooltip>
            </Flex>
          </Flex>

          <TabsContent value="results">
            <Flex
              direction="column"
              mt="3"
              height={RESULTS_HEIGHT}
              style={{ contain: "inline-size" }}
            >
              {result ? (
                <Flex
                  direction="column"
                  flexGrow="1"
                  minHeight="0"
                  style={{ opacity: loading ? 0.5 : 1 }}
                >
                  <TestQueryResultsTable
                    duration={result.duration || 0}
                    results={result.results || []}
                    sql={result.sql || ""}
                    error={result.error || ""}
                    expandable={false}
                    allowDownload={true}
                    compact
                    emptyResultsContent={
                      result.results?.length ? undefined : (
                        <Flex align="center" justify="center" height="100%">
                          <EmptyStateMessage
                            icon={<PiTable size={20} />}
                            title="No rows"
                            description="Nothing matched these filters"
                          />
                        </Flex>
                      )
                    }
                  />
                </Flex>
              ) : (
                <Flex align="center" justify="center" gap="2" height="100%">
                  <LoadingSpinner />
                  <Text color="text-mid">Running query...</Text>
                </Flex>
              )}
            </Flex>
          </TabsContent>
          <TabsContent value="where">
            <Box mt="3" height={RESULTS_HEIGHT}>
              <Code
                code={result?.generatedSql ?? `WHERE ${result?.where || ""}`}
                language="sql"
                maxHeight={RESULTS_HEIGHT}
              />
            </Box>
          </TabsContent>
        </Tabs>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="ghost" onClick={close}>
          {hasUnsavedChanges ? "Cancel" : "Close"}
        </Button>
        <Button
          disabled={!hasUnsavedChanges}
          onClick={() => {
            setRowFilters(draft);
            close();
          }}
        >
          Save changes
        </Button>
      </Modal.Footer>
    </Modal.Root>
  );
}

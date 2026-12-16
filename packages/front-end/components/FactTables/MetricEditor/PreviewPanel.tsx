import { ReactNode, useMemo, useState } from "react";
import { Box, Flex, Separator } from "@radix-ui/themes";
import { FactMetricInterface } from "shared/types/fact-table";
import { CreateFactMetricFormProps } from "@/services/metrics";
import Text from "@/ui/Text";
import Callout from "@/ui/Callout";
import ScrollArea from "@/ui/ScrollArea";
import { Tabs, TabsList, TabsTrigger } from "@/ui/Tabs";
import HelperText from "@/ui/HelperText";
import Code from "@/components/SyntaxHighlighting/Code";
import useDebouncedValue from "@/hooks/useDebouncedValue";
import { MetricPreviewSql } from "@/components/FactTables/MetricEditor/previewSql";
import MetricPerformance from "@/enterprise/components/ProductAnalytics/MetricPerformance";
import PreviewEmptyState from "@/components/QueryPreview/PreviewEmptyState";
import styles from "./PreviewPanel.module.scss";
import { getPreviewDraftMetric } from "./metricPreview";
import {
  getMetricPreviewUnavailableReason,
  getDraftMetricPreview,
  getMetricPreviewCaveat,
} from "./draftMetricPreview";

// The metric pages' preview rail, always open while it fits beside the metric,
// whose rows stack to make room (stacksSetupRows).
export const PREVIEW_RAIL = {
  widthKey: "factMetricPreviewRailWidth",
  defaultWidth: 640,
  minWidth: 400,
  maxWidth: 960,
  narrowBreakpointPx: 799,
  alwaysOpen: true,
};
export const PREVIEW_RAIL_MIN_CONTENT_WIDTH_PX = 380;

const RAIL_FILL = {
  display: "flex",
  flexDirection: "column",
  flex: 1,
  minHeight: 0,
} as const;

// Only the query-relevant fields count as a change.
const previewKey = (metric: FactMetricInterface | null) =>
  metric ? JSON.stringify(getPreviewDraftMetric(metric)) : "";

// The metric's preview and SQL, as the page's right rail.
export default function PreviewPanel({
  draft,
  previewSql,
  metric,
  baseline = null,
  details = null,
}: {
  metric?: FactMetricInterface | null;
  baseline?: CreateFactMetricFormProps | null;
  // Under the preview, on its tab.
  details?: ReactNode;
  draft: CreateFactMetricFormProps | null;
  previewSql: MetricPreviewSql | null;
}) {
  const [view, setView] = useState<"preview" | "sql">("preview");
  const liveDraftMetric = draft ? getDraftMetricPreview(draft) : null;
  const draftKey = previewKey(liveDraftMetric);
  const debouncedDraftMetric = useDebouncedValue(draftKey, liveDraftMetric);
  // The values editing began from, when they still matched the saved metric.
  const baselineKey = useMemo(
    () => (baseline ? previewKey(getDraftMetricPreview(baseline)) : null),
    [baseline],
  );
  // An unchanged draft previews the saved metric, so its results stay current.
  const draftChanged =
    !!draft && (!metric || (baselineKey !== null && draftKey !== baselineKey));
  // An incomplete draft disables the preview at once instead of after the
  // delay, so a half-filled filter can't run the query from before the edit.
  const previewMetric = draftChanged
    ? liveDraftMetric && debouncedDraftMetric
    : (metric ?? null);
  // New metrics only, to limit warehouse queries. Until the delay passes, the
  // debounced draft is still the one before the edit.
  const autoRun =
    !!draft && !metric && previewKey(debouncedDraftMetric) === draftKey;
  const currentMetric = draft ?? metric;
  const caveatMetric = draft ? liveDraftMetric : (metric ?? null);
  const caveat = caveatMetric ? getMetricPreviewCaveat(caveatMetric) : null;
  const unavailableReason = currentMetric
    ? getMetricPreviewUnavailableReason(currentMetric)
    : null;

  return (
    <Tabs
      value={view}
      onValueChange={(value) => setView(value === "sql" ? "sql" : "preview")}
      style={RAIL_FILL}
    >
      {/* As the details rail's tabs: above the scroll area, ruled across. */}
      <Flex
        px="5"
        pt="2"
        align="center"
        flexShrink="0"
        style={{ boxShadow: "inset 0 -1px 0 0 var(--gray-a5)" }}
      >
        <TabsList
          size="sm"
          alignText
          style={{ flex: 1, minWidth: 0, boxShadow: "none" }}
        >
          <TabsTrigger value="preview">Preview</TabsTrigger>
          <TabsTrigger value="sql">SQL</TabsTrigger>
        </TabsList>
      </Flex>
      <ScrollArea fill style={{ flex: 1, minHeight: 0 }}>
        {view === "sql" ? (
          <Box className={styles.sqlPreview}>
            {previewSql?.sql ? (
              <Flex direction="column" gap="4">
                <Flex direction="column" gap="2">
                  <Text as="div">How experiments calculate this metric</Text>
                  <HelperText status="info" size="sm">
                    The preview runs a lighter daily query, without exposure,
                    metric windows or capping
                  </HelperText>
                </Flex>
                <div>
                  <Text size="sm" weight="medium" as="div" mb="1">
                    Metric value (per user)
                  </Text>
                  <Code
                    language="sql"
                    code={previewSql.sql}
                    showLineNumbers={false}
                  />
                </div>
                {previewSql.denominatorSQL && (
                  <div>
                    <Text size="sm" weight="medium" as="div" mb="1">
                      Denominator
                    </Text>
                    <Code
                      language="sql"
                      code={previewSql.denominatorSQL}
                      showLineNumbers={false}
                    />
                  </div>
                )}
                <div>
                  <Text size="sm" weight="medium" as="div" mb="1">
                    Experiment results
                  </Text>
                  <Code
                    language="sql"
                    code={previewSql.experimentSQL}
                    showLineNumbers={false}
                  />
                </div>
              </Flex>
            ) : (
              <Text color="text-mid" as="div">
                Configure a metric definition to see the illustrative SQL.
              </Text>
            )}
          </Box>
        ) : null}
        {/* Stays mounted while hidden, so its query survives a look at the SQL. */}
        <Box
          className={styles.previewContent}
          style={{ display: view === "preview" ? undefined : "none" }}
        >
          {unavailableReason ? (
            <PreviewEmptyState
              title="Preview not available"
              description={unavailableReason}
              placeholder={false}
            />
          ) : (
            <MetricPerformance
              // A different metric type is a different query shape: start
              // over from the empty state instead of flagging stale results.
              key={currentMetric?.metricType}
              metric={previewMetric}
              datasourceId={currentMetric?.datasource ?? ""}
              draft={draftChanged}
              autoRun={autoRun}
              note={
                caveat ? (
                  <Callout status="info" size="sm">
                    {caveat}
                  </Callout>
                ) : null
              }
            />
          )}
        </Box>
        {details && view === "preview" ? (
          <>
            <Separator size="4" />
            <Box className={styles.previewContent}>{details}</Box>
          </>
        ) : null}
      </ScrollArea>
    </Tabs>
  );
}

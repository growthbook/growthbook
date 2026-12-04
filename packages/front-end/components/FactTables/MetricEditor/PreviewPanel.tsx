import { useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import clsx from "clsx";
import { FactMetricInterface } from "shared/types/fact-table";
import { CreateFactMetricFormProps } from "@/services/metrics";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import SegmentedControl from "@/ui/SegmentedControl";
import Callout from "@/ui/Callout";
import ScrollArea from "@/ui/ScrollArea";
import HelperText from "@/ui/HelperText";
import Code from "@/components/SyntaxHighlighting/Code";
import { useAgentPanelBesidePage } from "@/components/Agent/AgentPanelContext";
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

export default function PreviewPanel({
  draft,
  previewSql,
  metric,
}: {
  metric?: FactMetricInterface | null;
  draft: CreateFactMetricFormProps | null;
  previewSql: MetricPreviewSql | null;
}) {
  const panelBesidePage = useAgentPanelBesidePage();
  const [view, setView] = useState<"preview" | "sql">("preview");
  const liveDraftMetric = draft ? getDraftMetricPreview(draft) : null;
  // Only the query-relevant fields count as a change.
  const draftKey = liveDraftMetric
    ? JSON.stringify(getPreviewDraftMetric(liveDraftMetric))
    : "";
  const debouncedDraftMetric = useDebouncedValue(draftKey, liveDraftMetric);
  // The draft as editing began, when it still matched the saved metric.
  const [baselineKey, setBaselineKey] = useState<string | null>(null);
  if (!draft && baselineKey !== null) setBaselineKey(null);
  if (draft && metric && baselineKey === null) setBaselineKey(draftKey);
  // An unchanged draft previews the saved metric, so its results stay current.
  const draftChanged = !!draft && (!metric || draftKey !== baselineKey);
  // An incomplete draft disables the preview at once instead of after the
  // delay, so a half-filled filter can't run the query from before the edit.
  const previewMetric = draftChanged
    ? liveDraftMetric && debouncedDraftMetric
    : (metric ?? null);
  const currentMetric = draft ?? metric;
  const caveatMetric = draft ? liveDraftMetric : (metric ?? null);
  const caveat = caveatMetric ? getMetricPreviewCaveat(caveatMetric) : null;
  const unavailableReason = currentMetric
    ? getMetricPreviewUnavailableReason(currentMetric)
    : null;

  return (
    <Frame
      className={clsx(styles.panel, panelBesidePage && styles.panelBesidePage)}
      px="0"
      py="0"
      mb="0"
      data-metric-preview
    >
      <Flex direction="column" minHeight="0">
        <Flex justify="between" align="center" className={styles.header}>
          <Heading as="h4" size="sm" mb="0">
            Preview
          </Heading>
          <SegmentedControl
            aria-label="Preview view"
            size="sm"
            value={view}
            setValue={setView}
            options={[
              { value: "preview", label: "Preview" },
              { value: "sql", label: "SQL" },
            ]}
          />
        </Flex>

        <ScrollArea className={styles.content}>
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
            style={{
              display: view === "preview" ? undefined : "none",
            }}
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
        </ScrollArea>
      </Flex>
    </Frame>
  );
}

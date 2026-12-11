import { ReactNode, useEffect, useState } from "react";
import { Flex } from "@radix-ui/themes";
import { PiCaretDown, PiCaretUp } from "react-icons/pi";
import Collapsible from "react-collapsible";
import { bigNumberStyleValidator } from "shared/validators";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import type { AppFeatures } from "shared/types/app-features";
import { useExplorerContext } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import {
  CHART_TYPES_WITH_AXES,
  canSeparateValueCharts,
  getDefaultValueAxisName,
  showsSeparateValueCharts,
  getExplorationRenderOpts,
} from "@/enterprise/components/ProductAnalytics/util";
import { useDefinitions } from "@/services/DefinitionsContext";
import Button from "@/ui/Button";
import { Select, SelectItem } from "@/ui/Select";
import Switch from "@/ui/Switch";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import styles from "./ChartSettingsSection.module.scss";

type AxisLabelKey = "categoryAxisLabel" | "valueAxisLabel";

export default function ChartSettingsSection({
  leadingContent,
}: {
  // Fields shown first, such as a dashboard block's title.
  leadingContent?: ReactNode;
}) {
  const { draftExploreState, setDraftExploreState } = useExplorerContext();
  const { getFactMetricById } = useDefinitions();
  const builderOn = useFeatureIsOn<AppFeatures>("new-dashboard-builder");
  // Open if any visible setting is customized ("" = hidden label, still
  // custom). anchorYAxisToZero and bigNumberStyle persist across chart types
  // but only show for line charts and Big Numbers, so they only count there.
  const [isCollapsed, setIsCollapsed] = useState(
    () =>
      draftExploreState.chartSettings?.categoryAxisLabel === undefined &&
      draftExploreState.chartSettings?.valueAxisLabel === undefined &&
      !draftExploreState.chartSettings?.separateValueCharts &&
      (draftExploreState.chartType !== "line" ||
        draftExploreState.chartSettings?.anchorYAxisToZero === undefined) &&
      (draftExploreState.chartType !== "bigNumber" ||
        draftExploreState.chartSettings?.bigNumberStyle === undefined),
  );
  // Show the separate-charts switch when it turns on, e.g. on adding a second metric
  const separateValueCharts =
    !!draftExploreState.chartSettings?.separateValueCharts;
  useEffect(() => {
    if (separateValueCharts) setIsCollapsed(false);
  }, [separateValueCharts]);

  const isBigNumber = draftExploreState.chartType === "bigNumber";
  const hasAxes = CHART_TYPES_WITH_AXES.has(draftExploreState.chartType);
  if (!isBigNumber && !hasAxes && !leadingContent) return null;

  const isHorizontalBar =
    draftExploreState.chartType === "horizontalBar" ||
    draftExploreState.chartType === "stackedHorizontalBar";
  const xAxisKey: AxisLabelKey = isHorizontalBar
    ? "valueAxisLabel"
    : "categoryAxisLabel";
  const yAxisKey: AxisLabelKey = isHorizontalBar
    ? "categoryAxisLabel"
    : "valueAxisLabel";

  const defaultValueAxisLabel = getDefaultValueAxisName(
    getExplorationRenderOpts(draftExploreState, getFactMetricById),
  );
  const labels = draftExploreState.chartSettings;
  const isLineChart = draftExploreState.chartType === "line";
  const valueNoun =
    draftExploreState.dataset.type === "metric" ? "metric" : "value";
  const separateCharts = showsSeparateValueCharts(draftExploreState);

  const updateAxisLabel = (key: AxisLabelKey, value: string) => {
    setDraftExploreState((prev) => ({
      ...prev,
      chartSettings: {
        ...prev.chartSettings,
        [key]: value,
      },
    }));
  };

  return (
    <Flex
      direction="column"
      p="3"
      style={{
        border: "1px solid var(--gray-a3)",
        borderRadius: "var(--radius-4)",
        backgroundColor: "var(--color-panel-translucent)",
      }}
    >
      <Flex justify="between" align="center">
        <Text weight="medium">Chart Settings</Text>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setIsCollapsed((prev) => !prev)}
          title={isCollapsed ? "Expand" : "Collapse"}
          aria-label={
            isCollapsed ? "Expand chart settings" : "Collapse chart settings"
          }
          aria-expanded={!isCollapsed}
        >
          {isCollapsed ? <PiCaretDown size={14} /> : <PiCaretUp size={14} />}
        </Button>
      </Flex>
      <Collapsible
        open={!isCollapsed}
        trigger=""
        triggerDisabled
        transitionTime={100}
        // Don't clip the switch's focus ring at the edge once open
        overflowWhenOpen="visible"
      >
        <Flex
          direction="column"
          gap={builderOn ? "3" : "2"}
          mt="2"
          className={builderOn ? styles.builderFields : undefined}
        >
          {isBigNumber && (
            <Select
              label="Style"
              value={labels?.bigNumberStyle ?? "cards"}
              setValue={(value) =>
                setDraftExploreState((prev) => ({
                  ...prev,
                  chartSettings: {
                    ...prev.chartSettings,
                    bigNumberStyle: bigNumberStyleValidator.parse(value),
                  },
                }))
              }
            >
              <SelectItem value="cards">Cards</SelectItem>
              <SelectItem value="tiles">Tiles</SelectItem>
            </Select>
          )}
          {isLineChart && (
            <Switch
              label="Anchor y-axis to zero"
              value={labels?.anchorYAxisToZero ?? true}
              onChange={(anchorYAxisToZero) =>
                setDraftExploreState((prev) => ({
                  ...prev,
                  chartSettings: {
                    ...prev.chartSettings,
                    anchorYAxisToZero,
                  },
                }))
              }
            />
          )}
          {canSeparateValueCharts(draftExploreState) && (
            <Switch
              label={`Separate chart per ${valueNoun}`}
              value={separateCharts}
              onChange={(separateValueCharts) =>
                setDraftExploreState((prev) => ({
                  ...prev,
                  chartSettings: {
                    ...prev.chartSettings,
                    separateValueCharts,
                  },
                }))
              }
            />
          )}
          {/* Each separate chart labels its own value axis */}
          {hasAxes && !(separateCharts && xAxisKey === "valueAxisLabel") && (
            <TextField
              label="X-axis label"
              value={
                labels?.[xAxisKey] ??
                (isHorizontalBar ? defaultValueAxisLabel : "")
              }
              onChange={(e) => updateAxisLabel(xAxisKey, e.target.value)}
            />
          )}
          {hasAxes && !(separateCharts && yAxisKey === "valueAxisLabel") && (
            <TextField
              label="Y-axis label"
              value={
                labels?.[yAxisKey] ??
                (isHorizontalBar ? "" : defaultValueAxisLabel)
              }
              onChange={(e) => updateAxisLabel(yAxisKey, e.target.value)}
            />
          )}
          {leadingContent}
        </Flex>
      </Collapsible>
    </Flex>
  );
}

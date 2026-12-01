import { Variation, VariationWithIndex } from "shared/types/experiment";
import { ExperimentReportVariation } from "shared/types/report";
import { useCallback, useEffect, useState } from "react";
import {
  ExperimentSnapshotAnalysis,
  ExperimentSnapshotAnalysisSettings,
  ExperimentSnapshotInterface,
} from "shared/types/experiment-snapshot";
import { Box, Flex } from "@radix-ui/themes";
import { PiCaretDownFill } from "react-icons/pi";
import { getSnapshotAnalysis } from "shared/util";
import { useAuth } from "@/services/auth";
import track from "@/services/track";
import LoadingSpinner from "@/components/LoadingSpinner";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuGroup,
  DropdownMenuLabel,
} from "@/ui/DropdownMenu";
import Tooltip from "@/components/Tooltip/Tooltip";
import OverflowText from "@/components/Experiment/TabbedPage/OverflowText";
import VariationLabel from "@/ui/VariationLabel";
import { Select, SelectItem } from "@/ui/Select";
import { analysisUpdate } from "@/services/snapshots";

export interface BaselineChooserColumnLabelProps {
  variations: Variation[] | ExperimentReportVariation[];
  baselineRow: number;
  setBaselineRow?: (baselineRow: number) => void;
  snapshot?: ExperimentSnapshotInterface;
  analysis?: ExperimentSnapshotAnalysis;
  setAnalysisSettings?: (
    settings: ExperimentSnapshotAnalysisSettings | null,
  ) => void;
  mutate?: () => Promise<unknown>;
  dropdownEnabled?: boolean;
  isHoldout?: boolean;
  labelMaxWidth?: number;
  // A full-width select instead of a column label. Inside a popover it needs
  // that popover's element, or picking an option dismisses the popover.
  asSelect?: boolean;
  selectContainer?: HTMLElement | null;
}

export function useBaselineChange({
  baselineRow,
  setBaselineRow,
  snapshot,
  analysis,
  setAnalysisSettings,
  mutate,
}: Pick<
  BaselineChooserColumnLabelProps,
  | "baselineRow"
  | "setBaselineRow"
  | "snapshot"
  | "analysis"
  | "setAnalysisSettings"
  | "mutate"
>) {
  const { apiCall } = useAuth();
  const [postLoading, setPostLoading] = useState(false);
  const [desiredBaselineRow, setDesiredBaselineRow] = useState(baselineRow);

  const triggerAnalysisUpdate = useCallback(analysisUpdate, [
    analysis,
    snapshot,
    apiCall,
  ]);

  useEffect(() => {
    setDesiredBaselineRow(baselineRow);
  }, [baselineRow]);

  const handleBaselineChange = useCallback(
    async (variationIndex: number) => {
      if (!setBaselineRow) return;

      setDesiredBaselineRow(variationIndex);
      if (!snapshot) {
        setBaselineRow(variationIndex);
        return;
      }
      if (!analysis || !setAnalysisSettings || !mutate) return;

      try {
        const newSettings: ExperimentSnapshotAnalysisSettings = {
          ...analysis.settings,
          baselineVariationIndex: variationIndex,
        };
        const analysisExists = getSnapshotAnalysis(snapshot, newSettings);
        const status = await triggerAnalysisUpdate(
          newSettings,
          analysis,
          snapshot,
          apiCall,
          setPostLoading,
        );
        if (status === "success") {
          track("Experiment Analysis: switch baseline", {
            baseline: variationIndex,
          });
          // NB: await to ensure new analysis is available before we attempt to get it
          if (!analysisExists) await mutate();
          setAnalysisSettings(newSettings);
          setBaselineRow(variationIndex);
        } else if (status === "fail") {
          setDesiredBaselineRow(baselineRow);
          mutate();
        }
      } finally {
        setPostLoading(false);
      }
    },
    [
      snapshot,
      analysis,
      triggerAnalysisUpdate,
      apiCall,
      setPostLoading,
      setBaselineRow,
      setAnalysisSettings,
      mutate,
      baselineRow,
    ],
  );

  return { handleBaselineChange, postLoading, desiredBaselineRow };
}

export default function BaselineChooserColumnLabel({
  variations,
  baselineRow,
  setBaselineRow,
  snapshot,
  analysis,
  setAnalysisSettings,
  mutate,
  dropdownEnabled,
  isHoldout = false,
  labelMaxWidth = 75,
  asSelect = false,
  selectContainer,
}: BaselineChooserColumnLabelProps) {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const { handleBaselineChange, postLoading, desiredBaselineRow } =
    useBaselineChange({
      baselineRow,
      setBaselineRow,
      snapshot,
      analysis,
      setAnalysisSettings,
      mutate,
    });

  const indexedVariations = variations.map<VariationWithIndex>((v, i) => ({
    ...v,
    index: i,
  }));
  const baselineVariation =
    indexedVariations.find((v) => v.index === desiredBaselineRow) ??
    indexedVariations[0];

  if (asSelect) {
    return (
      <Select
        aria-label={isHoldout ? "Holdout" : "Baseline"}
        value={String(baselineVariation.index)}
        setValue={(v) => handleBaselineChange(Number(v))}
        disabled={!dropdownEnabled || !setBaselineRow || postLoading}
        container={selectContainer}
      >
        {indexedVariations.map((variation) => (
          <SelectItem key={variation.id} value={String(variation.index)}>
            <VariationLabel
              number={variation.index}
              name={
                variation.index === 0
                  ? `${variation.name} (Default)`
                  : variation.name
              }
              maxWidth="400px"
              disableTooltip
            />
          </SelectItem>
        ))}
      </Select>
    );
  }

  const renderMenuItems = () => {
    return indexedVariations.map((variation) => {
      return (
        <DropdownMenuItem
          key={variation.id}
          className="multiline-item"
          onClick={async () => {
            handleBaselineChange(variation.index);
            setDropdownOpen(false);
          }}
        >
          <VariationLabel
            number={variation.index}
            name={variation.name}
            maxWidth="200px"
          />
        </DropdownMenuItem>
      );
    });
  };

  const trigger = (
    <Tooltip
      usePortal={true}
      innerClassName={"text-left"}
      tipPosition="top"
      shouldDisplay={!dropdownOpen}
      body={
        <div style={{ lineHeight: 1.5 }}>
          {isHoldout
            ? "The holdout variation that all variations are compared against."
            : "The baseline that all variations are compared against."}
          <Box mt="1" style={{ marginBottom: 2 }}>
            <VariationLabel
              number={baselineRow}
              name={baselineVariation.name}
              size="md"
              disableTooltip
            />
          </Box>
        </div>
      }
    >
      {/* One flex level only: a nested one shrink-wraps the label, so the
          `100%` in its max-width resolves to its own width, not the cell's. */}
      <Flex align="center">
        {isHoldout ? (
          <OverflowText
            maxWidth={labelMaxWidth}
            style={{ color: "var(--color-text-mid)", fontSize: "12px" }}
          >
            Holdout
          </OverflowText>
        ) : (
          <Box
            style={{
              maxWidth: `min(${labelMaxWidth + 20}px, 100%)`,
              minWidth: 0,
              marginLeft: -4,
            }}
          >
            <VariationLabel
              number={baselineVariation.index}
              name={baselineVariation.name}
              size="sm"
              disableTooltip
              fadeOverflow
            />
          </Box>
        )}
        {dropdownEnabled && setBaselineRow && (
          <Flex align="center" gap="1">
            <PiCaretDownFill style={{ fontSize: "12px" }} />
            {postLoading && (
              <LoadingSpinner style={{ width: "12px", height: "12px" }} />
            )}
          </Flex>
        )}
      </Flex>
    </Tooltip>
  );

  if (!dropdownEnabled || !setBaselineRow) {
    return trigger;
  }

  return (
    <DropdownMenu
      trigger={<div>{trigger}</div>}
      open={dropdownOpen}
      onOpenChange={setDropdownOpen}
      menuPlacement="start"
      variant="soft"
    >
      <DropdownMenuGroup>
        <DropdownMenuLabel
          textSize="sm"
          textStyle={{ textTransform: "uppercase", fontWeight: 600 }}
        >
          Baseline
        </DropdownMenuLabel>
        {renderMenuItems()}
      </DropdownMenuGroup>
    </DropdownMenu>
  );
}

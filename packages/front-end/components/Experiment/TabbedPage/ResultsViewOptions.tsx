import { useState } from "react";
import { Box } from "@radix-ui/themes";
import { ExperimentReportVariation } from "shared/types/report";
import { DifferenceType } from "shared/types/stats";
import BaselineChooserColumnLabel from "@/components/Experiment/BaselineChooserColumnLabel";
import {
  differenceTypeMap,
  useDifferenceTypeChange,
} from "@/components/Experiment/DifferenceTypeChooserChangeColumnLabel";
import { useSnapshot } from "@/components/Experiment/SnapshotProvider";
import track from "@/services/track";
import Heading from "@/ui/Heading";
import LabelWithHelp from "@/ui/LabelWithHelp";
import { Select, SelectItem } from "@/ui/Select";
import Switch from "@/ui/Switch";

export default function ResultsViewOptions({
  variations,
  baselineRow,
  setBaselineRow,
  differenceType,
  setDifferenceType,
  showValue,
  setShowValue,
}: {
  variations: ExperimentReportVariation[];
  baselineRow: number;
  setBaselineRow?: (baselineRow: number) => void;
  differenceType: DifferenceType;
  setDifferenceType?: (differenceType: DifferenceType) => void;
  showValue: boolean;
  setShowValue?: (show: boolean) => void;
}) {
  const { snapshot, analysis, setAnalysisSettings, mutate, phase } =
    useSnapshot();
  // The selects need the popover's element, or picking an option dismisses it.
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const isDateCohort = snapshot?.dimension?.startsWith("pre:date") ?? false;
  const { handleChangeDifferenceType, postLoading, desiredDifferenceType } =
    useDifferenceTypeChange({
      differenceType,
      setDifferenceType,
      snapshot,
      phase,
      analysis,
      setAnalysisSettings,
      mutate: () => mutate({ inPlace: true }),
    });

  return (
    // Stacked above the filters, which the open selects drop down over.
    <Box ref={setContainer} mb="4" position="relative" style={{ zIndex: 1 }}>
      {setShowValue && !isDateCohort ? (
        <Box mb="4">
          <Heading as="h4" size="xs" mb="2">
            Display
          </Heading>
          <Switch
            label="Show value"
            description="Adds each variation's value, the baseline's included."
            value={showValue}
            onChange={(show) => {
              track("Experiment Results: toggle show values", {
                showValue: show,
              });
              setShowValue(show);
            }}
          />
        </Box>
      ) : null}
      {setBaselineRow ? (
        <Box mb="4">
          <Heading as="h4" size="xs" mb="2">
            <LabelWithHelp
              label="Baseline"
              help="The baseline that all variations are compared against."
            />
          </Heading>
          <BaselineChooserColumnLabel
            variations={variations}
            baselineRow={baselineRow}
            setBaselineRow={setBaselineRow}
            snapshot={snapshot}
            analysis={analysis}
            setAnalysisSettings={setAnalysisSettings}
            mutate={() => mutate({ inPlace: true })}
            dropdownEnabled={snapshot?.dimension !== "pre:date"}
            asSelect
            selectContainer={container}
          />
        </Box>
      ) : null}
      {setDifferenceType ? (
        <Box>
          <Heading as="h4" size="xs" mb="2">
            <LabelWithHelp
              label="Difference type"
              help="How each variation's change from the baseline is measured."
            />
          </Heading>
          <Select
            aria-label="Difference type"
            value={desiredDifferenceType}
            setValue={(v) => handleChangeDifferenceType(v as DifferenceType)}
            disabled={postLoading}
            container={container}
          >
            {[...differenceTypeMap.entries()].map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {value === "relative" ? `${label} (Default)` : label}
              </SelectItem>
            ))}
          </Select>
        </Box>
      ) : null}
    </Box>
  );
}

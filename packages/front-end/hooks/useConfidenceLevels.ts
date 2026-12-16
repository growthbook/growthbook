import { useMemo } from "react";
import { getScopedSettings } from "shared/settings";
import { DEFAULT_CONFIDENCE_LEVEL } from "shared/constants";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";

export default function useConfidenceLevels(projectId: string | undefined) {
  const { organization } = useUser();
  const { getProjectById } = useDefinitions();
  const project =
    projectId && projectId.length > 0
      ? (getProjectById(projectId) ?? undefined)
      : undefined;
  const { settings } = getScopedSettings({ organization, project });
  const ciUpper = settings.confidenceLevel.value || DEFAULT_CONFIDENCE_LEVEL;
  return useMemo(() => computeConfidenceLevelsFromCiUpper(ciUpper), [ciUpper]);
}

export function computeConfidenceLevelsFromCiUpper(ciUpper: number) {
  return {
    ciUpper,
    ciLower: 1 - ciUpper,
    // toFixed(4) keeps thresholds like 97.5% from rounding to 98%.
    ciUpperDisplay: Number((ciUpper * 100).toFixed(4)) + "%",
    ciLowerDisplay: Number(((1 - ciUpper) * 100).toFixed(4)) + "%",
  };
}

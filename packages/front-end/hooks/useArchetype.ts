import { ArchetypeInterface } from "shared/types/archetype";
import { FeatureInterface, FeatureTestResult } from "shared/types/feature";
import useApi from "./useApi";

export const useArchetype = ({
  feature,
  version,
  project,
  remoteGroupIds = null,
}: {
  feature: FeatureInterface;
  version: number;
  project?: string;
  // The remote groups the simulated users are in; null leaves them unset
  remoteGroupIds?: string[] | null;
}) =>
  useApi<{
    status: number;
    archetype: ArchetypeInterface[];
    featureResults: Record<string, FeatureTestResult[]>;
  }>(
    `/archetype/eval/${feature.id}/${version}?project=${project ?? ""}${
      remoteGroupIds
        ? `&remoteGroupIds=${encodeURIComponent(remoteGroupIds.join(","))}`
        : ""
    }`,
  );

export const parseFeatureResult = (
  tr: FeatureTestResult,
): {
  matchedRule: string;
  matchedRuleName: string;
  brief: string;
  debugLog: string[];
} => {
  let matchedRule;
  const debugLog: string[] = [];
  if (tr?.result?.ruleId && tr?.featureDefinition?.rules) {
    matchedRule = tr.featureDefinition.rules.find(
      (r) => r.id === tr?.result?.ruleId,
    );
  }
  let matchedRuleName = "";
  let brief = "";
  if (tr?.inHoldout) {
    matchedRuleName = "Holdout";
    brief = "In holdout";
  } else if (tr?.result?.source === "prerequisite") {
    matchedRuleName = "None - Blocked by a prerequisite";
    brief = "Blocked by prerequisite";
  } else if (tr?.result?.source === "cyclicPrerequisite") {
    matchedRuleName = "None - Prerequisites form a cycle";
    brief = "Cyclic prerequisite";
  } else if (tr?.result?.source === "experiment") {
    const expName =
      tr.result?.experimentResult?.name || tr?.result?.experiment?.key || null;
    matchedRuleName = "Experiment" + (expName ? " (" + expName + ")" : "");
    brief = "In experiment";
  } else if (tr?.result?.source === "force") {
    matchedRuleName = "Forced";
    brief = "Force";
    if (matchedRule && matchedRule?.coverage) {
      matchedRuleName = "Rollout (" + matchedRule?.coverage * 100 + "%)";
      brief = "Rollout";
    }
  } else if (tr?.result?.source === "defaultValue") {
    matchedRuleName = "None - Returned Default Value";
    brief = "Default";
  }
  if (tr?.log) {
    tr.log.forEach((log) => {
      const reason = log[0];
      if (reason === "Skip rule because of condition") {
        debugLog.push(`Skipped because user did not match the rule conditions`);
      } else if (reason === "Skip rule because user not included in rollout") {
        debugLog.push(
          `Skipped rule because the user is not included in rollout`,
        );
      } else if (
        reason === "Skip invalid rule" &&
        log[1]?.rule?.parentConditions?.some((p: { gate?: boolean }) => p.gate)
      ) {
        debugLog.push(`Prerequisite passed`);
      } else if (reason === "Feature blocked by prerequisite") {
        debugLog.push(`Blocked because a prerequisite did not pass`);
      } else if (reason === "Skip rule because prerequisite evaluation fails") {
        const isHoldoutRule = log[1]?.rule?.parentConditions?.some(
          (p: { id: string }) => p.id.startsWith("$holdout:"),
        );
        debugLog.push(
          isHoldoutRule
            ? `Skipped holdout because the user is not in it`
            : `Skipped rule because a prerequisite did not pass`,
        );
      } else if (reason === "In experiment") {
        debugLog.push(`Included user in experiment rule`);
      } else if (reason === "Use default value") {
        debugLog.push(
          `No rules matched, using default value (${JSON.stringify(
            tr?.defaultValue,
          )})`,
        );
      } else {
        debugLog.push(`${log[0]}`);
      }
    });
  }
  return { matchedRule, matchedRuleName, brief, debugLog };
};

import { ArchetypeInterface } from "shared/types/archetype";
import { FeatureInterface, FeatureTestResult } from "shared/types/feature";
import { Fragment, ReactNode } from "react";
import Text from "@/ui/Text";
import useApi from "./useApi";

export const SIMULATION_DEBOUNCE_MS = 300;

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

function FeatureIds({ ids }: { ids: string[] }) {
  return (
    <>
      {ids.map((id, i) => (
        <Fragment key={id}>
          {i > 0 && ", "}
          <Text mono size="inherit" overflowWrap="anywhere">
            {id}
          </Text>
        </Fragment>
      ))}
    </>
  );
}

export const parseFeatureResult = (
  tr: FeatureTestResult,
): {
  matchedRule: string;
  matchedRuleName: string;
  brief: string;
  debugLog: ReactNode[];
} => {
  let matchedRule;
  const debugLog: ReactNode[] = [];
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
      const parents: { id: string; gate?: boolean }[] =
        log[1]?.rule?.parentConditions ?? [];
      const parentIds = <FeatureIds ids={parents.map((p) => p.id)} />;
      if (reason === "Skip rule because of condition") {
        debugLog.push(`Skipped because user did not match the rule conditions`);
      } else if (reason === "Skip rule because user not included in rollout") {
        debugLog.push(
          `Skipped rule because the user is not included in rollout`,
        );
      } else if (
        reason === "Skip invalid rule" &&
        parents.some((p) => p.gate)
      ) {
        debugLog.push(<>Prerequisite {parentIds} passed</>);
      } else if (reason === "Feature blocked by prerequisite") {
        debugLog.push(
          <>Blocked because prerequisite {parentIds} did not pass</>,
        );
      } else if (reason === "Skip rule because prerequisite evaluation fails") {
        const isHoldoutRule = parents.some((p) => p.id.startsWith("$holdout:"));
        debugLog.push(
          isHoldoutRule ? (
            "Skipped holdout because the user is not in it"
          ) : parents.length > 1 ? (
            <>
              Skipped rule because not all of its prerequisites passed:{" "}
              {parentIds}
            </>
          ) : (
            <>Skipped rule because prerequisite {parentIds} did not pass</>
          ),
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

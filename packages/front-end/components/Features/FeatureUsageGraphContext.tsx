import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { FeatureInterface } from "shared/types/feature";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import {
  CONFIG_REF_PATTERN,
  CONSTANT_REF_PATTERN,
  DEFAULT_FEATURE_USAGE_LIVE_REFRESH,
  FeatureUsageLiveRefresh,
  FeatureUsageRange,
  featureUsageRanges,
  FeatureUsageGraphResult,
  FeatureUsageResultRow,
} from "shared/validators";
import {
  featureUsageQueryReturnsColumn,
  getActiveFeatureUsageQuery,
  getFeatureBaseConfigKey,
  sdkValueResolver,
  isManagedWarehouseAwaitingProvisioning,
  stemRuleId,
} from "shared/util";
import {
  buildConstantValueMap,
  resolveConstantRefs,
} from "shared/sdk-versioning";
import useApi from "@/hooks/useApi";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import usePageAttention from "@/hooks/usePageAttention";
import { useUser } from "@/services/UserContext";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";
import { ResolvableInput } from "@/services/configBackedValue";
import { sdkValueText } from "@/services/environmentStatus";
import { withViewTransition } from "@/services/viewTransition";
import useFeatureUsageSource from "./useFeatureUsageSource";
// The util imports this file's helpers too; both only call each other inside
// functions, so the cycle is safe
import {
  COLLAPSED_SERIES,
  getSeries,
  mergeEquivalentJsonValues,
} from "./featureUsageGraphUtil";

export type ChartType = "bar" | "area" | "line";

/** What the evaluations are stacked by. */
export type Breakdown = "value" | "source" | "rule";

export type FeatureUsageResponse = {
  result: FeatureUsageGraphResult | null;
  error?: string;
  liveRefresh: FeatureUsageLiveRefresh;
};

/** The rule ID the SDK sends when the default value is served. */
export const DEFAULT_RULE_ID = "$default";
/** The key for a holdout's evaluations, whose rule ID is a hash of the flag and holdout. */
export const HOLDOUT_RULE_ID = "$holdout";
// The prefix the SDK payload gives a holdout's rule ID
const HOLDOUT_RULE_PREFIX = "holdout_";

// Value sources the SDKs send, as the rule list names them
const SOURCE_LABELS: Record<string, string> = {
  defaultValue: "Default value",
  force: "Force",
  rollout: "Rollout",
  experiment: "Experiment",
  override: "Override",
  prerequisite: "Prerequisite",
  cyclicPrerequisite: "Cyclic prerequisite",
  unknownFeature: "Unknown feature",
};

export function getSourceLabel(source: string) {
  return SOURCE_LABELS[source] ?? (source || "Unknown");
}

/** Keyed by the rule ID the SDK sends, without an environment suffix. */
export function getRuleLabels(
  revision: Pick<FeatureRevisionInterface, "rules"> | undefined,
  hasHoldout: boolean,
): Map<string, string> {
  const labels = new Map<string, string>([[DEFAULT_RULE_ID, "Default value"]]);
  if (hasHoldout) labels.set(HOLDOUT_RULE_ID, "Holdout");
  const rules = Array.isArray(revision?.rules) ? revision.rules : [];
  // A holdout takes rule slot #1, as in Rule.tsx. The revision only carries a
  // holdout it changed, so the feature says whether there is one.
  const offset = hasHoldout ? 2 : 1;
  rules.forEach((rule, i) => {
    if (!rule.id) return;
    const stem = stemRuleId(rule.id);
    if (!labels.has(stem)) {
      labels.set(stem, rule.description?.trim() || `Rule #${i + offset}`);
    }
  });
  return labels;
}

/** A rule's number as its card shows it, and whether it has a description. */
export type RuleNumber = { number: number; described: boolean };
/** Rule numbers keyed like getRuleLabels. */
export type RuleNumbers = Map<string, RuleNumber>;

export function getRuleNumbers(
  revision: Pick<FeatureRevisionInterface, "rules"> | undefined,
  hasHoldout: boolean,
): RuleNumbers {
  const numbers: RuleNumbers = new Map();
  if (hasHoldout) numbers.set(HOLDOUT_RULE_ID, { number: 1, described: true });
  const rules = Array.isArray(revision?.rules) ? revision.rules : [];
  const offset = hasHoldout ? 2 : 1;
  rules.forEach((rule, i) => {
    if (!rule.id) return;
    const stem = stemRuleId(rule.id);
    if (!numbers.has(stem)) {
      numbers.set(stem, {
        number: i + offset,
        described: !!rule.description?.trim(),
      });
    }
  });
  return numbers;
}

/** The key a row is stacked under for a breakdown. */
export function getBreakdownKey(
  row: FeatureUsageResultRow,
  breakdown: Breakdown,
): string {
  if (breakdown === "source") return row.source ?? "";
  if (breakdown === "rule") {
    // Some SDKs (Java) send no rule ID when the default value is served
    if (!row.ruleId && row.source === "defaultValue") return DEFAULT_RULE_ID;
    const stem = stemRuleId(row.ruleId ?? "");
    return stem.startsWith(HOLDOUT_RULE_PREFIX) ? HOLDOUT_RULE_ID : stem;
  }
  return row.value;
}

function useFeatureUsageGraphState(
  feature: Pick<
    FeatureInterface,
    "id" | "project" | "valueType" | "holdout" | "defaultValue" | "baseConfig"
  >,
  revision: Pick<FeatureRevisionInterface, "rules"> | undefined,
) {
  const source = useFeatureUsageSource(feature);
  const { datasource, environments } = source;
  const [pickedRange, setRange] = useLocalStorage<FeatureUsageRange>(
    "evaluations-graph-range",
    "30d",
  );
  const [chartType, setChartType] = useLocalStorage<ChartType>(
    "evaluations-graph-chart-type",
    "bar",
  );
  // Minimized, the graph shows as a small chart in the Environments header
  const [open, setOpen] = useLocalStorage("evaluations-graph-open", true);
  const focusAfterSwitch = useRef(false);
  // The clicked button goes away, so focus moves to the one replacing it
  const switchOpen = useCallback(
    (next: boolean) => {
      focusAfterSwitch.current = true;
      withViewTransition(() => setOpen(next));
    },
    [setOpen],
  );
  const takeSwitchFocus = useCallback(() => {
    const take = focusAfterSwitch.current;
    focusAfterSwitch.current = false;
    return take;
  }, []);

  const activeQuery = datasource
    ? getActiveFeatureUsageQuery(datasource.settings?.queries?.featureUsage)
    : undefined;
  // The past hour is only offered when the query has live refresh on
  const ranges = featureUsageRanges.filter(
    (r) => r !== "1h" || !!activeQuery?.liveRefresh,
  );
  const range = ranges.includes(pickedRange) ? pickedRange : "30d";
  const attention = usePageAttention();
  const [pickedBreakdown, setBreakdown] = useState<Breakdown | null>(null);
  // Whether every series is shown, or the top few and Other
  const [showAllSeries, setShowAllSeries] = useState(false);
  const breakdowns: Breakdown[] = useMemo(
    () => [
      "value",
      ...(activeQuery && featureUsageQueryReturnsColumn(activeQuery, "source")
        ? (["source"] as const)
        : []),
      ...(activeQuery && featureUsageQueryReturnsColumn(activeQuery, "rule_id")
        ? (["rule"] as const)
        : []),
    ],
    [activeQuery],
  );

  const unavailable = datasource
    ? isManagedWarehouseAwaitingProvisioning(datasource)
    : false;
  const path = useMemo(() => {
    if (!datasource) return "";
    const params = new URLSearchParams({
      datasourceId: datasource.id,
      range,
      environments: [...environments].sort().join(","),
    });
    return `/feature/${feature.id}/evaluations?${params.toString()}`;
  }, [feature.id, datasource, range, environments]);

  const { data: response, error } = useApi<FeatureUsageResponse>(path, {
    shouldRun: () => !!datasource && !unavailable,
    // The live range polls at the server's intervals, which also set how long
    // the server reuses a live result: sooner when there are evaluations,
    // slower when no one has touched the page for a minute, and not at all
    // when the tab is hidden or an interval is 0. SWR also refetches when the
    // window regains focus.
    refreshInterval: (latest) => {
      if (range !== "1h" || attention === "away") return 0;
      const intervals =
        latest?.liveRefresh ?? DEFAULT_FEATURE_USAGE_LIVE_REFRESH;
      const active = latest?.result?.rows.length
        ? intervals.withData
        : intervals.withoutData;
      if (!active) return 0;
      if (attention === "idle") {
        return intervals.unfocused ? Math.max(active, intervals.unfocused) : 0;
      }
      return active;
    },
  });

  const data = useMemo(
    () =>
      feature.valueType === "json" && response?.result
        ? {
            ...response,
            result: {
              ...response.result,
              rows: mergeEquivalentJsonValues(response.result.rows),
            },
          }
        : response,
    [response, feature.valueType],
  );

  // SDKs log values with Config and Constant references resolved
  const refs = useMemo(() => {
    const keys = (pattern: string) =>
      [...feature.defaultValue.matchAll(new RegExp(pattern, "g"))].map(
        (m) => m[1],
      );
    const baseConfig = getFeatureBaseConfigKey(feature);
    const list = (k: string[]) => [...new Set(k)].sort().join(",");
    return {
      constants: list(keys(CONSTANT_REF_PATTERN)),
      configs: list([
        ...keys(CONFIG_REF_PATTERN),
        ...(baseConfig ? [baseConfig] : []),
      ]),
    };
  }, [feature]);
  const hasRefs = !!(refs.constants || refs.configs);
  const { data: resolvables } = useApi<{ constants: ResolvableInput[] }>(
    `/constants-resolvables?project=${feature.project || ""}&constants=${
      refs.constants
    }&configs=${refs.configs}`,
    { shouldRun: () => hasRefs },
  );
  const defaultValue = useMemo(() => {
    if (!hasRefs) return feature.defaultValue;
    const inputs = resolvables?.constants;
    if (!inputs) return undefined;
    // Environments' overrides can differ, so several use the base values
    const environment = environments.length === 1 ? environments[0] : undefined;
    const map = buildConstantValueMap(inputs, environment ?? "");
    const { serve } = sdkValueResolver({
      valueType: feature.valueType,
      baseConfig: feature.baseConfig,
      defaultValue: feature.defaultValue,
      resolveRefs: (v) =>
        resolveConstantRefs(
          v,
          map,
          undefined,
          undefined,
          feature.project || "",
          environment,
        ),
    });
    return sdkValueText(feature.valueType, serve(feature.defaultValue));
  }, [hasRefs, resolvables, environments, feature]);

  const ruleLabels = useMemo(
    () => getRuleLabels(revision, !!feature.holdout),
    [revision, feature.holdout],
  );
  const ruleNumbers = useMemo(
    () => getRuleNumbers(revision, !!feature.holdout),
    [revision, feature.holdout],
  );

  // Booleans by value. JSON by rule, to show which rules were hit, unless no
  // evaluations came from the flag's current rules. Other types by value
  // source, like the old usage graph, since they have too many values to read
  // as a stack.
  // Decided from the first result, so later ranges and environments don't
  // switch the breakdown under the user
  const [firstHitsCurrentRules, setFirstHitsCurrentRules] = useState<
    boolean | null
  >(null);
  if (firstHitsCurrentRules === null && data?.result) {
    setFirstHitsCurrentRules(
      // The default value is logged even by SDKs that send no rule IDs
      data.result.rows.some((r) => {
        const key = getBreakdownKey(r, "rule");
        return key !== DEFAULT_RULE_ID && ruleLabels.has(key);
      }),
    );
  }
  const hitsCurrentRules = firstHitsCurrentRules ?? true;
  // JSON values are too long to tell apart in a legend; other values are short
  const defaultBreakdown: Breakdown =
    feature.valueType === "json" &&
    breakdowns.includes("rule") &&
    hitsCurrentRules
      ? "rule"
      : "value";
  const breakdown =
    pickedBreakdown && breakdowns.includes(pickedBreakdown)
      ? pickedBreakdown
      : defaultBreakdown;

  // Each value's color, label and grouping in the Evaluations graph's value
  // breakdown
  const result = data?.result ?? null;
  // Colors are resolved when the series are built, so a theme change rebuilds
  const { theme } = useAppearanceUITheme();
  const valueSeries = useMemo(
    () =>
      result
        ? getSeries(
            result.rows,
            result.bucket,
            "value",
            ruleLabels,
            feature.valueType,
            {
              defaultValue,
              maxSeries: showAllSeries ? Infinity : COLLAPSED_SERIES,
            },
          )
        : null,
    // theme: colors are resolved when the series are built
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [result, ruleLabels, feature.valueType, defaultValue, showAllSeries, theme],
  );
  // Every value with its own color, for the rules' charts: they don't group
  // values or follow the graph's expanded legend. The top values get the same
  // colors as in the graph, since both take the palette in order.
  const ruleValueSeries = useMemo(
    () =>
      result
        ? getSeries(
            result.rows,
            result.bucket,
            "value",
            ruleLabels,
            feature.valueType,
            { defaultValue, maxSeries: Infinity },
          )
        : null,
    // theme: colors are resolved when the series are built
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [result, ruleLabels, feature.valueType, defaultValue, theme],
  );

  return {
    featureId: feature.id,
    valueType: feature.valueType,
    defaultValue,
    source,
    ranges,
    range,
    setRange,
    chartType,
    setChartType,
    open,
    switchOpen,
    takeSwitchFocus,
    showAllSeries,
    setShowAllSeries,
    breakdowns,
    breakdown,
    setBreakdown,
    canBreakDownByRule: breakdowns.includes("rule"),
    ruleLabels,
    ruleNumbers,
    valueSeries,
    ruleValueSeries,
    unavailable,
    data,
    error,
  };
}

export type FeatureUsageGraphState = ReturnType<
  typeof useFeatureUsageGraphState
>;

const FeatureUsageGraphContext = createContext<FeatureUsageGraphState | null>(
  null,
);

export function FeatureUsageGraphProvider({
  feature,
  revision,
  children,
}: {
  feature: Pick<
    FeatureInterface,
    "id" | "project" | "valueType" | "holdout" | "defaultValue" | "baseConfig"
  >;
  revision?: Pick<FeatureRevisionInterface, "rules">;
  children: ReactNode;
}) {
  const { featureDiagnostics } = useUser();
  // Without Feature Diagnostics, the graphs read no state and render nothing
  if (!featureDiagnostics?.enabled) return <>{children}</>;
  return (
    <EnabledFeatureUsageGraphProvider feature={feature} revision={revision}>
      {children}
    </EnabledFeatureUsageGraphProvider>
  );
}

function EnabledFeatureUsageGraphProvider({
  feature,
  revision,
  children,
}: {
  feature: Pick<
    FeatureInterface,
    "id" | "project" | "valueType" | "holdout" | "defaultValue" | "baseConfig"
  >;
  revision?: Pick<FeatureRevisionInterface, "rules">;
  children: ReactNode;
}) {
  const state = useFeatureUsageGraphState(feature, revision);
  return (
    <FeatureUsageGraphContext.Provider value={state}>
      {children}
    </FeatureUsageGraphContext.Provider>
  );
}

export function useFeatureUsageGraph(): FeatureUsageGraphState | null {
  return useContext(FeatureUsageGraphContext);
}

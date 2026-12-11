import { ComponentType } from "react";
import { Flex } from "@radix-ui/themes";
import clsx from "clsx";
import {
  PiArrowLineUp,
  PiCalendarCheck,
  PiCalendarDots,
  PiChartBarHorizontal,
  PiDivideBold,
  PiFingerprint,
  PiFunnel,
  PiHash,
  PiIntersect,
  PiPercent,
  PiRepeat,
  PiSigma,
  PiTarget,
} from "react-icons/pi";
import { CommercialFeature } from "shared/enterprise";
import { FactMetricType } from "shared/types/fact-table";
import { Select, SelectGroup, SelectItem, SelectLabel } from "@/ui/Select";
import PaidFeatureBadge from "@/components/GetStarted/PaidFeatureBadge";
import { FormMetricType } from "@/components/FactTables/MetricEditor/metricFormTranslation";
import styles from "./MetricTypeSelect.module.scss";

export const TYPE_LABELS: Record<FormMetricType, string> = {
  proportion: "Proportion",
  threshold: "Threshold",
  retention: "Retention",
  compound: "Compound",
  funnel: "Funnel",
  rowCount: "Count",
  colSum: "Sum",
  colMax: "Max",
  countDist: "Count distinct",
  activeDays: "Active days",
  ratio: "Ratio",
  quantile: "Percentile",
  dailyParticipation: "Daily participation",
};

export const TYPE_DESCRIPTIONS: Record<FormMetricType, string> = {
  proportion:
    "Percent of units that did something at least once, e.g. signed up.",
  threshold:
    "Percent of units that crossed a threshold, e.g. placed 3+ orders.",
  retention:
    "Percent of units active again after a set time, e.g. week 2 retention.",
  compound:
    "Percent of units that did multiple actions in any order, e.g. viewed pricing and subscribed.",
  funnel:
    "Percent of units that completed steps in order, e.g. cart → checkout → purchase.",
  rowCount: "Average number of events per unit, e.g. orders per user.",
  colSum: "Average total value per unit, e.g. revenue per user.",
  colMax: "Average of each unit's highest value, e.g. top score per player.",
  countDist: "Average number of unique values per unit, e.g. products viewed.",
  activeDays: "Average number of days each unit was active.",
  ratio: "One metric divided by another, e.g. revenue per order.",
  quantile: "A percentile of all values, e.g. median order value.",
  dailyParticipation: "Share of days since exposure that each unit was active.",
};

const GROUPS: { label: string; types: readonly FormMetricType[] }[] = [
  {
    label: "Conversion rate",
    types: ["proportion", "threshold", "retention", "compound", "funnel"],
  },
  {
    label: "Average per unit",
    types: ["rowCount", "colSum", "colMax", "countDist", "activeDays"],
  },
  { label: "Advanced", types: ["ratio", "quantile", "dailyParticipation"] },
];

const TYPE_ICONS = {
  proportion: PiPercent,
  threshold: PiTarget,
  retention: PiRepeat,
  compound: PiIntersect,
  funnel: PiFunnel,
  rowCount: PiHash,
  colSum: PiSigma,
  colMax: PiArrowLineUp,
  countDist: PiFingerprint,
  activeDays: PiCalendarDots,
  ratio: PiDivideBold,
  quantile: PiChartBarHorizontal,
  dailyParticipation: PiCalendarCheck,
} satisfies Record<FormMetricType, typeof PiPercent>;
// The type's icon on its tile; small beside a read-only value.
export function MetricTypeIcon({
  type,
  small = false,
}: {
  type: FormMetricType;
  small?: boolean;
}) {
  return (
    <TypeIcon Icon={TYPE_ICONS[type]} ratio={type === "ratio"} small={small} />
  );
}

function TypeIcon({
  Icon,
  ratio,
  small = false,
}: {
  Icon: ComponentType<{ size?: number }>;
  ratio: boolean;
  small?: boolean;
}) {
  // The divide sign's dots are too small to read at the others' size.
  const size = (small ? 14 : 20) + (ratio ? (small ? 3 : 4) : 0);
  return (
    <span
      className={clsx(styles.icon, small && styles.small)}
      aria-hidden="true"
    >
      <Icon size={size} />
    </span>
  );
}

type Gate = { kind: "commercial" } | { kind: "datasource"; suffix: string };

const PREMIUM_FEATURES: Partial<Record<FormMetricType, CommercialFeature>> = {
  retention: "retention-metrics",
  compound: "compound-metrics",
  funnel: "funnel-metrics",
  quantile: "quantile-metrics",
};

export default function MetricTypeSelect({
  id,
  value,
  onChange,
  hasRetentionMetrics,
  hasFunnelMetrics,
  hasCompoundMetrics,
  hasQuantileMetrics,
  quantileAvailableForDatasource,
}: {
  id?: string;
  value: FormMetricType;
  onChange: (type: FormMetricType) => void;
  hasRetentionMetrics: boolean;
  hasFunnelMetrics: boolean;
  hasCompoundMetrics: boolean;
  hasQuantileMetrics: boolean;
  quantileAvailableForDatasource: boolean;
}) {
  // Quantile can be disabled for two different reasons - a commercial gate
  // or a datasource that can't run it - and they need different treatment:
  // "premium" copy/upsell is factually wrong (and points at the wrong fix)
  // for a customer who already has the feature but is on the wrong warehouse.
  const gate: Partial<Record<FormMetricType, Gate>> = {
    retention: !hasRetentionMetrics ? { kind: "commercial" } : undefined,
    funnel: !hasFunnelMetrics ? { kind: "commercial" } : undefined,
    compound: !hasCompoundMetrics ? { kind: "commercial" } : undefined,
    quantile: !hasQuantileMetrics
      ? { kind: "commercial" }
      : !quantileAvailableForDatasource
        ? {
            kind: "datasource",
            suffix: " (not available for this Data Source)",
          }
        : undefined,
  };

  return (
    <GroupedTypeSelect
      id={id}
      value={value}
      onChange={onChange}
      groups={GROUPS}
      option={(type) => ({
        label: TYPE_LABELS[type],
        description: TYPE_DESCRIPTIONS[type],
        icon: <MetricTypeIcon type={type} />,
        premium: PREMIUM_FEATURES[type],
        gate: gate[type],
      })}
    />
  );
}

type TypeOption = {
  label: string;
  description: string;
  icon: JSX.Element;
  premium?: CommercialFeature;
  gate?: Gate;
};

// A grouped menu of metric types, each with its icon and a line of description.
function GroupedTypeSelect<T extends string>({
  id,
  value,
  onChange,
  groups,
  option,
}: {
  id?: string;
  value: string;
  onChange: (type: T) => void;
  groups: { label: string; types: readonly T[] }[];
  option: (type: T) => TypeOption;
}) {
  return (
    <Flex direction="column" gap="1">
      <Select
        id={id}
        aria-label="Metric type"
        triggerClassName={styles.trigger}
        value={value}
        setValue={(v) => onChange(v as T)}
      >
        {groups.map((group) => (
          <SelectGroup key={group.label}>
            <SelectLabel>{group.label}</SelectLabel>
            {group.types.map((type) => {
              const o = option(type);
              const g = o.gate;
              return (
                <SelectItem
                  key={type}
                  value={type}
                  disabled={!!g}
                  className={styles.item}
                  textValue={o.label}
                >
                  <span className={styles.option}>
                    {o.icon}
                    <span className={styles.copy}>
                      <Flex as="span" align="center" gap="2">
                        <span className={styles.title}>
                          {o.label}
                          {g?.kind === "datasource" ? g.suffix : ""}
                        </span>
                        {o.premium && (
                          <PaidFeatureBadge commercialFeature={o.premium} />
                        )}
                      </Flex>
                      <span className={styles.description}>
                        {o.description}
                      </span>
                    </span>
                  </span>
                </SelectItem>
              );
            })}
          </SelectGroup>
        ))}
      </Select>
    </Flex>
  );
}

// The fact metric modal's stored types, in the same menu as the page's.
type StoredMetricType = Exclude<FactMetricType, "compound">;

const STORED_GROUPS: { label: string; types: readonly StoredMetricType[] }[] = [
  { label: "Conversion rate", types: ["proportion", "retention", "funnel"] },
  { label: "Average per unit", types: ["mean"] },
  { label: "Advanced", types: ["ratio", "quantile", "dailyParticipation"] },
];

// Each as the page's matching type; Mean covers the page's per-unit averages.
const STORED_AS_FORM: Record<
  Exclude<StoredMetricType, "mean">,
  FormMetricType
> = {
  proportion: "proportion",
  retention: "retention",
  funnel: "funnel",
  ratio: "ratio",
  quantile: "quantile",
  dailyParticipation: "dailyParticipation",
};

export function StoredMetricTypeSelect({
  id,
  value,
  onChange,
  hasRetentionMetrics,
  hasFunnelMetrics,
  hasQuantileMetrics,
  quantileAvailableForDatasource,
}: {
  id?: string;
  value: FactMetricType;
  onChange: (type: StoredMetricType) => void;
  hasRetentionMetrics: boolean;
  hasFunnelMetrics: boolean;
  hasQuantileMetrics: boolean;
  quantileAvailableForDatasource: boolean;
}) {
  const gate: Partial<Record<StoredMetricType, Gate>> = {
    retention: !hasRetentionMetrics ? { kind: "commercial" } : undefined,
    funnel: !hasFunnelMetrics ? { kind: "commercial" } : undefined,
    quantile: !hasQuantileMetrics
      ? { kind: "commercial" }
      : !quantileAvailableForDatasource
        ? {
            kind: "datasource",
            suffix: " (not available for this Data Source)",
          }
        : undefined,
  };
  return (
    <GroupedTypeSelect
      id={id}
      value={value}
      onChange={onChange}
      groups={STORED_GROUPS}
      option={(type) => {
        if (type === "mean") {
          return {
            label: "Mean",
            description:
              "Average value per unit, e.g. orders or revenue per user.",
            icon: <TypeIcon Icon={PiSigma} ratio={false} />,
          };
        }
        const form = STORED_AS_FORM[type];
        return {
          label: TYPE_LABELS[form],
          description: TYPE_DESCRIPTIONS[form],
          icon: <MetricTypeIcon type={form} />,
          premium: PREMIUM_FEATURES[form],
          gate: gate[type],
        };
      }}
    />
  );
}

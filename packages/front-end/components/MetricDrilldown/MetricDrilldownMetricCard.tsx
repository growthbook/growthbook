import { ReactNode } from "react";
import {
  FactTableDefinition,
  StandardFactMetricInterface,
} from "shared/types/fact-table";
import {
  ExperimentMetricDefinition,
  getAggregateFilters,
  isBinomialMetric,
  isFactMetric,
  isFactCompoundMetric,
  isFactFunnelMetric,
  isRatioMetric,
} from "shared/experiments";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import { useDefinitions } from "@/services/DefinitionsContext";
import { getPercentileLabel } from "@/services/metrics";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import { FilterBadges } from "@/components/FactTables/MetricEditor/FilterSummary";
import { ColumnValue } from "@/components/FactTables/MetricEditor/ColumnSelect";
import {
  columnValueLabel,
  shapeFromColumnRef,
} from "@/components/FactTables/MetricEditor/metricFormTranslation";

interface MetricDrilldownMetricCardProps {
  metric: ExperimentMetricDefinition;
  type: "numerator" | "denominator";
}

function FactTableLink({ id }: { id?: string }) {
  const { getFactTableById } = useDefinitions();
  const factTable = getFactTableById(id || "");

  if (!factTable) {
    return (
      <Text color="text-mid" fontStyle="italic">
        Unknown fact table
      </Text>
    );
  }

  return (
    <Link href={`/fact-tables/${factTable.id}`} target="_blank">
      {factTable.name}
    </Link>
  );
}

interface DataItem {
  label: string;
  value: ReactNode;
}

function buildNumeratorData(
  factMetric: StandardFactMetricInterface,
  factTable: FactTableDefinition | null,
): DataItem[] {
  const { numerator } = factMetric;
  const userFilters = getAggregateFilters({
    columnRef: numerator,
    column:
      numerator.aggregateFilterColumn === "$$count"
        ? `COUNT(*)`
        : `SUM(${numerator.aggregateFilterColumn})`,
    ignoreInvalid: true,
  });
  // An event-level quantile reads its column as is, not per user.
  const perUser =
    factMetric.metricType !== "quantile" ||
    factMetric.quantileSettings?.type === "unit";

  const data: DataItem[] = [
    {
      label: "Fact table",
      value: <FactTableLink id={numerator.factTableId} />,
    },
  ];

  if (numerator.rowFilters?.length) {
    data.push({
      label: "Row filter",
      value: (
        <FilterBadges rowFilters={numerator.rowFilters} factTable={factTable} />
      ),
    });
  }

  if (!isBinomialMetric(factMetric) && numerator.column) {
    data.push({
      label: "Value",
      value: perUser ? (
        <ColumnValue
          shape={shapeFromColumnRef(numerator)}
          aggregation={numerator.aggregation}
          column={numerator.column}
          factTable={factTable}
        />
      ) : (
        columnValueLabel(numerator.column, factTable ?? undefined)
      ),
    });
  }

  if (numerator.column.startsWith("$$") && userFilters.length > 0) {
    data.push({ label: "User filter", value: userFilters.join(" AND ") });
  }

  if (factMetric.metricType === "quantile") {
    data.push({
      label: "Quantile scope",
      value: factMetric.quantileSettings?.type || "",
    });
    data.push({
      label: "Ignore zeros",
      value: factMetric.quantileSettings?.ignoreZeros ? "Yes" : "No",
    });
    data.push({
      label: "Quantile",
      value: getPercentileLabel(factMetric.quantileSettings?.quantile ?? 0.5),
    });
  }

  return data;
}

function buildDenominatorData(
  factMetric: StandardFactMetricInterface,
  denominatorFactTable: FactTableDefinition | null,
): DataItem[] {
  const { denominator } = factMetric;
  if (
    factMetric.metricType !== "ratio" ||
    !denominator ||
    !denominatorFactTable
  ) {
    return [];
  }

  const data: DataItem[] = [
    {
      label: "Fact table",
      value: <FactTableLink id={denominator.factTableId} />,
    },
  ];

  if (denominator.rowFilters?.length) {
    data.push({
      label: "Row filter",
      value: (
        <FilterBadges
          rowFilters={denominator.rowFilters}
          factTable={denominatorFactTable}
        />
      ),
    });
  }

  data.push({
    label: "Value",
    value: (
      <ColumnValue
        shape={shapeFromColumnRef(denominator)}
        aggregation={denominator.aggregation}
        column={denominator.column}
        factTable={denominatorFactTable}
      />
    ),
  });

  return data;
}

export default function MetricDrilldownMetricCard({
  metric,
  type,
}: MetricDrilldownMetricCardProps) {
  const { getFactTableById } = useDefinitions();
  if (
    !isFactMetric(metric) ||
    isFactFunnelMetric(metric) ||
    isFactCompoundMetric(metric)
  ) {
    return null;
  }

  const factMetric = metric;
  const isRatio = isRatioMetric(factMetric);

  const factTable = getFactTableById(factMetric.numerator.factTableId);
  const denominatorFactTable = getFactTableById(
    factMetric.denominator?.factTableId || "",
  );

  const data =
    type === "numerator"
      ? buildNumeratorData(factMetric, factTable)
      : buildDenominatorData(factMetric, denominatorFactTable);

  if (data.length === 0) {
    return null;
  }

  const header =
    type === "numerator" ? (isRatio ? "Numerator" : null) : "Denominator";

  // The metric page's part card, read-only.
  return (
    <Frame
      mb="0"
      px="5"
      py="3"
      flexGrow="1"
      flexBasis="0"
      style={{
        minWidth: "min(100%, 320px)",
        backgroundColor: "var(--gray-2)",
        ["--setup-label-width" as string]: "120px",
      }}
    >
      {header ? (
        <Heading as="h4" size="sm" color="text-high" mb="1">
          {header}
        </Heading>
      ) : null}
      {data.map((item) => (
        <SetupFieldRow key={item.label} label={item.label} content="text">
          {typeof item.value === "string" ? (
            <Text>{item.value}</Text>
          ) : (
            item.value
          )}
        </SetupFieldRow>
      ))}
    </Frame>
  );
}

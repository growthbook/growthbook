import { ExperimentMetricDefinition, isFactMetric } from "shared/experiments";
import { FactMetricType, FactTableDefinition } from "shared/types/fact-table";
import { capitalizeFirstLetter } from "@/services/utils";
import { useDefinitions } from "@/services/DefinitionsContext";
import { formTypeFromStored } from "@/components/FactTables/MetricEditor/metricFormTranslation";
import { TYPE_LABELS } from "@/components/FactTables/MetricEditor/MetricTypeSelect";

// The type picker's names, for a stored type alone.
const STORED_TYPE_LABELS: Record<FactMetricType, string> = {
  proportion: "Proportion",
  retention: "Retention",
  funnel: "Funnel",
  compound: "Compound",
  mean: "Mean",
  ratio: "Ratio",
  quantile: "Percentile",
  dailyParticipation: "Daily participation",
};

// The metric editor's type picker name for a Fact Metric's shape, or the
// stored type's when the editor can't show it.
export function factMetricShapeLabel(
  metric: Parameters<typeof formTypeFromStored>[0],
  factTable?: Parameters<typeof formTypeFromStored>[1],
): string {
  const form = formTypeFromStored(metric, factTable);
  return form.representable
    ? TYPE_LABELS[form.type]
    : STORED_TYPE_LABELS[metric.metricType];
}

export function metricTypeLabel(
  metric: ExperimentMetricDefinition,
  getFactTableById: (id: string) => FactTableDefinition | null,
): string {
  if (!isFactMetric(metric)) return capitalizeFirstLetter(metric.type);
  const factTable = metric.numerator
    ? getFactTableById(metric.numerator.factTableId)
    : null;
  return factMetricShapeLabel(metric, factTable ?? undefined);
}

export default function FactMetricTypeDisplayName({
  metric,
}: {
  metric: ExperimentMetricDefinition;
}) {
  const { getFactTableById } = useDefinitions();
  return <>{metricTypeLabel(metric, getFactTableById)}</>;
}

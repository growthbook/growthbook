import { FC } from "react";
import {
  resolveAnalysisIdentifierType,
  isProjectListValidForProject,
} from "shared/util";
import {
  getFactMetricFactTableIds,
  isBinomialMetric,
  isFactCompoundMetric,
  isFactFunnelMetric,
  isFactMetricJoinable,
  isMetricJoinable,
} from "shared/experiments";
import { useDefinitions } from "@/services/DefinitionsContext";
import SelectField, { SelectFieldProps } from "@/components/Forms/SelectField";
import MetricName from "@/components/Metrics/MetricName";
import Text from "@/ui/Text";
import {
  ARCHIVED_METRIC_REASON,
  ArchivedLabel,
  getArchivedFactMetricReason,
  OptionWithUsage,
} from "@/components/Experiment/MetricOptionLabel";
import { compareMetricOptions } from "@/services/metrics";
import { useMetricUsage } from "@/hooks/useMetricUsage";

export type MetricOption = {
  id: string;
  name: string;
  managedBy?: string;
  datasource: string;
  tags: string[];
  projects: string[];
  factTables: string[];
  joinable: boolean;
  isBinomial: boolean;
  isConversionWindowMetric: boolean;
  isFactFunnelMetric: boolean;
  isFactCompoundMetric: boolean;
};

const MetricSelector: FC<
  Omit<SelectFieldProps, "options"> & {
    datasource?: string;
    exposureQueryId?: string;
    exposureQueryIdentifierType?: string;
    project?: string;
    projects?: string[]; // will only filter if project is not set
    includeFacts?: boolean;
    availableIds?: string[];
    onlyBinomial?: boolean;
    filterConversionWindowMetrics?: boolean;
    /** Hides funnel and compound fact metrics (not valid activation metrics). */
    filterFactFunnelMetrics?: boolean;
    sortMetrics?: (a: MetricOption, b: MetricOption) => number;
    filterMetrics?: (m: MetricOption) => boolean;
    onPaste?: (e: React.ClipboardEvent<HTMLInputElement>) => void;
    // Shown beside an option in the open menu, e.g. why it's disabled
    optionNote?: (metricId: string) => string | null;
  }
> = ({
  datasource,
  exposureQueryId,
  exposureQueryIdentifierType,
  project,
  projects,
  includeFacts,
  placeholder,
  availableIds,
  onlyBinomial,
  filterConversionWindowMetrics,
  filterFactFunnelMetrics,
  sortMetrics,
  filterMetrics,
  onPaste,
  optionNote,
  ...selectProps
}) => {
  const {
    metrics,
    _metricsIncludingArchived,
    factMetrics,
    _factMetricsIncludingArchived,
    getFactTableById,
    getDatasourceById,
  } = useDefinitions();
  const { enabled: usageSortEnabled, usage } = useMetricUsage();

  // Keep an archived selection as an option so it still displays.
  const selectedId = selectProps.value;
  const selectionIsArchived =
    !!selectedId &&
    !metrics.some((m) => m.id === selectedId) &&
    !factMetrics.some((m) => m.id === selectedId);
  const selectedArchivedMetric = selectionIsArchived
    ? _metricsIncludingArchived.find((m) => m.id === selectedId)
    : undefined;
  const selectedArchivedFactMetric = selectionIsArchived
    ? _factMetricsIncludingArchived.find((m) => m.id === selectedId)
    : undefined;
  const archivedReason = selectedArchivedFactMetric
    ? getArchivedFactMetricReason(selectedArchivedFactMetric, getFactTableById)
    : selectedArchivedMetric
      ? ARCHIVED_METRIC_REASON
      : undefined;

  // get data to help filter metrics to those with joinable userIdTypes to
  // the experiment assignment table
  const datasourceSettings = datasource
    ? getDatasourceById(datasource)?.settings
    : undefined;
  const exposureQuery = datasourceSettings?.queries?.exposure?.find(
    (e) => e.id === exposureQueryId,
  );
  const userIdType = exposureQuery
    ? resolveAnalysisIdentifierType(exposureQuery, exposureQueryIdentifierType)
    : undefined;

  const options: MetricOption[] = [
    ...[
      ...metrics,
      ...(selectedArchivedMetric ? [selectedArchivedMetric] : []),
    ].map((m) => ({
      id: m.id,
      name: m.name,
      managedBy: m.managedBy,
      datasource: m.datasource || "",
      tags: m.tags || [],
      projects: m.projects || [],
      factTables: [],
      joinable:
        !userIdType || !(m.userIdTypes || []).length
          ? true
          : isMetricJoinable(
              m.userIdTypes || [],
              userIdType,
              datasourceSettings,
            ),
      isBinomial: isBinomialMetric(m) && !m.denominator,
      isFactFunnelMetric: isFactFunnelMetric(m),
      isFactCompoundMetric: false,
      isConversionWindowMetric: m?.windowSettings?.type === "conversion",
    })),
    ...(includeFacts
      ? [
          ...factMetrics,
          ...(selectedArchivedFactMetric ? [selectedArchivedFactMetric] : []),
        ].map((m) => ({
          id: m.id,
          name: m.name,
          managedBy: m.managedBy,
          datasource: m.datasource,
          tags: m.tags || [],
          projects: m.projects || [],
          factTables: getFactMetricFactTableIds(m),
          joinable: !userIdType
            ? true
            : isFactMetricJoinable(
                m,
                userIdType,
                getFactTableById,
                datasourceSettings,
              ),
          isBinomial: isBinomialMetric(m),
          isFactFunnelMetric: isFactFunnelMetric(m),
          isFactCompoundMetric: isFactCompoundMetric(m),
          isConversionWindowMetric: m?.windowSettings?.type === "conversion",
        }))
      : []),
  ].filter((m) => (filterMetrics ? filterMetrics(m) : true));

  // A caller's own order wins over official, then most used, then by name.
  const presorted = !!sortMetrics || usageSortEnabled;
  if (presorted) options.sort(sortMetrics ?? compareMetricOptions(usage));

  const filteredOptions = options
    .filter((m) => !availableIds || availableIds.includes(m.id))
    .filter((m) => (datasource ? m.datasource === datasource : true))
    .filter((m) => !onlyBinomial || m.isBinomial)
    .filter(
      (m) =>
        !filterFactFunnelMetrics ||
        (!m.isFactFunnelMetric && !m.isFactCompoundMetric),
    )
    .filter((m) => m.joinable)
    .filter((m) => {
      if (projects && !project) {
        return (
          !projects.length ||
          projects.some((p) => isProjectListValidForProject(m.projects, p))
        );
      }
      return isProjectListValidForProject(m.projects, project);
    })
    .filter((m) => {
      if (filterConversionWindowMetrics) {
        return !m.isConversionWindowMetric;
      }
      return true;
    });

  return (
    <SelectField
      size="legacy"
      placeholder={placeholder ?? "Select metric..."}
      {...selectProps}
      sort={presorted ? false : selectProps.sort}
      options={filteredOptions.map((m) => {
        return {
          value: m.id,
          label: m.name,
        };
      })}
      formatOptionLabel={({ value, label }, { context }) => {
        if (!value) return label;
        const note = context === "menu" ? optionNote?.(value) : null;
        return (
          <OptionWithUsage
            count={usage?.get(value)?.usageCount}
            context={context}
          >
            <ArchivedLabel
              archived={!!archivedReason && value === selectedId}
              alignRight
              tooltip={archivedReason}
            >
              <MetricName id={value} />
              {note && (
                <Text size="sm" color="text-low" ml="2">
                  {note}
                </Text>
              )}
            </ArchivedLabel>
          </OptionWithUsage>
        );
      }}
      onPaste={onPaste}
    />
  );
};

export default MetricSelector;

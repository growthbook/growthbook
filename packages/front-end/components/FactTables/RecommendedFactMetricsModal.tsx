import {
  ColumnInterface,
  FactMetricInterface,
  FactTableInterface,
} from "shared/types/fact-table";
import { canInlineFilterColumn } from "shared/experiments";
import { useState } from "react";
import { Flex, VisuallyHidden } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import { useOrganizationMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useDefinitions } from "@/services/DefinitionsContext";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Field from "@/components/Forms/Field";
import {
  CreateStandardFactMetricProps,
  getDefaultFactMetricProps,
} from "@/services/metrics";
import FactMetricTypeDisplayName from "@/components/Metrics/FactMetricTypeDisplayName";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Checkbox from "@/ui/Checkbox";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import { InfoTip } from "@/components/Experiment/TabbedPage/SetupFieldRow";

type RecommendedMetric = Pick<
  CreateStandardFactMetricProps,
  "description" | "metricType" | "numerator"
> & {
  column: string;
  value: string;
};

export function getRecommendedFactMetrics(
  factTable: FactTableInterface,
  metrics: FactMetricInterface[],
): RecommendedMetric[] {
  const recommendedMetrics: RecommendedMetric[] = [];

  function addMetric(
    type: "proportion" | "mean",
    column?: ColumnInterface,
    value?: string,
  ) {
    let description =
      type === "proportion"
        ? "Proportion of experiment users with at least one row in this table"
        : "Average number of rows per experiment user";

    if (column && value) {
      description += ` matching (${column.name} = ${value})`;
    }

    recommendedMetrics.push({
      numerator: {
        factTableId: factTable.id,
        column: type === "proportion" ? "$$distinctUsers" : "$$count",
        rowFilters: column
          ? [
              {
                column: column.column,
                operator: "=",
                values: [value || ""],
              },
            ]
          : [],
      },
      metricType: type,
      description: description,
      column: column?.column || "",
      value: value || "",
    });
  }

  const columnsWithTopValues = factTable.columns.filter(
    (column) =>
      column.alwaysInlineFilter &&
      canInlineFilterColumn(factTable, column.column) &&
      column.datatype === "string" &&
      column.topValues?.length,
  );

  // If there's no top-level proportion metric yet
  if (
    !metrics.some(
      (m) => m.metricType === "proportion" && !m.numerator.rowFilters?.length,
    )
  ) {
    addMetric("proportion");
  }

  // If there's no top-level count metric yet
  if (
    !metrics.some(
      (m) =>
        m.metricType === "mean" &&
        m.numerator.column === "$$count" &&
        !m.numerator.rowFilters?.length,
    )
  ) {
    addMetric("mean");
  }

  if (columnsWithTopValues.length === 1) {
    const column = columnsWithTopValues[0];
    column.topValues?.forEach((value) => {
      // Skip if there's already a metric filtering on this value
      if (
        metrics.some((m) =>
          m.numerator?.rowFilters?.some(
            (f) => f.column === column.column && f.values?.includes(value),
          ),
        )
      ) {
        return;
      }

      addMetric("proportion", column, value);
      addMetric("mean", column, value);
    });
  }

  return recommendedMetrics;
}

export default function RecommendedFactMetricsModal({
  factTable,
  metrics,
  close,
}: {
  factTable: FactTableInterface;
  metrics: RecommendedMetric[];
  close: () => void;
}) {
  const { apiCall } = useAuth();

  const { metricDefaults } = useOrganizationMetricDefaults();

  const settings = useOrgSettings();

  const { datasources, project, mutateDefinitions } = useDefinitions();

  const [checked, setChecked] = useState(new Set<number>());
  const [progress, setProgress] = useState(0);
  const [namePrefix, setNamePrefix] = useState(factTable.name + ":");

  function checkAll() {
    setChecked(new Set(metrics.map((_, i) => i)));
  }

  const columns = [...new Set(metrics.map((m) => m.column).filter(Boolean))];

  function getName(metric: RecommendedMetric) {
    let prefix = namePrefix ? namePrefix.trim() + " " : "";

    if (metric.value) {
      prefix += metric.value.trim() + " - ";
    }

    if (metric.metricType === "mean") {
      return `${prefix}Count per User`;
    }
    if (metric.metricType === "proportion") {
      return `${prefix}Proportion of Users`;
    }

    return `${namePrefix}${metric.metricType}`;
  }

  return (
    <ModalStandard
      open
      header="Review Recommended Metrics"
      cta={`Create ${checked.size} Selected Metric${
        checked.size === 1 ? "" : "s"
      }`}
      ctaEnabled={checked.size > 0}
      ctaDisabledReason="Select at least one metric to create"
      trackingEventModalType="recommended-metrics"
      size="lg"
      close={close}
      submit={async () => {
        let failures = 0;
        setProgress(0);
        let numProcessed = 0;
        for (const i of checked) {
          const body = getDefaultFactMetricProps({
            datasources,
            metricDefaults,
            project,
            settings,
            existing: {
              ...metrics[i],
              datasource: factTable.datasource,
              projects: factTable.projects,
              name: getName(metrics[i]),
            },
          });

          try {
            await apiCall("/fact-metrics", {
              method: "POST",
              body: JSON.stringify(body),
            });
            await new Promise((r) => setTimeout(r, 750));
          } catch (e) {
            failures++;
          }
          numProcessed++;
          setProgress(numProcessed / checked.size);
        }
        // Hide progress bar at end
        setProgress(0);

        await mutateDefinitions();

        if (failures) {
          setChecked(new Set());
          throw new Error(`${failures} of the metrics failed to create`);
        }
      }}
    >
      <Flex direction="column" gap="4">
        <Text as="p" mb="0">
          Review the metrics below and decide which ones you want to create now.
        </Text>
        <Field
          label="Name Prefix"
          value={namePrefix}
          onChange={(e) => setNamePrefix(e.target.value)}
          containerStyle={{ marginBottom: 0 }}
        />
        <Table variant="list" roundedCorners>
          <TableHeader>
            <TableRow>
              <TableColumnHeader>
                {metrics.length > 1 ? (
                  <Checkbox
                    label={
                      <>
                        Name
                        <VisuallyHidden> (select all)</VisuallyHidden>
                      </>
                    }
                    weight="medium"
                    value={
                      checked.size === metrics.length
                        ? true
                        : checked.size > 0
                          ? "indeterminate"
                          : false
                    }
                    setValue={(v) => (v ? checkAll() : setChecked(new Set()))}
                    mb="0"
                  />
                ) : (
                  "Name"
                )}
              </TableColumnHeader>
              {columns.map((column) => (
                <TableColumnHeader key={column}>{column}</TableColumnHeader>
              ))}
              <TableColumnHeader>Type</TableColumnHeader>
            </TableRow>
          </TableHeader>
          <TableBody>
            {metrics.map((metric, i) => (
              <TableRow key={i}>
                <TableCell>
                  <Checkbox
                    label={getName(metric)}
                    weight="regular"
                    value={checked.has(i)}
                    setValue={(v) => {
                      const newChecked = new Set(checked);
                      if (v) {
                        newChecked.add(i);
                      } else {
                        newChecked.delete(i);
                      }
                      setChecked(newChecked);
                    }}
                    mb="0"
                  />
                </TableCell>
                {columns.map((column) => (
                  <TableCell key={column}>
                    {metric.column === column && metric.value ? (
                      metric.value
                    ) : (
                      <Text color="text-low" fontStyle="italic">
                        any
                      </Text>
                    )}
                  </TableCell>
                ))}
                <TableCell>
                  <Flex as="span" display="inline-flex" align="center" gap="1">
                    <FactMetricTypeDisplayName type={metric.metricType} />
                    <InfoTip content={metric.description} />
                  </Flex>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>

        {progress > 0 ? (
          <div
            className="progress"
            style={{ position: "sticky", bottom: "-1rem", height: 10 }}
          >
            <div
              className="progress-bar"
              role="progressbar"
              style={{ width: `${100 * parseFloat(progress.toFixed(3))}%` }}
            />
          </div>
        ) : null}
      </Flex>
    </ModalStandard>
  );
}

export function RecommendedFactMetricsCallout({
  factTable,
  metrics,
}: {
  factTable: FactTableInterface;
  // Every metric on the table, archived ones too, so none is suggested twice
  metrics: FactMetricInterface[];
}) {
  const [open, setOpen] = useState(false);
  const permissionsUtil = usePermissionsUtil();
  if (!permissionsUtil.canCreateFactMetric({ projects: factTable.projects }))
    return null;
  const recommended = getRecommendedFactMetrics(factTable, metrics);
  if (!recommended.length) return null;
  return (
    <>
      {open && (
        <RecommendedFactMetricsModal
          factTable={factTable}
          metrics={recommended}
          close={() => setOpen(false)}
        />
      )}
      <Callout
        status="info"
        mb="3"
        action={<Link onClick={() => setOpen(true)}>View recommendations</Link>}
      >
        We recommend creating <strong>{recommended.length}</strong>{" "}
        {recommended.length === 1 ? "Fact Metric" : "Fact Metrics"} for this
        Fact Table.
      </Callout>
    </>
  );
}

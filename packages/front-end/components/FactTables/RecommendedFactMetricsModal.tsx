import {
  FactMetricInterface,
  FactTableInterface,
} from "shared/types/fact-table";
import { useState } from "react";
import { Flex, VisuallyHidden } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import { useOrganizationMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useDefinitions } from "@/services/DefinitionsContext";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Field from "@/components/Forms/Field";
import { getDefaultFactMetricProps } from "@/services/metrics";
import { GBInfo } from "@/components/Icons";
import FactMetricTypeDisplayName from "@/components/Metrics/FactMetricTypeDisplayName";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import {
  getRecommendedFactMetrics,
  RecommendedMetric,
} from "./recommendedFactMetrics";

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

  function getName(metric: RecommendedMetric) {
    return (namePrefix ? namePrefix.trim() + " " : "") + metric.name;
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
              metricType: metrics[i].metricType,
              numerator: metrics[i].numerator,
              description: metrics[i].description,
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
        </div>
      </div>
      <table className="table">
        <thead>
          <tr>
            <th style={{ width: 30 }} />
            <th>Type</th>
            <th>Name</th>
          </tr>
        </thead>
        <tbody>
          {metrics.map((metric, i) => (
            <tr key={i}>
              <td>
                <input
                  type="checkbox"
                  checked={checked.has(i)}
                  onChange={(e) => {
                    const newChecked = new Set(checked);
                    if (e.target.checked) {
                      newChecked.add(i);
                    } else {
                      newChecked.delete(i);
                    }
                    setChecked(newChecked);
                  }}
                />
              </td>
              <td>
                <Tooltip body={metric.description}>
                  <FactMetricTypeDisplayName type={metric.metricType} />
                  &nbsp;
                  <GBInfo />
                </Tooltip>
              </td>
              <td>{getName(metric)}</td>
            </tr>
          ))}
        </tbody>
      </table>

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
    </Modal>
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
  const { factTables, factMetrics } = useDefinitions();
  if (!permissionsUtil.canCreateFactMetric({ projects: factTable.projects }))
    return null;
  const recommended = getRecommendedFactMetrics(factTable, metrics, {
    factTables,
    factMetrics,
  });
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

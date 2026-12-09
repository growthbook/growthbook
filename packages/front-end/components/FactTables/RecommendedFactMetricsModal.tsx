import {
  FactMetricInterface,
  FactTableInterface,
} from "shared/types/fact-table";
import { useState } from "react";
import { Box, Flex, VisuallyHidden } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import { useOrganizationMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useDefinitions } from "@/services/DefinitionsContext";
import { getDefaultFactMetricProps } from "@/services/metrics";
import FactMetricTypeDisplayName from "@/components/Metrics/FactMetricTypeDisplayName";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Callout from "@/ui/Callout";
import Checkbox from "@/ui/Checkbox";
import Link from "@/ui/Link";
import TextField from "@/ui/TextField";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { ProgressBar } from "@/ui/ProgressBar";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import {
  getReasonLabel,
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

  const [checked, setChecked] = useState(
    () =>
      new Set(
        metrics.flatMap((m) =>
          m.reason.kind === "base" || m.reason.kind === "orgPattern"
            ? [m.key]
            : [],
        ),
      ),
  );
  const [progress, setProgress] = useState(0);
  const [namePrefix, setNamePrefix] = useState(factTable.name + ":");

  function getName(metric: RecommendedMetric) {
    return (namePrefix ? namePrefix.trim() + " " : "") + metric.name;
  }

  // Keys of suggestions that a definitions refresh removed drop out here
  const selected = metrics.filter((m) => checked.has(m.key));
  const allChecked = selected.length === metrics.length;

  return (
    <ModalStandard
      open
      header="Review Suggested Fact Metrics"
      cta={`Create ${selected.length} Fact Metric${selected.length === 1 ? "" : "s"}`}
      ctaEnabled={selected.length > 0}
      ctaDisabledReason="Select at least one Fact Metric"
      trackingEventModalType="recommended-metrics"
      size="lg"
      close={close}
      aboveFooterContent={
        progress > 0 ? (
          <Box px="5" py="3">
            <ProgressBar
              segments={[
                {
                  id: "created",
                  weight: 100,
                  completion: 100 * progress,
                  color: "violet",
                },
              ]}
            />
          </Box>
        ) : null
      }
      submit={async () => {
        let failures = 0;
        setProgress(0);
        let numProcessed = 0;
        for (const metric of selected) {
          const body = getDefaultFactMetricProps({
            datasources,
            metricDefaults,
            project,
            settings,
            existing: {
              metricType: metric.metricType,
              numerator: metric.numerator,
              description: metric.description,
              datasource: factTable.datasource,
              projects: factTable.projects,
              name: getName(metric),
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
          setProgress(numProcessed / selected.length);
        }
        setProgress(0);

        await mutateDefinitions();

        if (failures) {
          const total = selected.length;
          setChecked(new Set());
          throw new Error(
            `${failures} of ${total} Fact Metric${total === 1 ? "" : "s"} couldn't be created. Try again.`,
          );
        }
      }}
    >
      <Flex direction="column" gap="3">
        <TextField
          label="Name prefix"
          helpText="Added to the start of each Fact Metric name"
          value={namePrefix}
          onChange={(e) => setNamePrefix(e.target.value)}
        />
        <Table>
          <TableHeader>
            <TableRow>
              <TableColumnHeader>
                {/* The Checkbox already spaces its box from its label, so Name lines up with the rows */}
                <Flex align="center">
                  <Checkbox
                    label={
                      <VisuallyHidden>
                        {allChecked ? "Clear selection" : "Select all"}
                      </VisuallyHidden>
                    }
                    value={
                      allChecked
                        ? true
                        : selected.length
                          ? "indeterminate"
                          : false
                    }
                    setValue={() =>
                      setChecked(
                        allChecked
                          ? new Set()
                          : new Set(metrics.map((m) => m.key)),
                      )
                    }
                  />
                  Name
                </Flex>
              </TableColumnHeader>
              <TableColumnHeader>Type</TableColumnHeader>
              <TableColumnHeader>Why suggested</TableColumnHeader>
            </TableRow>
          </TableHeader>
          <TableBody>
            {metrics.map((metric) => (
              <TableRow key={metric.key}>
                <TableCell>
                  <Checkbox
                    label={getName(metric)}
                    description={metric.description}
                    weight="regular"
                    value={checked.has(metric.key)}
                    setValue={(value) => {
                      const newChecked = new Set(checked);
                      if (value) {
                        newChecked.add(metric.key);
                      } else {
                        newChecked.delete(metric.key);
                      }
                      setChecked(newChecked);
                    }}
                  />
                </TableCell>
                <TableCell>
                  <FactMetricTypeDisplayName type={metric.metricType} />
                </TableCell>
                <TableCell>{getReasonLabel(metric.reason)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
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
        dismissible
        id={`recommended-fact-metrics:${factTable.id}`}
        mb="3"
        action={<Link onClick={() => setOpen(true)}>Review suggestions</Link>}
      >
        We suggest <strong>{recommended.length}</strong>{" "}
        {recommended.length === 1 ? "Fact Metric" : "Fact Metrics"} for this
        Fact Table.
      </Callout>
    </>
  );
}

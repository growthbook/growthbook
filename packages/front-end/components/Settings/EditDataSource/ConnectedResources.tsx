import { ReactNode, useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiMagnifyingGlass } from "react-icons/pi";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { getMetricLink, isFactMetricId } from "shared/experiments";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import SegmentedControl from "@/ui/SegmentedControl";
import useMediaQuery from "@/hooks/useMediaQuery";
import { PHONE_QUERY } from "@/components/Layout/constants";
import ProjectBadges from "@/components/ProjectBadges";
import ExperimentStatusIndicator from "@/components/Experiment/TabbedPage/ExperimentStatusIndicator";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";

type FactTableResource = {
  id: string;
  name: string;
  projects: string[];
};

type MetricResource = {
  id: string;
  name: string;
};

function matchesQuery(query: string, name: string, id: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    name.toLowerCase().includes(needle) || id.toLowerCase().includes(needle)
  );
}

function ResourceSection({
  total,
  filterPlaceholder,
  viewAllHref,
  viewAllLabel,
  emptyText,
  loading,
  error,
  thirdColumn,
  rows,
}: {
  total: number;
  filterPlaceholder: string;
  viewAllHref: string;
  viewAllLabel: string;
  emptyText: string;
  loading?: boolean;
  error?: string;
  thirdColumn: string;
  rows: { id: string; name: string; href: string; detail: ReactNode }[];
}) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(
    () => rows.filter((row) => matchesQuery(query, row.name, row.id)),
    [query, rows],
  );

  return (
    <Box>
      <Flex align="center" justify="between" gap="3" wrap="wrap" mb="3">
        {total > 0 ? (
          <Box flexGrow="1" maxWidth="260px">
            <TextField
              size="sm"
              type="search"
              placeholder={filterPlaceholder}
              aria-label={filterPlaceholder}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              prepend={<PiMagnifyingGlass />}
            />
          </Box>
        ) : (
          <Box />
        )}
        <Link href={viewAllHref}>{viewAllLabel}</Link>
      </Flex>

      {loading ? (
        <Text color="text-mid">Loading…</Text>
      ) : error ? (
        <Callout status="error">{error}</Callout>
      ) : total === 0 ? (
        <Text color="text-mid">{emptyText}</Text>
      ) : filtered.length === 0 ? (
        <Text as="div" color="text-mid">
          No matching results.{" "}
          <Button variant="ghost" size="sm" onClick={() => setQuery("")}>
            Clear search
          </Button>
        </Text>
      ) : (
        <Table variant="list" roundedCorners>
          <TableHeader>
            <TableRow>
              <TableColumnHeader>Name</TableColumnHeader>
              <TableColumnHeader>ID</TableColumnHeader>
              <TableColumnHeader>{thirdColumn}</TableColumnHeader>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  <Link href={row.href}>{row.name}</Link>
                </TableCell>
                <TableCell>
                  <Text size="sm" color="text-mid">
                    {row.id}
                  </Text>
                </TableCell>
                <TableCell>{row.detail}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Box>
  );
}

export default function ConnectedResources({
  factTables,
  metrics,
  experiments,
  experimentsError,
}: {
  factTables: FactTableResource[];
  metrics: MetricResource[];
  experiments: ExperimentInterfaceStringDates[] | null;
  experimentsError?: string;
}) {
  const isPhone = useMediaQuery(PHONE_QUERY);
  const [section, setSection] = useState<
    "factTables" | "metrics" | "experiments"
  >("factTables");
  const label = (name: string, count?: number) => (
    <>
      {name}
      {count !== undefined ? (
        <Text color="text-low" ml="1">
          {count}
        </Text>
      ) : null}
    </>
  );

  return (
    <Box>
      <SegmentedControl
        value={section}
        setValue={setSection}
        options={[
          {
            value: "factTables",
            label: label("Fact Tables", factTables.length),
          },
          { value: "metrics", label: label("Metrics", metrics.length) },
          {
            value: "experiments",
            label: label(
              "Experiments",
              experimentsError ? undefined : experiments?.length,
            ),
          },
        ]}
        wrap
        narrow={isPhone}
        aria-label="Connected resources"
        mb="4"
      />

      {section === "factTables" && (
        <ResourceSection
          total={factTables.length}
          filterPlaceholder="Filter fact tables"
          viewAllHref="/fact-tables"
          viewAllLabel="Go to Fact Tables →"
          emptyText="No Fact Tables use this Data Source."
          thirdColumn="Projects"
          rows={factTables.map((factTable) => ({
            id: factTable.id,
            name: factTable.name,
            href: `/fact-tables/${factTable.id}`,
            detail: (
              <ProjectBadges
                resourceType="fact table"
                projectIds={
                  factTable.projects.length ? factTable.projects : undefined
                }
                skipMargin
              />
            ),
          }))}
        />
      )}

      {section === "metrics" && (
        <ResourceSection
          total={metrics.length}
          filterPlaceholder="Filter metrics"
          viewAllHref="/metrics"
          viewAllLabel="Go to Metrics →"
          emptyText="No metrics use this Data Source."
          thirdColumn="Type"
          rows={metrics.map((metric) => {
            const isFact = isFactMetricId(metric.id);
            return {
              id: metric.id,
              name: metric.name,
              href: getMetricLink(metric.id),
              detail: (
                <Badge
                  label={isFact ? "Fact Metric" : "Legacy Metric"}
                  color={isFact ? "blue" : "indigo"}
                  radius="full"
                />
              ),
            };
          })}
        />
      )}

      {section === "experiments" && (
        <ResourceSection
          total={experiments?.length ?? 0}
          filterPlaceholder="Filter experiments"
          viewAllHref="/experiments"
          viewAllLabel="Go to Experiments →"
          emptyText="No experiments use this Data Source."
          loading={experiments === null && !experimentsError}
          error={experimentsError}
          thirdColumn="Status"
          rows={(experiments ?? []).map((experiment) => ({
            id: experiment.id,
            name: experiment.name,
            href: `/experiment/${experiment.id}`,
            detail: (
              <ExperimentStatusIndicator
                experimentData={experiment}
                labelFormat="status-only"
              />
            ),
          }))}
        />
      )}
    </Box>
  );
}

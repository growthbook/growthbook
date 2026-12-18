import React, { useCallback, useMemo, useState } from "react";
import { ReportInterface } from "shared/types/report";
import { ExperimentInterface } from "shared/types/experiment";
import { datetime, date } from "shared/dates";
import { Box, Flex } from "@radix-ui/themes";
import { PiInfo, PiWarningFill } from "react-icons/pi";
import ListPageTitle from "@/components/Layout/ListPageTitle";
import Link from "@/ui/Link";
import LoadingOverlay from "@/components/LoadingOverlay";
import { useAddComputedFields, useSearch } from "@/services/search";
import Tooltip from "@/ui/Tooltip";
import Text from "@/ui/Text";
import LinkButton from "@/ui/LinkButton";
import EmptyState from "@/components/EmptyState";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
  TableViewportCell,
} from "@/ui/Table";
import useApi from "@/hooks/useApi";
import Switch from "@/ui/Switch";
import { useUser } from "@/services/UserContext";
import Field from "@/components/Forms/Field";
import ShareStatusBadge from "@/components/Report/ShareStatusBadge";
import { useDefinitions } from "@/services/DefinitionsContext";
import Callout from "@/ui/Callout";

const ReportsPage = (): React.ReactElement => {
  const { project } = useDefinitions();

  const { data, error } = useApi<{
    reports: ReportInterface[];
    experiments: ExperimentInterface[];
  }>(`/reports?project=${project || ""}`);
  const [onlyMyReports, setOnlyMyReports] = useState(true);

  const { userId, getUserDisplay } = useUser();
  const experimentNames = useMemo(() => {
    const map = new Map<string, string>();
    if (data?.experiments && data?.experiments.length > 0) {
      data.experiments.forEach((e) => {
        map.set(e.id, e.name);
      });
    }
    return map;
  }, [data?.experiments]);

  const reports = useAddComputedFields(
    data?.reports,
    (r) => ({
      userName: r.userId ? getUserDisplay(r.userId) : "",
      experimentName: r.experimentId ? experimentNames.get(r.experimentId) : "",
      shareLevel: (r.type === "experiment"
        ? r.status === "private"
          ? "private"
          : "organization"
        : r.shareLevel === "public"
          ? "public"
          : r.shareLevel === "private"
            ? "private"
            : "organization") as "public" | "organization" | "private",
    }),
    [experimentNames],
  );

  const filterResults = useCallback(
    (items: typeof reports) => {
      return items.filter((r) => {
        if (onlyMyReports) {
          return r.userId === userId;
        } else {
          // when showing 'all' show all your reports, but only published reports from everyone else (or if status isn't set because it was before the change)
          return r.userId === userId || r?.status === "published" || !r?.status;
        }
      });
    },
    [onlyMyReports, userId],
  );
  const {
    items,
    searchInputProps,
    isFiltered,
    SortableTableColumnHeader,
    pagination,
  } = useSearch({
    items: reports,
    localStorageKey: "reports",
    defaultSortField: "dateUpdated",
    defaultSortDir: -1,
    searchFields: [
      "title",
      "description",
      "experimentName",
      "userName",
      "dateUpdated",
    ],
    filterResults,
    pageSize: 20,
  });

  if (error) {
    return <Callout status="error">An error occurred: {error.message}</Callout>;
  }
  if (!data) {
    return <LoadingOverlay />;
  }

  if (!reports.length) {
    return (
      <EmptyState
        title="Reports"
        description="A report is a standalone analysis of an experiment, separate from the experiment itself. To create one, open an experiment's Results tab and choose New Custom Report from its menu"
        leftButton={
          <LinkButton href="/experiments">Go to Experiments</LinkButton>
        }
        rightButton={null}
      />
    );
  }

  return (
    <Box className="container-fluid pagecontents">
      <ListPageTitle
        size="lg"
        mt="3"
        mb="4"
        beside={
          <Tooltip content="Reports are used by data teams to explore experiment results">
            <Flex align="center" style={{ color: "var(--color-text-mid)" }}>
              <PiInfo />
            </Flex>
          </Tooltip>
        }
      >
        Custom Reports
      </ListPageTitle>
      <Flex align="center" gapX="5" gapY="3" mb="4" wrap="wrap">
        <Box flexBasis="300px" flexShrink="1" minWidth="0">
          <Field
            size="legacy"
            placeholder="Search..."
            type="search"
            containerStyle={{ marginBottom: 0 }}
            {...searchInputProps}
          />
        </Box>
        <Switch
          id="onlymine"
          value={onlyMyReports}
          label="Show only my reports"
          onChange={setOnlyMyReports}
        />
      </Flex>
      <Table
        variant="list"
        stickyHeader
        roundedCorners
        scrollX
        minTableWidth={720}
      >
        <TableHeader>
          <TableRow>
            <SortableTableColumnHeader field="title">
              Title
            </SortableTableColumnHeader>
            <TableColumnHeader>Description</TableColumnHeader>
            <SortableTableColumnHeader field="status">
              Status
            </SortableTableColumnHeader>
            <SortableTableColumnHeader field="experimentName">
              Experiment
            </SortableTableColumnHeader>
            <SortableTableColumnHeader field="dateUpdated">
              Last updated
            </SortableTableColumnHeader>
            <SortableTableColumnHeader field="userName">
              By
            </SortableTableColumnHeader>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((report) => (
            <TableRow key={report.id}>
              <TableCell style={{ padding: "var(--space-0)" }}>
                <Link
                  href={`/report/${report.id}`}
                  style={{
                    padding: "var(--space-3)",
                    display: "block",
                    color: "var(--color-text-high)",
                  }}
                >
                  <Flex align="center" gap="2">
                    {report.type === "experiment" && report.error ? (
                      <Tooltip content={report.error}>
                        <Flex
                          role="img"
                          aria-label={`Failed: ${report.error}`}
                          style={{ color: "var(--red-11)" }}
                        >
                          <PiWarningFill />
                        </Flex>
                      </Tooltip>
                    ) : null}
                    {report.title}
                  </Flex>
                </Link>
              </TableCell>
              <TableCell>{report.description}</TableCell>
              <TableCell>
                <ShareStatusBadge
                  shareLevel={report.shareLevel}
                  editLevel={
                    report.type === "experiment-snapshot"
                      ? report.editLevel
                      : "organization"
                  }
                />
              </TableCell>
              <TableCell>{report.experimentName}</TableCell>
              <TableCell>
                <Tooltip content={datetime(report.dateUpdated)}>
                  <span>{date(report.dateUpdated)}</span>
                </Tooltip>
              </TableCell>
              <TableCell>{report.userName}</TableCell>
            </TableRow>
          ))}

          {!items.length && (
            <TableRow>
              <TableViewportCell colSpan={6}>
                <Text color="text-mid">
                  {isFiltered
                    ? "No matching reports"
                    : onlyMyReports
                      ? "You have no reports"
                      : "No reports"}
                </Text>
              </TableViewportCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      {pagination}
    </Box>
  );
};

export default ReportsPage;

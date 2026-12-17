import React, { FC, useEffect, useState } from "react";
import Link from "next/link";
import { RxDesktop } from "react-icons/rx";
import { Flex } from "@radix-ui/themes";
import { BsFlag } from "react-icons/bs";
import { PiShuffle } from "react-icons/pi";
import { ComputedExperimentInterface } from "shared/types/experiment";
import { date, datetime } from "shared/dates";
import { useNotificationCenter } from "@/components/Notifications/useNotificationCenter";
import WatchToggle from "@/components/Notifications/WatchToggle";
import Tooltip from "@/components/Tooltip/Tooltip";
import WatchButton from "@/components/WatchButton";
import SortedTags from "@/components/Tags/SortedTags";
import {
  ExperimentDot,
  ExperimentStatusDetailsWithDot,
} from "@/components/Experiment/TabbedPage/ExperimentStatusIndicator";
import Pagination from "@/ui/Pagination";
import UITooltip from "@/ui/Tooltip";
import Table, {
  TableHeader,
  TableBody,
  TableRow,
  TableColumnHeader,
  TableCell,
} from "@/ui/Table";
import { tagFilterOnClick, tagLinkProps } from "@/services/search";
import {
  EXPERIMENT_HEALTH_STATE_LABELS,
  getHealthStateFromDetailedStatus,
  getTempRolloutTooltip,
} from "@/services/experiments";
import {
  isTempRolloutHealthState,
  TEMP_ROLLOUT_HEALTH,
} from "@/services/health";

interface ExperimentsListTableProps {
  tab: string;
  SortableTableColumnHeader: FC<{
    field: string;
    className?: string;
    children: React.ReactNode;
    style?: React.CSSProperties;
  }>;
  filtered: Array<ComputedExperimentInterface>;
  isFiltered: boolean;
  project?: string | null;
  searchValue: string;
  setSearchValue: (value: string) => void;
  hrefBase?: string;
}

const ExperimentsListTable: React.FC<ExperimentsListTableProps> = ({
  tab,
  SortableTableColumnHeader,
  filtered,
  isFiltered,
  project,
  searchValue,
  setSearchValue,
  hrefBase = "/experiment",
}) => {
  const notificationCenter = useNotificationCenter();
  const [currentPage, setCurrentPage] = useState(1);
  const NUM_PER_PAGE = 20;
  const start = (currentPage - 1) * NUM_PER_PAGE;
  const end = start + NUM_PER_PAGE;

  const needsStatusColumn = tab === "all" || tab === "running";
  const needsResultColumn =
    tab === "stopped" || tab === "running" || tab === "all";
  // If "All Projects" is selected and some experiments are in a project, show the project column
  const showProjectColumn = !project && filtered.some((e) => e.project);
  const showHealthColumn = filtered.some((e) => e.healthState !== null);

  // Reset to page 1 when a filter is applied or tabs change
  useEffect(() => {
    setCurrentPage(1);
  }, [filtered.length]);

  const colSpan =
    5 +
    (showProjectColumn ? 1 : 0) +
    (needsStatusColumn ? 1 : 0) +
    (needsResultColumn ? 1 : 0) +
    (showHealthColumn ? 1 : 0);

  return (
    <>
      <Table variant="list" stickyHeader roundedCorners>
        <TableHeader>
          <TableRow>
            {!notificationCenter && <TableColumnHeader style={{ width: 40 }} />}
            <SortableTableColumnHeader field="name" style={{ maxWidth: 320 }}>
              Experiment
            </SortableTableColumnHeader>
            {showProjectColumn && (
              <SortableTableColumnHeader field="projectName">
                Project
              </SortableTableColumnHeader>
            )}
            <SortableTableColumnHeader field="tags">
              Tags
            </SortableTableColumnHeader>
            <SortableTableColumnHeader field="ownerName">
              Owner
            </SortableTableColumnHeader>
            <SortableTableColumnHeader field="date">
              Date
            </SortableTableColumnHeader>
            {needsStatusColumn && (
              <SortableTableColumnHeader field="statusSortOrder">
                Status
              </SortableTableColumnHeader>
            )}
            {needsResultColumn &&
              (needsStatusColumn ? (
                <TableColumnHeader>Result</TableColumnHeader>
              ) : (
                <SortableTableColumnHeader field="statusSortOrder">
                  Result
                </SortableTableColumnHeader>
              ))}
            {showHealthColumn && (
              <SortableTableColumnHeader field="healthSortOrder">
                Health
              </SortableTableColumnHeader>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {filtered.slice(start, end).map((e) => (
            <TableRow key={e.id}>
              {!notificationCenter && (
                <TableCell className="watching">
                  <WatchButton item={e.id} itemType="experiment" type="icon" />
                </TableCell>
              )}
              <TableCell style={{ padding: "var(--space-0)" }}>
                <Flex align="center" pr="3">
                  <Link
                    href={`${hrefBase}/${e.id}`}
                    style={{
                      display: "block",
                      flexGrow: notificationCenter ? 0 : 1,
                      padding: "var(--space-3)",
                      paddingRight: "var(--space-2)",
                      color: "var(--gray-12)",
                    }}
                  >
                    <div style={{ display: "flex", flexDirection: "column" }}>
                      <div style={{ display: "flex", alignItems: "center" }}>
                        <span className="testname">{e.name}</span>
                        {e.hasVisualChangesets ? (
                          <Tooltip
                            flipTheme={false}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              marginLeft: "var(--space-2)",
                            }}
                            body="Visual experiment"
                          >
                            <RxDesktop className="text-blue" />
                          </Tooltip>
                        ) : null}
                        {(e.linkedFeatures || []).length > 0 ? (
                          <Tooltip
                            flipTheme={false}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              marginLeft: "var(--space-2)",
                            }}
                            body="Linked Feature Flag"
                          >
                            <BsFlag className="text-blue" />
                          </Tooltip>
                        ) : null}
                        {e.hasURLRedirects ? (
                          <Tooltip
                            flipTheme={false}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              marginLeft: "var(--space-2)",
                            }}
                            body="URL Redirect experiment"
                          >
                            <PiShuffle className="text-blue" />
                          </Tooltip>
                        ) : null}
                      </div>
                      {isFiltered &&
                        e.trackingKey &&
                        e.trackingKey !== e.name && (
                          <span
                            className="testid"
                            title="Experiment Id"
                            style={{
                              fontSize: "var(--font-size-1)",
                              color: "var(--gray-10)",
                            }}
                          >
                            {e.trackingKey}
                          </span>
                        )}
                    </div>
                  </Link>
                  <WatchToggle type="experiment" id={e.id} name={e.name} />
                </Flex>
              </TableCell>
              {showProjectColumn && (
                <TableCell>
                  {e.projectIsDeReferenced ? (
                    <Tooltip
                      flipTheme={false}
                      body={
                        <>
                          Project <code>{e.project}</code> not found
                        </>
                      }
                    >
                      <span className="text-danger">Invalid project</span>
                    </Tooltip>
                  ) : (
                    (e.projectName ?? <em>None</em>)
                  )}
                </TableCell>
              )}
              <TableCell>
                <SortedTags
                  tags={Object.values(e.tags)}
                  useFlex={true}
                  {...tagLinkProps("experiments")}
                  onTagClick={tagFilterOnClick(searchValue, setSearchValue)}
                />
              </TableCell>
              <TableCell>{e.ownerName ?? <em>None</em>}</TableCell>
              <TableCell title={datetime(e.date)}>
                {e.tab === "running"
                  ? "started"
                  : e.tab === "drafts"
                    ? "created"
                    : e.tab === "stopped"
                      ? "ended"
                      : e.tab === "archived"
                        ? "updated"
                        : ""}{" "}
                {date(e.date)}
              </TableCell>
              {needsStatusColumn ? (
                <TableCell>
                  {e.statusIndicator.tooltip &&
                  !e.statusIndicator.detailedStatus ? (
                    <Tooltip flipTheme={false} body={e.statusIndicator.tooltip}>
                      {e.statusIndicator.status}
                    </Tooltip>
                  ) : (
                    e.statusIndicator.status
                  )}
                </TableCell>
              ) : null}
              {needsResultColumn ? (
                <TableCell>
                  {getHealthStateFromDetailedStatus(
                    e.statusIndicator.detailedStatus,
                  ) ? null : (
                    <ExperimentStatusDetailsWithDot
                      statusIndicatorData={e.statusIndicator}
                    />
                  )}
                </TableCell>
              ) : null}
              {showHealthColumn ? (
                <TableCell style={{ whiteSpace: "nowrap" }}>
                  {isTempRolloutHealthState(e.healthState) ? (
                    <UITooltip content={getTempRolloutTooltip(e)}>
                      <Flex gap="1" align="center">
                        <ExperimentDot
                          color={TEMP_ROLLOUT_HEALTH[e.healthState].color}
                        />
                        {EXPERIMENT_HEALTH_STATE_LABELS[e.healthState]}
                      </Flex>
                    </UITooltip>
                  ) : e.healthState ? (
                    <ExperimentStatusDetailsWithDot
                      statusIndicatorData={e.statusIndicator}
                    />
                  ) : null}
                </TableCell>
              ) : null}
            </TableRow>
          ))}
          {filtered.length === 0 && (
            <TableRow>
              <TableCell colSpan={colSpan} className="text-center">
                {isFiltered
                  ? "No experiments match the current filter."
                  : "No experiments found."}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      {filtered.length > NUM_PER_PAGE && (
        <Pagination
          numItemsTotal={filtered.length}
          currentPage={currentPage}
          perPage={NUM_PER_PAGE}
          onPageChange={setCurrentPage}
        />
      )}
    </>
  );
};

export default ExperimentsListTable;

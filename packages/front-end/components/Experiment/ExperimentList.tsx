import NextLink from "next/link";
import React, { useCallback } from "react";
import {
  ComputedExperimentInterface,
  ExperimentInterfaceStringDates,
  ExperimentStatus,
} from "shared/types/experiment";
import { ago, date, datetime, getValidDate } from "shared/dates";
import { Flex } from "@radix-ui/themes";
import { RxDesktop } from "react-icons/rx";
import { BsFlag } from "react-icons/bs";
import { PiShuffle } from "react-icons/pi";
import { phaseSummary } from "@/services/utils";
import { useExperimentSearch } from "@/services/experiments";
import ExperimentStatusIndicator from "@/components/Experiment/TabbedPage/ExperimentStatusIndicator";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
  TableViewportCell,
} from "@/ui/Table";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import SortedTags from "@/components/Tags/SortedTags";
import { tagLinkProps } from "@/services/search";
import Link from "@/ui/Link";

export default function ExperimentList({
  num,
  status,
  experiments,
  localStorageKey,
  as = "list",
}: {
  num: number;
  status: ExperimentStatus;
  experiments: ExperimentInterfaceStringDates[];
  localStorageKey: string;
  as?: "list" | "table";
}): React.ReactElement {
  const filterResults = useCallback(
    (items: ComputedExperimentInterface[]) => {
      // filter to only those experiments that match the status
      if (!items || !items.length) return [];
      items = items.filter((e) => e.status === status);
      // remove any archived experiments
      items = items.filter((e) => !e.archived);
      return items;
    },
    [status],
  );
  const { items, SortableTableColumnHeader } = useExperimentSearch({
    allExperiments: experiments,
    filterResults,
    localStorageKey,
  });

  if (as === "table") {
    return (
      <Table variant="list" roundedCorners scrollX>
        <TableHeader>
          <TableRow>
            <SortableTableColumnHeader field="name">
              Experiment
            </SortableTableColumnHeader>
            <SortableTableColumnHeader field="projectName">
              Project
            </SortableTableColumnHeader>
            <TableColumnHeader>Type</TableColumnHeader>
            <TableColumnHeader>Tags</TableColumnHeader>
            <SortableTableColumnHeader field="date">
              Started
            </SortableTableColumnHeader>
            <SortableTableColumnHeader field="ownerName">
              Owner
            </SortableTableColumnHeader>
            <SortableTableColumnHeader field="status">
              Status
            </SortableTableColumnHeader>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.length === 0 && (
            <TableRow>
              <TableViewportCell colSpan={7}>
                <Text color="text-low">No {status} experiments</Text>
              </TableViewportCell>
            </TableRow>
          )}
          {items.slice(0, num).map((test) => (
            <TableRow key={test.id}>
              <TableCell style={{ padding: "var(--space-0)" }}>
                <Link
                  href={`/experiment/${test.id}`}
                  style={{
                    padding: "var(--space-3)",
                    display: "block",
                    color: "var(--color-text-high)",
                  }}
                >
                  {test.name}
                </Link>
              </TableCell>
              <TableCell>{test.projectName}</TableCell>
              <TableCell>
                <Flex gap="1" align="center">
                  {test.hasVisualChangesets ? (
                    <Tooltip content="Visual experiment">
                      <span>
                        <RxDesktop className="text-blue" />
                      </span>
                    </Tooltip>
                  ) : null}
                  {(test.linkedFeatures || []).length > 0 ? (
                    <Tooltip content="Linked Feature Flag">
                      <span>
                        <BsFlag className="text-blue" />
                      </span>
                    </Tooltip>
                  ) : null}
                  {test.hasURLRedirects ? (
                    <Tooltip content="URL Redirect experiment">
                      <span>
                        <PiShuffle className="text-blue" />
                      </span>
                    </Tooltip>
                  ) : null}
                </Flex>
              </TableCell>
              <TableCell>
                <SortedTags
                  tags={Object.values(test.tags)}
                  useFlex={true}
                  maxVisibleTags={1}
                  truncateTagChars={15}
                  {...tagLinkProps("experiments")}
                />
              </TableCell>
              <TableCell>
                <Tooltip content={datetime(test.date)}>
                  <span>{date(test.date)}</span>
                </Tooltip>
              </TableCell>
              <TableCell>{test.ownerName}</TableCell>
              <TableCell>
                <Flex direction="column" gap="1" align="start">
                  <Text size="sm" color="text-low" whiteSpace="nowrap">
                    {phaseSummary(
                      test.phases[test.phases.length - 1],
                      test.type === "multi-armed-bandit",
                    )}
                  </Text>
                  <ExperimentStatusIndicator experimentData={test} size="xs" />
                </Flex>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  } else {
    let exps = experiments.filter((e) => e.status === status);
    if (!exps.length) {
      return <div>no {status} experiments</div>;
    }
    if (exps.length > num) {
      exps = exps.slice(0, num);
    }
    return (
      <ul className="list-unstyled simple-divider ">
        {exps.map((test, i) => {
          // get start and end dates by looking for min and max start dates of main and rollup phases
          let startDate = test.dateCreated,
            endDate;

          test.phases.forEach((p) => {
            if (
              !startDate ||
              getValidDate(p?.dateStarted ?? "") < getValidDate(startDate)
            ) {
              startDate = p.dateStarted ?? "";
            }
            if (
              !endDate ||
              getValidDate(p?.dateEnded ?? "") > getValidDate(endDate)
            )
              endDate = p.dateEnded;
          });
          const currentPhase = test.phases[test.phases.length - 1];
          return (
            <li key={i} className="w-100 px-1 hover-highlight">
              <div key={test.id} className="d-flex">
                <NextLink
                  href={`/experiment/${test.id}`}
                  className="w-100 no-link-color"
                >
                  <div className="d-flex w-100">
                    <div className="mb-1 mr-1">
                      <strong>{test.name}</strong>
                    </div>
                    <div style={{ flex: 1 }} />
                    <div className="">
                      <span className="purple-phase">
                        {phaseSummary(
                          currentPhase,
                          test.type === "multi-armed-bandit",
                        )}
                      </span>
                    </div>
                  </div>
                  <div className="d-flex">
                    <div className="text-muted" title={datetime(startDate)}>
                      {ago(startDate)}
                    </div>
                    <div style={{ flex: 1 }} />
                    <div>
                      {" "}
                      {currentPhase?.name} ({test.variations.length} variations)
                    </div>
                  </div>
                </NextLink>
              </div>
            </li>
          );
        })}
      </ul>
    );
  }
}

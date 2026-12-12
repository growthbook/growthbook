import { FC, ElementType, useState, useMemo, useRef } from "react";
import { AuditInterface, EventType } from "shared/types/audit";
import { Flex } from "@radix-ui/themes";
import { DiffMethod } from "react-diff-viewer-continued";
import { PiArrowClockwise, PiCaretDown, PiCaretUp } from "react-icons/pi";
import { datetime } from "shared/dates";
import { entityEvents } from "shared/constants";
import { auditUserToEventUser } from "shared/validators";
import LazyDiffViewer from "@/components/AuditHistoryExplorer/LazyDiffViewer";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import { useDefinitions } from "@/services/DefinitionsContext";
import useApi from "@/hooks/useApi";
import Callout from "@/ui/Callout";
import UiButton from "@/ui/Button";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
} from "@/ui/DropdownMenu";
import Pagination from "@/ui/Pagination";
import { FilterHeading, FilterItem } from "@/components/Search/SearchFilters";
import { useAuth } from "@/services/auth";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import Code from "./SyntaxHighlighting/Code";
import LoadingOverlay from "./LoadingOverlay";
import LoadingSpinner from "./LoadingSpinner";
import EventUser from "./Avatar/EventUser";

function EventDetails({
  eventType,
  details,
  reason,
}: {
  eventType: EventType;
  details: string;
  reason?: string;
}) {
  const json = useMemo(() => {
    try {
      return JSON.parse(details);
    } catch (e) {
      return {
        parseError: e.message,
      };
    }
  }, [details]);

  // Link to report
  if (eventType === "experiment.analysis" && json.report) {
    return <Link href={`/report/${json.report}`}>View Report</Link>;
  }

  // Diff (create, update, delete)
  if (json.pre || json.post) {
    return (
      <div className="diff-wrapper">
        {reason && (
          <Text as="p" mb="2">
            <Text weight="medium">Reason:</Text> {reason}
          </Text>
        )}
        {json.context && (
          <Flex wrap="wrap" gapX="4" gapY="1" mb="2">
            {Object.keys(json.context).map((k) => (
              <Text key={k}>
                <Text weight="medium">{k}:</Text>{" "}
                {JSON.stringify(json.context[k])}
              </Text>
            ))}
          </Flex>
        )}
        <LazyDiffViewer
          oldValue={JSON.stringify(json.pre || {}, null, 2)}
          newValue={JSON.stringify(json.post || {}, null, 2)}
          compareMethod={DiffMethod.LINES}
          styles={{
            contentText: {
              wordBreak: "break-all",
            },
          }}
        />
      </div>
    );
  }

  // Other - show JSON
  return (
    <>
      {reason && (
        <Text as="p" mb="2">
          <Text weight="medium">Reason:</Text> {reason}
        </Text>
      )}
      <Code language="json" code={JSON.stringify(json, null, 2)} />
    </>
  );
}

export function HistoryTableRow({
  event,
  open,
  setOpen,
  showName = false,
  showType = false,
  itemName = "",
  url = "",
  Row = "tr",
  Cell = "td",
}: {
  event: AuditInterface;
  open: boolean;
  setOpen: (open: boolean) => void;
  showName?: boolean;
  showType?: boolean;
  itemName?: string;
  url?: string;
  /** Swap in the design-system Table's Row/Cell when rendering inside it. */
  Row?: ElementType;
  Cell?: ElementType;
}) {
  let colSpanNum = 4;
  if (showName) colSpanNum++;
  if (showType) colSpanNum++;

  const displayName = itemName || event.entity.name || event.entity.id;
  // The list table paints its own hover tint on each cell. The legacy table
  // still uses the highlight classes.
  const designSystem = Row !== "tr";
  const openCellStyle: React.CSSProperties | undefined =
    designSystem && open ? { backgroundColor: "var(--gray-a2)" } : undefined;

  return (
    <>
      <Row
        style={{ cursor: event.details ? "pointer" : "" }}
        className={
          designSystem
            ? undefined
            : open
              ? "highlight"
              : event.details
                ? "hover-highlight"
                : ""
        }
        onClick={(e: React.MouseEvent) => {
          // Don't toggle the row's open state if a link was clicked
          const target = e.target as HTMLElement;
          if (target && target.closest("a")) {
            return;
          }

          setOpen(!open);
        }}
      >
        <Cell
          title={datetime(event.dateCreated)}
          style={{ whiteSpace: "nowrap", ...openCellStyle }}
        >
          {datetime(event.dateCreated)}
        </Cell>
        {showType && <Cell style={openCellStyle}>{event.entity.object}</Cell>}
        {showName && (
          <Cell style={openCellStyle}>
            {url ? <Link href={url}>{displayName}</Link> : displayName}
          </Cell>
        )}
        <Cell style={openCellStyle}>
          <EventUser user={auditUserToEventUser(event.user)} display="name" />
        </Cell>
        <Cell style={{ whiteSpace: "nowrap", ...openCellStyle }}>
          {event.event}
        </Cell>
        <Cell style={{ width: 30, ...openCellStyle }}>
          {event.details && (open ? <PiCaretUp /> : <PiCaretDown />)}
        </Cell>
      </Row>
      {open && event.details && (
        <Row {...(designSystem ? { "data-no-hover": true } : {})}>
          <Cell
            colSpan={colSpanNum}
            className={designSystem ? undefined : "bg-light p-3"}
            style={
              designSystem
                ? {
                    backgroundColor: "var(--gray-a2)",
                    padding: "var(--space-3)",
                  }
                : undefined
            }
          >
            <EventDetails
              eventType={event.event}
              details={event.details}
              reason={event.reason}
            />
          </Cell>
        </Row>
      )}
    </>
  );
}

const HistoryTable: FC<{
  type:
    | "experiment"
    | "metric"
    | "feature"
    | "savedGroup"
    | "factTable"
    | "datasource"
    | "apiKey"
    | "project"
    | "population";
  showName?: boolean;
  showType?: boolean;
  id?: string;
  /** Off inside a modal, whose title already names it. */
  showHeading?: boolean;
  maxHeight?: string;
}> = ({
  id,
  type,
  showName = false,
  showType = false,
  showHeading = false,
  maxHeight,
}) => {
  const { apiCall } = useAuth();
  const [cursor, setCursor] = useState<string | null>(null);
  const [cursors, setCursors] = useState<(string | null)[]>([null]); // Stack of cursors for each page
  const [eventFilter, setEventFilter] = useState("");
  const [walking, setWalking] = useState(false);
  const [walkError, setWalkError] = useState<string | null>(null);
  // Only the latest page click or filter change applies its result.
  const walkId = useRef(0);
  const limit = 50;

  const pathFor = (c: string | null) => {
    const query = `limit=${limit}${c ? `&cursor=${c}` : ""}${
      eventFilter ? `&event=${eventFilter}` : ""
    }`;
    return id ? `/history/${type}/${id}?${query}` : `/history/${type}?${query}`;
  };
  const apiPath = pathFor(cursor);

  const { data, error, mutate } = useApi<{
    events: AuditInterface[];
    total: number;
    nextCursor?: string | null;
  }>(apiPath);

  const [open, setOpen] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const { getSavedGroupById } = useDefinitions();

  const events: AuditInterface[] = useMemo(() => {
    if (!data?.events) return [];
    if (!showName) return data?.events;

    return data?.events.map((event) => {
      if (event.entity.object === "savedGroup") {
        const savedGroup = getSavedGroupById(event.entity.id);
        if (savedGroup && !event.entity?.name) {
          event.entity.name = savedGroup.groupName;
        }
      }
      if (!event.entity?.name) {
        event.entity.name = event.entity.id;
      }
      return event;
    });
  }, [data?.events, showName, getSavedGroupById]);

  const currentPage = cursors.length;
  const totalPages = data ? Math.ceil(data.total / limit) : 0;

  // Pages are cursor-linked, so a page past the next one is reached by
  // walking the cursors in between.
  const goToPage = async (page: number) => {
    const walk = ++walkId.current;
    setWalkError(null);
    setWalking(page > cursors.length);
    let stack = cursors.slice(0, page);
    if (page > cursors.length) {
      stack = [...cursors];
      let next = data?.nextCursor ?? null;
      try {
        while (next && stack.length < page) {
          stack.push(next);
          if (stack.length === page) break;
          const res = await apiCall<{ nextCursor?: string | null }>(
            pathFor(next),
          );
          if (walk !== walkId.current) return;
          next = res.nextCursor ?? null;
        }
      } catch (e) {
        if (walk === walkId.current) {
          setWalkError(e instanceof Error ? e.message : String(e));
        }
        return;
      } finally {
        if (walk === walkId.current) setWalking(false);
      }
    }
    setCursors(stack);
    setCursor(stack[stack.length - 1] ?? null);
    setOpen("");
  };

  if (error) {
    return <Callout status="error">{error.message}</Callout>;
  }
  if (!data) {
    return <LoadingOverlay />;
  }

  return (
    <>
      <Flex align="center" gap="3" mb="2" wrap="wrap">
        {showHeading ? (
          <Heading as="h3" size="md" mb="0">
            Audit Log
          </Heading>
        ) : null}
        <Text color="text-mid">
          {data.total} total event{data.total !== 1 ? "s" : ""}
        </Text>
        <Flex align="center" gap="2" ml="auto">
          <DropdownMenu
            trigger={FilterHeading({
              heading: "Event",
              open: filterOpen,
            })}
            variant="soft"
            open={filterOpen}
            onOpenChange={setFilterOpen}
            menuPlacement="end"
          >
            <DropdownMenuLabel>Filter by Event</DropdownMenuLabel>
            {["", ...new Set<string>(entityEvents[type])].map((e) => {
              const value = e ? `${type}.${e}` : "";
              return (
                <DropdownMenuItem
                  key={value || "all"}
                  onClick={() => {
                    walkId.current++;
                    setWalking(false);
                    setWalkError(null);
                    setEventFilter(value);
                    setCursor(null);
                    setCursors([null]);
                    setOpen("");
                  }}
                >
                  <FilterItem
                    item={value || "All events"}
                    exists={eventFilter === value}
                  />
                </DropdownMenuItem>
              );
            })}
          </DropdownMenu>
          <UiButton
            variant="ghost"
            size="sm"
            icon={<PiArrowClockwise />}
            onClick={() => mutate()}
          >
            Refresh
          </UiButton>
        </Flex>
      </Flex>
      <Table variant="list" scrollX stickyHeader maxHeight={maxHeight}>
        <TableHeader>
          <TableRow>
            <TableColumnHeader>Date</TableColumnHeader>
            {showType && <TableColumnHeader>Type</TableColumnHeader>}
            {showName && <TableColumnHeader>Name</TableColumnHeader>}
            <TableColumnHeader>User</TableColumnHeader>
            <TableColumnHeader>Event</TableColumnHeader>
            <TableColumnHeader></TableColumnHeader>
          </TableRow>
        </TableHeader>
        <TableBody>
          {events.map((event) => (
            <HistoryTableRow
              event={event}
              key={event.id}
              showName={showName}
              showType={showType}
              open={open === event.id}
              setOpen={(open) => {
                setOpen(open ? event.id : "");
              }}
              Row={TableRow}
              Cell={TableCell}
            />
          ))}
        </TableBody>
      </Table>
      {walkError ? (
        <Callout status="error" mt="3">
          {walkError}
        </Callout>
      ) : null}
      {totalPages > 1 && (
        <Flex justify="end" align="center" gap="3" mt="3">
          {walking ? <LoadingSpinner /> : null}
          <Pagination
            numItemsTotal={data.total}
            perPage={limit}
            currentPage={currentPage}
            onPageChange={goToPage}
          />
        </Flex>
      )}
    </>
  );
};

export default HistoryTable;

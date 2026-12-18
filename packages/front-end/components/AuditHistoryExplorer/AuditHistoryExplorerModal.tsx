import { useEffect, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiArrowClockwise } from "react-icons/pi";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Button from "@/ui/Button";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Pagination from "@/ui/Pagination";
import Callout from "@/ui/Callout";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import { HistoryTableRow } from "@/components/HistoryTable";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/Tabs";
import { AuditDiffConfig } from "./types";
import {
  PAGE_LIMIT,
  useAuditEntries,
  UseAuditEntriesResult,
} from "./useAuditEntries";
import CompareAuditEvents, {
  CompareAuditEventsProps,
} from "./CompareAuditEvents";

// ---- Raw Audit Log Tab ----

function RawAuditLogTab<T>({
  auditEntries,
}: {
  auditEntries: UseAuditEntriesResult<T>;
}) {
  const {
    allAuditEvents,
    loading,
    loadingAll,
    refreshing,
    error,
    hasMore,
    total,
    loadUntil,
    refresh,
  } = auditEntries;
  const [openId, setOpenId] = useState<string>("");
  const [currentPage, setCurrentPage] = useState(1);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));
  const pageStart = (currentPage - 1) * PAGE_LIMIT;
  const pageEvents = allAuditEvents.slice(pageStart, pageStart + PAGE_LIMIT);

  const goToPage = (page: number) => {
    setCurrentPage(page);
    setOpenId("");
  };

  // A far page needs every page before it; a click during a fetch is picked
  // up once it lands.
  const needsFetch =
    allAuditEvents.length < currentPage * PAGE_LIMIT && hasMore && !error;
  useEffect(() => {
    if (needsFetch && !loading && !loadingAll) {
      loadUntil(currentPage * PAGE_LIMIT);
    }
  }, [needsFetch, loading, loadingAll, loadUntil, currentPage]);

  const isPageLoading = pageEvents.length === 0 && (loading || needsFetch);

  return (
    <Box>
      <Flex align="center" gap="3" mb="3">
        <Heading as="h5" size="md">
          Audit Log
        </Heading>
        <Text size="sm" color="text-low">
          {total} total event{total !== 1 ? "s" : ""}
        </Text>
        <Box ml="auto">
          <Button
            variant="ghost"
            size="sm"
            icon={<PiArrowClockwise />}
            disabled={refreshing}
            onClick={async () => {
              await refresh();
              setCurrentPage(1);
            }}
          >
            Refresh
          </Button>
        </Box>
      </Flex>
      {error && (
        <Callout status="error" mb="3">
          {error}
        </Callout>
      )}
      <Table variant="list" scrollX>
        <TableHeader>
          <TableRow>
            <TableColumnHeader>Date</TableColumnHeader>
            <TableColumnHeader>User</TableColumnHeader>
            <TableColumnHeader>Event</TableColumnHeader>
            <TableColumnHeader></TableColumnHeader>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isPageLoading ? (
            <TableRow>
              <TableCell colSpan={4} style={{ textAlign: "center" }}>
                <Text color="text-low">Loading…</Text>
              </TableCell>
            </TableRow>
          ) : (
            pageEvents.map((event) => (
              <HistoryTableRow
                key={event.id}
                event={event}
                open={openId === event.id}
                setOpen={(open) => setOpenId(open ? event.id : "")}
                Row={TableRow}
                Cell={TableCell}
              />
            ))
          )}
        </TableBody>
      </Table>
      {totalPages > 1 && (
        <Flex justify="end" mt="3">
          <Pagination
            numItemsTotal={total}
            perPage={PAGE_LIMIT}
            currentPage={currentPage}
            onPageChange={goToPage}
          />
        </Flex>
      )}
    </Box>
  );
}

// ---- Outer Modal ----

export interface AuditHistoryExplorerModalProps<T> {
  entityId: string;
  entityName: string;
  config: AuditDiffConfig<T>;
  eventLabels?: Record<string, string>;
  onClose: () => void;
  revert?: CompareAuditEventsProps<T>["revert"];
}

const EMPTY_EVENT_LABELS: Record<string, string> = {};

export default function AuditHistoryExplorerModal<T>({
  entityId,
  entityName,
  config,
  eventLabels = EMPTY_EVENT_LABELS,
  onClose,
  revert,
}: AuditHistoryExplorerModalProps<T>) {
  const auditEntries = useAuditEntries<T>(config, entityId);

  return (
    <ModalStandard
      trackingEventModalType="audit-history-explorer"
      open={true}
      header={`${entityName} Audit History`}
      close={onClose}
      closeCta="Close"
      size="max"
      fillOnPhone
      flushBody
    >
      <Tabs
        defaultValue="explore"
        style={{
          display: "flex",
          flexDirection: "column",
          flex: 1,
          minHeight: 0,
        }}
      >
        <Box
          style={{
            paddingInline: "var(--modal-gutter)",
            borderBottom: "1px solid var(--gray-5)",
            flexShrink: 0,
            boxShadow:
              "0 1px 2px var(--lift-shadow-near), 0 4px 4px var(--lift-shadow-far)",
          }}
        >
          <TabsList style={{ boxShadow: "none" }}>
            <TabsTrigger value="explore">Explore Changes</TabsTrigger>
            <TabsTrigger value="raw">Audit Log</TabsTrigger>
          </TabsList>
        </Box>
        <TabsContent
          value="explore"
          style={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
          }}
        >
          <Flex style={{ flex: 1, minHeight: 0 }}>
            <CompareAuditEvents<T>
              config={config}
              auditEntries={auditEntries}
              eventLabels={eventLabels}
              revert={revert}
            />
          </Flex>
        </TabsContent>
        <TabsContent
          value="raw"
          style={{
            flex: 1,
            overflow: "auto",
            padding: "var(--space-4) var(--modal-gutter)",
          }}
        >
          <RawAuditLogTab<T> auditEntries={auditEntries} />
        </TabsContent>
      </Tabs>
    </ModalStandard>
  );
}

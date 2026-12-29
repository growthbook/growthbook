import { useEffect, useState } from "react";
import type { ApiAggregatedTableRefreshTrigger } from "shared/validators";
import { FactTableInterface } from "shared/types/fact-table";
import { QueryStatus } from "shared/types/query";
import { dateOnly, timestamp } from "shared/dates";
import { Flex } from "@radix-ui/themes";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Callout from "@/ui/Callout";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import { RadixColor } from "@/ui/HelperText";
import Tooltip from "@/ui/Tooltip";
import RadioGroup from "@/ui/RadioGroup";
import Modal from "@/ui/Modal";
import AsyncQueriesModal from "@/components/Queries/AsyncQueriesModal";
import {
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
  ROW_MENU_COLUMN_WIDTH,
  RowMenuTrigger,
} from "@/ui/DropdownMenu";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import { useUser } from "@/services/UserContext";
import { useAuth } from "@/services/auth";
import useApi from "@/hooks/useApi";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useDefinitions } from "@/services/DefinitionsContext";

export interface Props {
  factTable: FactTableInterface;
}

type RefreshResponse = { runs: ApiAggregatedTableRefreshTrigger[] };

type AggregatedFactTableMaterializationStatus =
  | "running"
  | "error"
  | "pending"
  | "active";

type AggregatedFactTableRestateReason =
  | "schema-drift"
  | "incomplete-write"
  | null;

type AggregatedFactTableStatus = {
  idType: string;
  status: AggregatedFactTableMaterializationStatus;
  tableFullName: string | null;
  firstEventDate: string | null;
  lastEventDate: string | null;
  lastMaxTimestamp: string | null;
  lastError: string | null;
  dateUpdated: string | null;
  pendingRestate: boolean;
  pendingRestateReason: AggregatedFactTableRestateReason;
};

const pendingRestateCopy: Record<
  Exclude<AggregatedFactTableRestateReason, null>,
  string
> = {
  "schema-drift":
    "Metric or fact table configuration changed since this table was built. A full restate will run on the next scheduled update.",
  "incomplete-write":
    "A previous run did not finish cleanly. The next scheduled update will rebuild this table to avoid double-counting.",
};

const materializationStatusDisplay: Record<
  AggregatedFactTableMaterializationStatus,
  { label: string; color: RadixColor }
> = {
  running: { label: "Running", color: "blue" },
  error: { label: "Error", color: "red" },
  pending: { label: "Not built yet", color: "gray" },
  active: { label: "Active", color: "green" },
};

type AggregatedFactTableRunSummary = {
  id: string;
  mode: "incremental" | "restate";
  status: QueryStatus;
  runStarted: string | null;
  dateCreated: string;
  finishedAt: string | null;
  error: string | null;
  queryIds: string[];
};

function formatDay(value: string | null): string {
  return value ? dateOnly(value) : "—";
}

function formatTimestamp(value: string | null): string {
  return value ? timestamp(value) : "—";
}

const runStatusColor: Record<QueryStatus, RadixColor> = {
  queued: "gray",
  running: "blue",
  succeeded: "green",
  "partially-succeeded": "amber",
  failed: "red",
};

function runStatusLabel(status: QueryStatus): string {
  return status === "partially-succeeded" ? "partial" : status;
}

function ManageRefreshModal({
  factTable,
  status,
  mutateStatus,
  close,
}: {
  factTable: FactTableInterface;
  status: AggregatedFactTableStatus;
  mutateStatus: () => Promise<unknown> | unknown;
  close: () => void;
}) {
  const { apiCall } = useAuth();
  // A pending restate means the backend will force a full restate on the next
  // run regardless of the requested mode, so disable incremental and select restate.
  const forceRestate = status.pendingRestate;
  const [mode, setMode] = useState<"incremental" | "restate">(
    forceRestate ? "restate" : "incremental",
  );
  const [viewQueriesRunId, setViewQueriesRunId] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    if (forceRestate) setMode("restate");
  }, [forceRestate]);

  const incrementalDisabledReason =
    forceRestate && status.pendingRestateReason
      ? pendingRestateCopy[status.pendingRestateReason]
      : undefined;

  const { data: runsData, mutate: mutateRuns } = useApi<{
    runs: AggregatedFactTableRunSummary[];
  }>(
    `/fact-tables/${factTable.id}/aggregated-tables/${encodeURIComponent(
      status.idType,
    )}/runs`,
  );

  const runs = runsData?.runs ?? [];
  const viewQueriesRun = runs.find((r) => r.id === viewQueriesRunId) ?? null;
  const running = runs.some((r) => r.status === "running");

  // While a run is in flight, poll so the run history and the parent status row
  // update live (and reflect completion/cancellation without a manual refresh).
  useEffect(() => {
    if (!running) return;
    let timer = 0;
    const loop = async () => {
      await mutateRuns();
      await mutateStatus();
      if (timer === -1) return;
      timer = window.setTimeout(loop, 2000);
    };
    timer = window.setTimeout(loop, 2000);
    return () => {
      window.clearTimeout(timer);
      timer = -1;
    };
  }, [running, mutateRuns, mutateStatus]);

  const run = async () => {
    setRunError(null);
    const fullRestate = mode === "restate";
    try {
      await apiCall<RefreshResponse>(
        `/fact-tables/${factTable.id}/aggregated-tables/refresh`,
        {
          method: "POST",
          body: JSON.stringify({ idType: status.idType, fullRestate }),
        },
      );
      await mutateRuns();
      await mutateStatus();
    } catch (e) {
      setRunError(e instanceof Error ? e.message : String(e));
    }
  };

  const cancel = async () => {
    setRunError(null);
    setCancelling(true);
    try {
      await apiCall(
        `/fact-tables/${factTable.id}/aggregated-tables/${encodeURIComponent(
          status.idType,
        )}/cancel`,
        { method: "POST" },
      );
      await mutateRuns();
      await mutateStatus();
    } catch (e) {
      setRunError(e instanceof Error ? e.message : String(e));
    } finally {
      setCancelling(false);
    }
  };

  return (
    <>
      {viewQueriesRun && (
        <AsyncQueriesModal
          queries={viewQueriesRun.queryIds}
          savedQueries={[]}
          error={viewQueriesRun.error ?? undefined}
          close={() => setViewQueriesRunId(null)}
        />
      )}
      <Modal.Root
        open={viewQueriesRun ? false : true}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) close();
        }}
        size="lg"
        dismissible
        trackingEventModalType="aggregated-fact-table-refresh"
      >
        <Modal.Header>
          <Modal.Title>{`Aggregated Table Refresh — ${status.idType}`}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Text as="div" color="text-mid" mb="3">
            Manually queue a materialization run for the{" "}
            <strong>{status.idType}</strong> aggregated table.
          </Text>

          <dl className="row mb-3">
            <dt className="col-5">First event date</dt>
            <dd className="col-7">{formatDay(status.firstEventDate)}</dd>
            <dt className="col-5">Last event date</dt>
            <dd className="col-7">{formatDay(status.lastEventDate)}</dd>
            <dt className="col-5">Last found timestamp</dt>
            <dd className="col-7">
              {formatTimestamp(status.lastMaxTimestamp)}
            </dd>
          </dl>

          <RadioGroup
            value={mode}
            setValue={(v) => setMode(v as "incremental" | "restate")}
            options={[
              {
                value: "incremental",
                label: "Incremental refresh",
                description:
                  "Append new events since the last run. Fast and cheap.",
                disabled: forceRestate,
                disabledReason: incrementalDisabledReason,
              },
              {
                value: "restate",
                label: "Full re-state",
                description:
                  "Drop and recreate the table, then re-scan the retained window (up to ~2-3 months of history). Significantly more expensive than an incremental refresh.",
              },
            ]}
          />

          {runError && (
            <Callout status="error" mt="3">
              {runError}
            </Callout>
          )}

          <Flex mt="3" gap="2">
            <Button
              color={mode === "restate" ? "red" : "violet"}
              loading={running}
              disabled={running || cancelling}
              onClick={run}
            >
              {mode === "restate"
                ? "Run full re-state"
                : "Run incremental refresh"}
            </Button>
            {running && (
              <Button
                color="red"
                variant="outline"
                loading={cancelling}
                onClick={cancel}
              >
                Cancel run
              </Button>
            )}
          </Flex>

          <hr className="my-4" />

          <Heading size="sm" as="h4" mb="2">
            Run history
          </Heading>
          {runs.length === 0 ? (
            <Text as="div" color="text-mid" size="sm">
              No runs yet for this identifier type.
            </Text>
          ) : (
            <Table variant="list" stickyHeader={false} roundedCorners>
              <TableHeader>
                <TableRow>
                  <TableColumnHeader>Run</TableColumnHeader>
                  <TableColumnHeader>Mode</TableColumnHeader>
                  <TableColumnHeader>Status</TableColumnHeader>
                  <TableColumnHeader style={{ width: 1 }} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {runs.map((r) => (
                  <TableRow key={r.id} align="start">
                    <TableCell>
                      {formatTimestamp(r.runStarted ?? r.dateCreated)}
                    </TableCell>
                    <TableCell>{r.mode}</TableCell>
                    <TableCell>
                      <Tooltip enabled={!!r.error} content={r.error}>
                        <Badge
                          color={runStatusColor[r.status]}
                          label={runStatusLabel(r.status)}
                          variant="soft"
                        />
                      </Tooltip>
                    </TableCell>
                    <TableCell>
                      {r.queryIds.length > 0 ? (
                        <Button
                          variant="ghost"
                          onClick={() => setViewQueriesRunId(r.id)}
                        >
                          View queries
                        </Button>
                      ) : (
                        <Text color="text-mid" size="sm">
                          No queries
                        </Text>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Modal.Body>
        <Modal.Footer justify="end">
          <Modal.Close>
            <Button variant="ghost" onClick={close}>
              Close
            </Button>
          </Modal.Close>
        </Modal.Footer>
      </Modal.Root>
    </>
  );
}

const MANAGE_REFRESH_PERMISSION_MESSAGE =
  "You need permission to edit this data source's settings to manage refreshes.";

export default function AggregatedFactTablesCard({ factTable }: Props) {
  const { hasCommercialFeature } = useUser();
  const permissionsUtil = usePermissionsUtil();
  const { getDatasourceById } = useDefinitions();

  const [manageIdType, setManageIdType] = useState<string | null>(null);

  const idTypes = factTable.aggregatedFactTableSettings?.idTypes ?? [];

  const { data, mutate } = useApi<{
    aggregatedFactTables: AggregatedFactTableStatus[];
    nextScheduledUpdate: string | null;
  }>(`/fact-tables/${factTable.id}/aggregated-tables`, {
    shouldRun: () =>
      hasCommercialFeature("pipeline-mode") && idTypes.length > 0,
  });

  if (!hasCommercialFeature("pipeline-mode") || idTypes.length === 0) {
    return null;
  }

  const datasource = getDatasourceById(factTable.datasource);
  const canManageRefresh =
    !!datasource && permissionsUtil.canUpdateDataSourceSettings(datasource);

  const statusByIdType = new Map(
    (data?.aggregatedFactTables ?? []).map((s) => [s.idType, s]),
  );

  const nextScheduledUpdate = data?.nextScheduledUpdate ?? null;

  // Render a row per configured id type, even if not yet materialized.
  const rows: AggregatedFactTableStatus[] = idTypes.map(
    (idType) =>
      statusByIdType.get(idType) ?? {
        idType,
        status: "pending",
        tableFullName: null,
        firstEventDate: null,
        lastEventDate: null,
        lastMaxTimestamp: null,
        lastError: null,
        dateUpdated: null,
        pendingRestate: false,
        pendingRestateReason: null,
      },
  );

  const manageStatus = manageIdType
    ? rows.find((r) => r.idType === manageIdType)
    : undefined;

  return (
    <Frame px="5" pt="3" pb="4" mb="4">
      <Heading size="md" as="h3" mb="1">
        Shared Daily Aggregated Tables
      </Heading>
      <Text as="div" color="text-mid" mb="3">
        A nightly job maintains a shared daily aggregated table for each
        identifier type below. These pre-aggregate metric values per day and are
        used to speed up CUPED.
      </Text>

      <Table
        variant="list"
        stickyHeader={false}
        roundedCorners
        scrollX
        stickyLastColumn
        mt="2"
      >
        <TableHeader>
          <TableRow>
            <TableColumnHeader>Identifier type</TableColumnHeader>
            <TableColumnHeader>Status</TableColumnHeader>
            <TableColumnHeader>First event date</TableColumnHeader>
            <TableColumnHeader>Last event date</TableColumnHeader>
            <TableColumnHeader>Last found timestamp</TableColumnHeader>
            <TableColumnHeader>Last updated</TableColumnHeader>
            <TableColumnHeader>Next scheduled update</TableColumnHeader>
            <TableColumnHeader style={{ width: ROW_MENU_COLUMN_WIDTH }} />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.idType} align="start">
              <TableCell>
                <Text weight="medium">{row.idType}</Text>
              </TableCell>
              <TableCell>
                <Tooltip
                  enabled={row.status === "error" && !!row.lastError}
                  content={row.lastError}
                >
                  <Badge
                    color={materializationStatusDisplay[row.status].color}
                    label={materializationStatusDisplay[row.status].label}
                    variant="soft"
                  />
                </Tooltip>
                {row.pendingRestate && row.pendingRestateReason && (
                  <Tooltip
                    enabled
                    content={pendingRestateCopy[row.pendingRestateReason]}
                  >
                    <span className="ml-2">
                      <Badge
                        color="amber"
                        variant="soft"
                        label="Restate queued"
                      />
                    </span>
                  </Tooltip>
                )}
              </TableCell>
              <TableCell>{formatDay(row.firstEventDate)}</TableCell>
              <TableCell>{formatDay(row.lastEventDate)}</TableCell>
              <TableCell>{formatTimestamp(row.lastMaxTimestamp)}</TableCell>
              <TableCell>{formatTimestamp(row.dateUpdated)}</TableCell>
              <TableCell>
                {row.status === "running"
                  ? "—"
                  : formatTimestamp(nextScheduledUpdate)}
              </TableCell>
              <TableCell justify="end" style={{ width: ROW_MENU_COLUMN_WIDTH }}>
                <DropdownMenu
                  trigger={
                    <RowMenuTrigger label={`Actions for ${row.idType}`} />
                  }
                  menuPlacement="end"
                  variant="soft"
                >
                  <DropdownMenuGroup>
                    <DropdownMenuItem
                      disabled={!canManageRefresh}
                      tooltip={
                        canManageRefresh
                          ? undefined
                          : MANAGE_REFRESH_PERMISSION_MESSAGE
                      }
                      onClick={() => setManageIdType(row.idType)}
                    >
                      Manage refresh
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenu>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      {manageStatus && (
        <ManageRefreshModal
          factTable={factTable}
          status={manageStatus}
          mutateStatus={mutate}
          close={async () => {
            setManageIdType(null);
            await mutate();
          }}
        />
      )}
    </Frame>
  );
}

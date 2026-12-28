import { useState } from "react";
import { Flex, Box } from "@radix-ui/themes";
import {
  traceQuery,
  type TraceHealth,
  type TraceSelection,
} from "shared/nativeTraces";
import { useAuth } from "@/services/auth";
import useApi from "@/hooks/useApi";
import Heading from "@/ui/Heading";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";

import Table, {
  TableHeader,
  TableBody,
  TableColumnHeader,
  TableRow,
  TableCell,
} from "@/ui/Table";
import Text from "@/ui/Text";

type Row = Record<string, string | number | null>;
export default function NativeTraces({
  datasourceId,
}: {
  datasourceId: string;
}) {
  const { apiCall } = useAuth();
  const [rows, setRows] = useState<Row[]>();
  const [selected, setSelected] = useState<TraceSelection>();
  const [details, setDetails] = useState<Row>();
  const { data: status, error: healthError } = useApi<{
    health: TraceHealth;
    spansReady: boolean;
    callsReady: boolean;
  }>(`/datasources/${datasourceId}/trace-health`, { refreshInterval: 15000 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(sql: () => string, receive: (result: Row[]) => void) {
    setBusy(true);
    setError("");
    try {
      const result = await apiCall<{ results?: Row[]; error?: string }>(
        "/query/run",
        {
          method: "POST",
          body: JSON.stringify({ datasourceId, query: sql(), limit: 501 }),
        },
      );
      if (result.error) throw new Error(result.error);
      receive(result.results ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load traces.");
    } finally {
      setBusy(false);
    }
  }
  function load(next?: TraceSelection) {
    setDetails(undefined);
    return run(
      () => traceQuery(next),
      (receipt) => {
        if (next?.spanId) setDetails(receipt[0]);
        else {
          setSelected(next);
          setRows(receipt);
        }
      },
    );
  }
  const headings = selected
    ? [
        "Start",
        "Service and span",
        "Duration",
        "Status",
        "Model and usage",
        "Content",
        "Details",
      ]
    : [
        "Start",
        "Environment",
        "Service",
        "First span",
        "Spans",
        "Errors",
        "Trace",
      ];
  return (
    <Flex direction="column" gap="4" py="4">
      {healthError && (
        <Callout status="error">Unable to load trace ingestion health.</Callout>
      )}
      {status && <HealthPanel {...status} />}
      <Flex align="center" justify="between" gap="3">
        <Heading as="h3" size="md">
          {selected ? "Trace Details" : "Recent Traces"}
        </Heading>
        <Button disabled={busy} onClick={() => load()}>
          {selected ? "Back to traces" : rows ? "Refresh" : "Load traces"}
        </Button>
      </Flex>
      <Text color="text-low">
        {selected
          ? selected.traceId + " · " + selected.environment
          : "View the 50 most recent traces from the last 24 hours. Open a span to inspect its saved attributes or content."}
      </Text>
      {busy && <Text>Running query…</Text>}
      {error && <Callout status="error">{error}</Callout>}
      {rows?.length === 0 && (
        <Callout status="info">
          No spans found. Check that the connection accepts traces and the
          exporter endpoint.
        </Callout>
      )}
      {rows && rows.length > 0 && (
        <Table variant="surface" scrollX maxHeight={520}>
          <TableHeader>
            <TableRow>
              {headings.map((h) => (
                <TableColumnHeader key={h}>{h}</TableColumnHeader>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.slice(0, 500).map((row) =>
              selected ? (
                <TableRow key={String(row.span_id)}>
                  <TableCell>{row.started}</TableCell>
                  <TableCell>
                    <strong>
                      {row.service} · {row.name}
                    </strong>
                    <br />
                    {row.category} · {row.scope}
                    <br />
                    {row.span_id}
                    {row.parent_id && " ← " + row.parent_id}
                  </TableCell>
                  <TableCell>{row.latency_ms} ms</TableCell>
                  <TableCell>{row.status}</TableCell>
                  <TableCell>
                    {row.model} {row.usage_role}
                    <br />
                    {row.input_tokens ?? "—"} in / {row.output_tokens ?? "—"}{" "}
                    out
                    <br />
                    {row.flags}
                  </TableCell>
                  <TableCell>{row.content || "Unknown"}</TableCell>
                  <TableCell>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        load({ ...selected, spanId: String(row.span_id) })
                      }
                    >
                      Inspect
                    </Button>
                  </TableCell>
                </TableRow>
              ) : (
                <TableRow key={JSON.stringify([row.environment, row.trace_id])}>
                  <TableCell>{row.started}</TableCell>
                  <TableCell>{row.environment}</TableCell>
                  <TableCell>{row.service}</TableCell>
                  <TableCell>{row.name}</TableCell>
                  <TableCell>{row.spans}</TableCell>
                  <TableCell>{row.errors}</TableCell>
                  <TableCell>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        load({
                          traceId: String(row.trace_id),
                          environment: String(row.environment),
                        })
                      }
                    >
                      {row.trace_id}
                    </Button>
                  </TableCell>
                </TableRow>
              ),
            )}
          </TableBody>
        </Table>
      )}
      {rows && rows.length > 500 && <Text>Showing the first 500 spans.</Text>}
      {details && (
        <Box>
          <Flex justify="between">
            <Text>{details.source} · First 8,192 characters</Text>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setDetails(undefined)}
            >
              Hide content
            </Button>
          </Flex>
          <pre
            style={{
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
              maxHeight: 320,
              overflowY: "auto",
            }}
          >
            {details.preview}
          </pre>
        </Box>
      )}
    </Flex>
  );
}

function HealthPanel({
  health,
  spansReady,
  callsReady,
}: {
  health: TraceHealth;
  spansReady: boolean;
  callsReady: boolean;
}) {
  const stamp = (ms?: number) =>
    ms ? new Date(ms).toLocaleString() : "No sample yet";
  const delay =
    health.loadedAt && health.processedThrough
      ? Math.max(
          0,
          Math.round((health.loadedAt - health.processedThrough) / 1000),
        )
      : null;
  const bad = health.badRequests ?? 0;
  const rejected = health.rejectedSpans ?? 0;
  return (
    <Flex direction="column" gap="2">
      <Heading as="h3" size="md">
        Ingestion Health
      </Heading>
      <Table variant="surface" scrollX>
        <TableHeader>
          <TableRow>
            {[
              "Last received",
              "Last loaded",
              "Estimated delay",
              "Rejected requests",
              "Rejected spans",
            ].map((label) => (
              <TableColumnHeader key={label}>{label}</TableColumnHeader>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>{stamp(health.receivedAt)}</TableCell>
            <TableCell>{stamp(health.loadedAt)}</TableCell>
            <TableCell>{delay === null ? "—" : delay + " s"}</TableCell>
            <TableCell>{bad}</TableCell>
            <TableCell>{rejected}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
      <Text color="text-low">
        Health samples refresh every 15 seconds. Counts are approximate since
        tracking began.{" "}
        {callsReady
          ? "Spans and Model Calls are available in Fact Tables."
          : spansReady
            ? "The Spans Fact Table is ready. Model Calls appears automatically after AI traffic arrives."
            : "Fact Tables appear automatically after traces arrive."}
      </Text>
      {(bad > 0 || rejected > 0) && (
        <Callout status="warning">
          Last rejection on {stamp(health.lastFailureAt)}.{" "}
          {health.missingBodies
            ? health.missingBodies +
              " request bodies were missing. Contact support about delayed processing. "
            : ""}
          Check exporter payload size and OTLP format, then verify the span and
          trace IDs.
        </Callout>
      )}
    </Flex>
  );
}

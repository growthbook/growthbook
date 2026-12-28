import { useState } from "react";
import { Flex, Box } from "@radix-ui/themes";
import { modelCallsQuery, type TraceMapping } from "shared/nativeTraces";
import { useAuth } from "@/services/auth";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import Heading from "@/ui/Heading";
import Table, {
  TableHeader,
  TableBody,
  TableColumnHeader,
  TableRow,
  TableCell,
} from "@/ui/Table";

type Quality = Record<string, string | number>;
const fields = [
  ["user", "User ID attribute"],
  ["conversation", "Conversation ID attribute"],
  ["scope", "Model call instrumentation scope"],
] as const;
const metrics = [
  ["candidates", "Calls"],
  ["repeated_ids", "Calls with repeated IDs"],
  ["missing_users", "Missing user IDs"],
  ["missing_sessions", "Missing conversation IDs"],
  ["missing_usage", "Missing token totals"],
  ["conflicts", "Usage conflicts"],
] as const;

export default function TraceSettings({
  datasourceId,
  initial,
  onSave,
}: {
  datasourceId: string;
  initial: TraceMapping;
  onSave: () => Promise<void>;
}) {
  const { apiCall } = useAuth();
  const [mapping, setMapping] = useState<TraceMapping>(initial);
  const [comparison, setComparison] = useState<Quality[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  async function perform(save: boolean) {
    setBusy(true);
    setError("");
    setSaved(false);
    const desired: TraceMapping = {};
    for (const [key] of fields) {
      const value = mapping[key]?.trim();
      if (value) desired[key] = value;
    }
    try {
      if (save) {
        await apiCall(`/datasources/${datasourceId}/trace-mapping`, {
          method: "POST",
          body: JSON.stringify(desired),
        });
        setComparison(undefined);
        setMapping(desired);
        setSaved(true);
        await onSave();
      } else {
        async function preview(values: TraceMapping) {
          const result = await apiCall<{ results?: Quality[]; error?: string }>(
            "/query/run",
            {
              method: "POST",
              body: JSON.stringify({
                datasourceId,
                query: modelCallsQuery(values, true),
                limit: 1,
              }),
            },
          );
          if (result.error || !result.results?.[0])
            throw new Error(result.error || "No results returned.");
          return result.results[0];
        }
        const current = await preview(initial);
        const next = await preview(desired);
        setComparison([current, next]);
      }
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not update trace settings.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Flex direction="column" gap="3">
      <Heading as="h3" size="md">
        Trace Settings
      </Heading>
      <Text>
        Leave fields blank to use detected IDs and all instrumentation scopes.
        Use a dotted span attribute such as app.user_id to override an ID. If
        two libraries report the same model calls, enter the exact scope of the
        library to count. All spans remain available for inspection.
      </Text>
      <Flex wrap="wrap" gap="3" align="end">
        {fields.map(([key, label]) => (
          <TextField
            key={key}
            label={label}
            disabled={busy}
            value={mapping[key] ?? ""}
            onChange={(e) => {
              setMapping({ ...mapping, [key]: e.target.value });
              setComparison(undefined);
              setSaved(false);
              setError("");
            }}
          />
        ))}
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => perform(false)}
        >
          Preview changes
        </Button>
      </Flex>
      {error && <Callout status="error">{error}</Callout>}
      {saved && (
        <Callout status="success">
          Settings saved. Managed Fact Tables update during the next sync.
        </Callout>
      )}
      {comparison && (
        <>
          <Text>Model calls in the last 24 hours</Text>
          <Table variant="surface" scrollX>
            <TableHeader>
              <TableRow>
                <TableColumnHeader>Mapping</TableColumnHeader>
                {metrics.map(([key, label]) => (
                  <TableColumnHeader key={key}>{label}</TableColumnHeader>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {comparison.map((row, index) => (
                <TableRow key={index}>
                  <TableCell>{index === 0 ? "Current" : "Preview"}</TableCell>
                  {metrics.map(([key]) => (
                    <TableCell key={key}>{row[key]}</TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {Number(comparison[1].repeated_ids) > 0 && (
            <Callout status="warning">
              Multiple spans report the same response ID. Check the
              instrumentation scope before using these calls in Metrics.
            </Callout>
          )}
          {Number(comparison[0].candidates) > 0 &&
            Number(comparison[1].candidates) === 0 && (
              <Callout status="warning">
                This scope would exclude every observed model call.
              </Callout>
            )}
          <Box>
            <Button disabled={busy} onClick={() => perform(true)}>
              Save trace settings
            </Button>
          </Box>
        </>
      )}
    </Flex>
  );
}

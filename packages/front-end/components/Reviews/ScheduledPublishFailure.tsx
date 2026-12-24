import { Box } from "@radix-ui/themes";
import { MarginProps } from "@radix-ui/themes/dist/esm/props/margin.props.js";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";

// The stored error is the publish API's text: "Publish blocked by N gate(s):"
// then a "- [gate-type] summary (retry with …)" line per gate. Readers get
// just the summaries.
export function scheduledPublishFailureReasons(error: string): string[] {
  const lines = error.split("\n");
  if (!/^Publish blocked by \d+ gate\(s\):$/.test(lines[0])) return [error];
  return lines
    .slice(1)
    .map((line) =>
      line
        .replace(/^- \[[^\]]+\] /, "")
        .replace(/ \(retry with "[^"]+": true[^)]*\)$/, "")
        .trim(),
    )
    .filter(Boolean);
}

export default function ScheduledPublishFailure({
  error,
  ...margin
}: { error: string | null | undefined } & MarginProps) {
  const reasons = error ? scheduledPublishFailureReasons(error) : [];
  return (
    <Callout status="error" size="sm" {...margin}>
      <Text weight="semibold">
        The scheduled publish didn&apos;t go through
      </Text>
      {reasons.length === 1 ? (
        <Box>{reasons[0]}</Box>
      ) : reasons.length > 1 ? (
        <Box asChild mt="1" pl="4" mb="0">
          <ul>
            {reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </Box>
      ) : null}
    </Callout>
  );
}

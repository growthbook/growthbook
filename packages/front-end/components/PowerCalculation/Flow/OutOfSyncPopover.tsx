import { Flex } from "@radix-ui/themes";
import { PiWarning } from "react-icons/pi";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Heading from "@/ui/Heading";
import { Popover } from "@/ui/Popover";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import Text from "@/ui/Text";
import { describeOutOfSync, OutOfSyncRow } from "./powerFlowUtils";

export default function OutOfSyncPopover({
  rows,
  days,
  onView,
  onRerun,
  rerunLabel = "Re-run analysis",
  onReset,
}: {
  rows: OutOfSyncRow[];
  days: number | null;
  onView: () => void;
  onRerun?: () => void;
  rerunLabel?: string;
  onReset?: () => void;
}) {
  const { needsRerun, needsExperiment, advice } = describeOutOfSync(
    rows,
    !!onRerun || !!onReset,
  );
  const estimate = days !== null ? `${days}-day estimate` : "estimate";

  return (
    <Popover
      side="bottom"
      align="start"
      contentStyle={{ width: 432 }}
      trigger={
        <Button variant="ghost" size="sm" aria-label="Out of sync details">
          <Badge
            color="amber"
            variant="soft"
            label={
              <Flex align="center" gap="1">
                <PiWarning />
                Out of sync
              </Flex>
            }
          />
        </Button>
      }
      content={
        <Flex direction="column" gap="3">
          <Flex align="center" gap="2">
            <Flex style={{ color: "var(--amber-11)" }}>
              <PiWarning size={18} />
            </Flex>
            <Heading as="h3" size="sm" mb="0">
              Power Analysis vs. Experiment Configuration
            </Heading>
          </Flex>
          <Text>
            These settings differ, so the{" "}
            <Text weight="medium">{estimate}</Text> may be off. {advice}
          </Text>
          <Table variant="surface" size="sm">
            <TableHeader>
              <TableRow>
                <TableColumnHeader>Setting</TableColumnHeader>
                <TableColumnHeader>Analysis</TableColumnHeader>
                <TableColumnHeader>Experiment</TableColumnHeader>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.setting}>
                  <TableCell>{row.setting}</TableCell>
                  <TableCell>{row.analysis}</TableCell>
                  <TableCell>{row.experiment}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Flex justify="between" align="center" gap="3" pt="1">
            <Flex gap="3">
              {needsRerun && onRerun ? (
                <Button variant="outline" size="sm" onClick={onRerun}>
                  {rerunLabel}
                </Button>
              ) : null}
              {needsExperiment && onReset ? (
                <Button variant="outline" size="sm" onClick={onReset}>
                  Reset to experiment
                </Button>
              ) : null}
            </Flex>
            <Button variant="ghost" onClick={onView}>
              View analysis
            </Button>
          </Flex>
        </Flex>
      }
    />
  );
}

import { ReactNode } from "react";
import { Box, Flex, VisuallyHidden } from "@radix-ui/themes";
import { getFactMetricFactTableIds } from "shared/experiments";
import {
  FactMetricInterface,
  FactTableDefinition,
} from "shared/types/fact-table";
import Text from "@/ui/Text";
import UITooltip from "@/ui/Tooltip";
import { pluralize } from "@/services/factTableColumns";
import { useMetricUsage } from "@/hooks/useMetricUsage";

export const ARCHIVED_METRIC_REASON = "This metric is archived.";

export function getArchivedFactMetricReason(
  metric: FactMetricInterface,
  getFactTableById: (id: string) => FactTableDefinition | null,
): string {
  const archivedFactTable = metric.archived
    ? null
    : getFactMetricFactTableIds(metric)
        .map((id) => getFactTableById(id))
        .find((ft) => ft?.archived);
  return archivedFactTable
    ? `The fact table "${archivedFactTable.name}" is archived.`
    : ARCHIVED_METRIC_REASON;
}

// A menu option with the muted count of experiments that use it, when used.
// The count is left off the selected value (react-select's "value" context).
export function OptionWithUsage({
  id,
  context,
  children,
}: {
  id: string;
  context: string;
  children: ReactNode;
}) {
  const { usage } = useMetricUsage();
  const usageCount =
    context !== "value" ? usage?.get(id)?.usageCount : undefined;
  if (!usageCount) return <>{children}</>;
  return (
    <Flex align="center" justify="between" gap="2" width="100%" minWidth="0">
      <Box minWidth="0">{children}</Box>
      <Box flexShrink="0" aria-hidden>
        <Text size="sm" color="text-low">
          {usageCount}
        </Text>
      </Box>
      <VisuallyHidden>{pluralize(usageCount, "experiment")}</VisuallyHidden>
    </Flex>
  );
}

// The name truncates before the suffix so "(archived)" is never clipped.
// `tooltip` is for single selects, which don't render option tooltips.
export function ArchivedLabel({
  archived,
  alignRight,
  tooltip,
  children,
}: {
  archived?: boolean;
  alignRight?: boolean;
  tooltip?: ReactNode;
  children: ReactNode;
}) {
  if (!archived) return <>{children}</>;
  const label = (
    <Flex
      align="center"
      gap="2"
      justify={alignRight ? "between" : "start"}
      width={alignRight ? "100%" : undefined}
      minWidth="0"
    >
      <Box
        minWidth="0"
        overflow="hidden"
        style={{ textOverflow: "ellipsis", whiteSpace: "nowrap" }}
      >
        {children}
      </Box>
      <Box flexShrink="0">
        <Text size="sm" color="text-low">
          (archived)
        </Text>
      </Box>
    </Flex>
  );
  return tooltip ? (
    <UITooltip content={tooltip} side="right">
      {label}
    </UITooltip>
  ) : (
    label
  );
}

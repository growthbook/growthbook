import { CSSProperties, ReactNode } from "react";
import { Box } from "@radix-ui/themes";
import { TableCell, TableColumnHeader } from "@/ui/Table";
import { OfficialBadge } from "@/components/Metrics/MetricName";

type ManagedBy = React.ComponentProps<typeof OfficialBadge>["managedBy"];

// A list's leading column for the Official badge: as wide as the badge, so
// names line up down the list whether or not a row has one. The 1px width
// keeps it out of the table's spare width, which an auto-layout table
// otherwise shares with every column.
const columnStyle: CSSProperties = {
  width: 1,
  whiteSpace: "nowrap",
  paddingLeft: "var(--space-3)",
  paddingRight: 0,
};

// The name column that follows sits a word space from the badge, in the
// header as in the rows.
export const officialNameCellStyle: CSSProperties = { paddingLeft: 6 };

// A list shows the column only when one of its items is official. Pass the
// whole list, not the filtered page, so the column doesn't come and go.
export function hasOfficialItem(
  items: readonly { managedBy?: ManagedBy }[],
): boolean {
  return items.some((item) => !!item.managedBy);
}

export function OfficialColumnHeader() {
  return (
    <TableColumnHeader style={columnStyle}>
      <span className="sr-only">Official</span>
    </TableColumnHeader>
  );
}

export function OfficialCell({
  type,
  managedBy,
  children,
}: {
  type: string;
  managedBy?: ManagedBy;
  // Replaces the badge, for a list with its own indicator.
  children?: ReactNode;
}) {
  return (
    <TableCell
      style={{
        ...columnStyle,
        verticalAlign: "middle",
        paddingBlock: "var(--space-2)",
        lineHeight: 1,
      }}
    >
      {/* Cancels the badge's own trailing margin. */}
      <Box style={{ display: "inline-flex", marginRight: -4 }}>
        {children ?? <OfficialBadge type={type} managedBy={managedBy} />}
      </Box>
    </TableCell>
  );
}

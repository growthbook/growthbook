import { ReactNode, useRef } from "react";
import { Flex } from "@radix-ui/themes";
import clsx from "clsx";
import { FeatureValueType } from "shared/types/feature";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import ScrollArea, { pinnedTo } from "@/ui/ScrollArea";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { useIsOverflowingX } from "@/hooks/useIsOverflowing";
import styles from "./PrerequisiteTable.module.scss";

// Wide enough for an environment's name and its status, before they truncate.
const ENVIRONMENT_COLUMN_WIDTH = 96;
const NAME_COLUMN_WIDTH = 180;
const TYPE_COLUMN_WIDTH = 80;
const DEFAULT_COLUMN_WIDTH = 160;

type PrerequisiteTableRow = {
  key: string | number;
  name: ReactNode;
  details: { valueType: FeatureValueType; defaultValue: ReactNode };
  state: (environment: string) => ReactNode;
};

function EnvironmentColumnName({ env }: { env: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const truncated = useIsOverflowingX(ref);
  return (
    <Tooltip content={env} enabled={truncated}>
      <div
        ref={ref}
        className={styles.environmentColumnName}
        style={{ maxWidth: ENVIRONMENT_COLUMN_WIDTH - 16 }}
      >
        {env}
      </div>
    </Tooltip>
  );
}

export default function PrerequisiteTable({
  rows,
  environments,
}: {
  rows: PrerequisiteTableRow[];
  environments: string[];
}) {
  // The name stays put, shadowing what scrolls under it.
  const nameCell = {
    className: clsx(styles.pinned, pinnedTo.left),
    style: { left: 0, width: NAME_COLUMN_WIDTH },
  };
  return (
    <ScrollArea
      direction="horizontal"
      gutter
      wheelScrollsSideways="area"
      // The pinned columns shadow what scrolls under them; the far end fades.
      edgeCue="fade"
      skipEdges={["left"]}
    >
      {/* Its columns' width: stretched, they'd spread across the area. */}
      <div
        style={{
          width:
            NAME_COLUMN_WIDTH +
            TYPE_COLUMN_WIDTH +
            DEFAULT_COLUMN_WIDTH +
            environments.length * ENVIRONMENT_COLUMN_WIDTH,
        }}
      >
        <Table variant="ghost" size="sm" className={styles.table}>
          <TableHeader>
            <TableRow>
              <TableColumnHeader {...nameCell}>Feature</TableColumnHeader>
              <TableColumnHeader style={{ width: TYPE_COLUMN_WIDTH }}>
                Type
              </TableColumnHeader>
              <TableColumnHeader style={{ width: DEFAULT_COLUMN_WIDTH }}>
                Default value
              </TableColumnHeader>
              {environments.map((env) => (
                <TableColumnHeader
                  key={env}
                  justify="center"
                  style={{ width: ENVIRONMENT_COLUMN_WIDTH }}
                >
                  <EnvironmentColumnName env={env} />
                </TableColumnHeader>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.key}>
                <TableCell {...nameCell}>
                  <Flex align="center" gap="2" minWidth="0">
                    {row.name}
                  </Flex>
                </TableCell>
                <TableCell>
                  <Text color="text-mid">
                    {row.details.valueType === "json"
                      ? "JSON"
                      : row.details.valueType}
                  </Text>
                </TableCell>
                <TableCell>{row.details.defaultValue}</TableCell>
                {environments.map((env) => (
                  <TableCell key={env} justify="center">
                    <Flex justify="center">{row.state(env)}</Flex>
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </ScrollArea>
  );
}

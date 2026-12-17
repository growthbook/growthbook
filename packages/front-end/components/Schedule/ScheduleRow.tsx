// Layout-only primitive for a schedule "Start"/"End" row: a fixed-width label
// column plus a slot for the row's controls (a SelectField and, conditionally, a
// DatePicker or relative-offset inputs). Callers keep their own state wiring;
// this only owns the row chrome so the layout tokens live in one place.

import { Box, Flex } from "@radix-ui/themes";
import { ReactNode } from "react";
import Text from "@/ui/Text";

const SCHEDULE_LABEL_COL_WIDTH = 70;
const SCHEDULE_ROW_MIN_HEIGHT = 54;

export default function ScheduleRow({
  label,
  labelColor,
  labelWidth = SCHEDULE_LABEL_COL_WIDTH,
  footer,
  children,
}: {
  label: string;
  labelColor?: "text-high";
  labelWidth?: number;
  // A message about the row's controls, set under them.
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Box>
      <Flex
        align="center"
        gap="3"
        py="2"
        style={{ minHeight: SCHEDULE_ROW_MIN_HEIGHT }}
      >
        <Box flexShrink="0" style={{ width: labelWidth }}>
          <Text as="label" color={labelColor} weight="medium" mb="0">
            {label}
          </Text>
        </Box>
        {children}
      </Flex>
      {footer ? (
        <Flex gap="3" pb="2">
          <Box flexShrink="0" style={{ width: labelWidth }} />
          <Box>{footer}</Box>
        </Flex>
      ) : null}
    </Box>
  );
}

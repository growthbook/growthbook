import { ReactElement, ReactNode } from "react";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { RadixTheme } from "@/services/RadixTheme";

export default function StateTooltip({
  content,
  children,
}: {
  content: ReactNode;
  children: ReactElement;
}) {
  return (
    <Tooltip
      side="top"
      content={
        // Tooltips are dark on light and light on dark, so state colors flip.
        <RadixTheme flip hasBackground={false}>
          <Text as="div" size="sm" color="text-high">
            {content}
          </Text>
        </RadixTheme>
      }
    >
      {children}
    </Tooltip>
  );
}

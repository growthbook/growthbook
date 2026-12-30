import { ReactElement, ReactNode } from "react";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { RadixTheme } from "@/services/RadixTheme";

// Tooltips are dark on light and light on dark, so state colors flip.
export function StateTooltipContent({ children }: { children: ReactNode }) {
  return (
    <RadixTheme flip hasBackground={false}>
      <Text as="div" size="sm" color="text-high">
        {children}
      </Text>
    </RadixTheme>
  );
}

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
      content={<StateTooltipContent>{content}</StateTooltipContent>}
    >
      {children}
    </Tooltip>
  );
}

import { createContext, type ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";

// Whether filter menus show their options in place, instead of in a dropdown.
export const FiltersLaidOut = createContext(false);

export function LaidOutFilter({
  label,
  wide = false,
  children,
}: {
  label: string;
  // Takes the sheet's full width, for a list in two columns.
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <Flex
      direction="column"
      gap="2"
      role="group"
      aria-label={label}
      style={wide ? { gridColumn: "1 / -1" } : undefined}
    >
      <Text weight="semibold">{label}</Text>
      {children}
    </Flex>
  );
}

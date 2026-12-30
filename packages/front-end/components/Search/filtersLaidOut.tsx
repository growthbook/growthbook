import {
  createContext,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Box, Flex } from "@radix-ui/themes";
import Collapse, { CollapseTrigger } from "@/ui/Collapse";
import Text from "@/ui/Text";
import styles from "./CollapsibleFilters.module.scss";

// Whether filter menus are sections of a sheet, instead of dropdowns.
export const FiltersLaidOut = createContext(false);

// As long as Collapse takes to open.
const OPEN_MS = 200;

// One filter in the sheet: its name and what's chosen, over its options.
export function LaidOutFilter({
  label,
  chosen,
  children,
}: {
  label: string;
  chosen: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const section = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(
      () =>
        section.current?.scrollIntoView({
          block: "nearest",
          behavior: "smooth",
        }),
      OPEN_MS,
    );
    return () => clearTimeout(timer);
  }, [open]);
  return (
    <div
      ref={section}
      role="group"
      aria-label={label}
      className={styles.section}
    >
      <CollapseTrigger open={open} onOpenChange={setOpen}>
        <Flex align="center" gap="3" minHeight="44px" minWidth="0">
          <Text weight="medium">{label}</Text>
          {chosen && (
            <Text color="text-mid" truncate>
              {chosen}
            </Text>
          )}
        </Flex>
      </CollapseTrigger>
      <Collapse open={open} duration={OPEN_MS}>
        <Box pt="1" pb="4">
          <Flex direction="column" gap="3">
            {children}
          </Flex>
        </Box>
      </Collapse>
    </div>
  );
}

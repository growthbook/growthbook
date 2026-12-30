import { type ReactNode, useState } from "react";
import { Flex, FlexProps, IconButton } from "@radix-ui/themes";
import { PiSlidersHorizontal, PiX } from "react-icons/pi";
import { PHONE_QUERY } from "@/components/Layout/constants";
import useMediaQuery from "@/hooks/useMediaQuery";
import BottomSheet from "@/ui/BottomSheet";
import Button from "@/ui/Button";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import { FiltersLaidOut } from "./filtersLaidOut";
import styles from "./CollapsibleFilters.module.scss";
import rowStyles from "./SearchFilterRow.module.scss";

// A list's filter menus: a row of them, or on a phone a button inside
// the search box (see SearchFilterRow) that opens a sheet of them.
export default function CollapsibleFilters({
  active,
  onClear,
  justify,
  sort,
  children,
}: {
  active: boolean;
  onClear: () => void;
  // How the row of menus lines up once it wraps.
  justify?: FlexProps["justify"];
  // Last in the row, first in the sheet.
  sort?: ReactNode;
  children: ReactNode;
}) {
  const phone = useMediaQuery(PHONE_QUERY);
  const [open, setOpen] = useState(false);

  if (!phone) {
    return (
      <Flex gapX="5" gapY="2" align="center" wrap="wrap" justify={justify}>
        {children}
        {sort}
      </Flex>
    );
  }
  return (
    <>
      {active && (
        <span className={rowStyles.clear}>
          <IconButton
            variant="ghost"
            color="gray"
            size="1"
            aria-label="Clear filters"
            onClick={onClear}
          >
            <PiX />
          </IconButton>
        </span>
      )}
      <span className={rowStyles.trigger}>
        <BottomSheet
          open={open}
          onOpenChange={setOpen}
          title="Filters"
          trigger={
            <Button
              variant="soft"
              color="gray"
              size="sm"
              aria-label={active ? "Filters, some applied" : "Filters"}
              icon={<PiSlidersHorizontal />}
            >
              Filters
            </Button>
          }
        >
          <Flex direction="column">
            <Flex align="center" justify="between" className={styles.header}>
              <Heading as="h2" size="md">
                Filters
              </Heading>
              {active && <Link onClick={onClear}>Clear all</Link>}
            </Flex>
            <FiltersLaidOut.Provider value={true}>
              {sort}
              {children}
            </FiltersLaidOut.Provider>
            <Flex direction="column" className={styles.footer}>
              <Button onClick={() => setOpen(false)}>Done</Button>
            </Flex>
          </Flex>
        </BottomSheet>
        {active && <span className={rowStyles.dot} />}
      </span>
    </>
  );
}

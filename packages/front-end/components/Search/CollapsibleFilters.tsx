import { type ReactNode, useState } from "react";
import { Flex, Grid } from "@radix-ui/themes";
import { PiSlidersHorizontal } from "react-icons/pi";
import { PHONE_QUERY } from "@/components/Layout/constants";
import useMediaQuery from "@/hooks/useMediaQuery";
import Badge from "@/ui/Badge";
import BottomSheet from "@/ui/BottomSheet";
import Button from "@/ui/Button";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import { FiltersLaidOut } from "./filtersLaidOut";

// A list's filter menus: a row of them, or on a phone a Filters button that
// opens a sheet with every menu's options laid out.
export default function CollapsibleFilters({
  activeCount,
  onClear,
  children,
}: {
  activeCount: number;
  onClear: () => void;
  children: ReactNode;
}) {
  const phone = useMediaQuery(PHONE_QUERY);
  const [open, setOpen] = useState(false);

  if (!phone) {
    return (
      <Flex gapX="5" gapY="3" align="center" wrap="wrap">
        {children}
      </Flex>
    );
  }
  return (
    <BottomSheet
      open={open}
      onOpenChange={setOpen}
      title="Filters"
      trigger={
        <Button variant="outline" color="gray" icon={<PiSlidersHorizontal />}>
          <Flex align="center" gap="2">
            Filters
            {activeCount > 0 && (
              <Badge
                color="violet"
                variant="solid"
                radius="full"
                label={String(activeCount)}
              />
            )}
          </Flex>
        </Button>
      }
    >
      <Flex direction="column" gap="5">
        <Flex align="center" justify="between">
          <Heading as="h2" size="md">
            Filters
          </Heading>
          {activeCount > 0 && <Link onClick={onClear}>Clear all</Link>}
        </Flex>
        <FiltersLaidOut.Provider value={true}>
          <Grid columns="2" gapX="4" gapY="5">
            {children}
          </Grid>
        </FiltersLaidOut.Provider>
        <Button onClick={() => setOpen(false)}>Done</Button>
      </Flex>
    </BottomSheet>
  );
}

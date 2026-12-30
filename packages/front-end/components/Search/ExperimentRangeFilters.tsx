import { ComponentProps } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Field from "@/components/Forms/Field";
import { PHONE_QUERY } from "@/components/Layout/constants";
import useMediaQuery from "@/hooks/useMediaQuery";
import DateRangeFilter from "./DateRangeFilter";
import ExperimentSearchFilters from "./ExperimentSearchFilters";
import SearchFilterRow from "./SearchFilterRow";

// Search, dates and filters for a list of past experiments. A phone keeps the
// dates with the filters, so the search box has the row.
export default function ExperimentRangeFilters({
  range,
  ...filters
}: {
  range: ComponentProps<typeof DateRangeFilter>;
} & Omit<ComponentProps<typeof ExperimentSearchFilters>, "children">) {
  const phone = useMediaQuery(PHONE_QUERY);
  const search = (
    <Field
      placeholder="Search..."
      type="search"
      {...filters.searchInputProps}
    />
  );
  if (phone) {
    return (
      <SearchFilterRow
        search={search}
        filters={
          <ExperimentSearchFilters {...filters}>
            <DateRangeFilter {...range} />
          </ExperimentSearchFilters>
        }
      />
    );
  }
  return (
    <>
      <Flex align="center" gap="4" mb="3" justify="between">
        <Box flexBasis="60%" flexShrink="1" minWidth="160px">
          {search}
        </Box>
        <DateRangeFilter {...range} />
      </Flex>
      <Box p="2">
        <ExperimentSearchFilters {...filters} />
      </Box>
    </>
  );
}

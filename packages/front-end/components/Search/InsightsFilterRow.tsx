import { ComponentProps } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Field from "@/components/Forms/Field";
import { PHONE_QUERY } from "@/components/Layout/constants";
import useMediaQuery from "@/hooks/useMediaQuery";
import Link from "@/ui/Link";
import ExperimentSearchFilters from "./ExperimentSearchFilters";
import SearchFilterRow from "./SearchFilterRow";

export default function InsightsFilterRow(
  props: Pick<
    ComponentProps<typeof ExperimentSearchFilters>,
    "searchInputProps" | "syntaxFilters" | "setSearchValue" | "experiments"
  >,
) {
  const { searchInputProps, syntaxFilters, setSearchValue } = props;
  const phone = useMediaQuery(PHONE_QUERY);
  const field = (
    <Field placeholder="Search..." type="search" {...searchInputProps} />
  );
  return (
    <SearchFilterRow
      mb="4"
      searchMaxWidth="400px"
      search={
        phone ? (
          field
        ) : (
          <Flex align="center" gap="3">
            <Box flexBasis="300px" flexShrink="1" minWidth="0">
              {field}
            </Box>
            {(syntaxFilters.length > 0 || !!searchInputProps.value) && (
              <Link
                size="sm"
                onClick={() => setSearchValue("")}
                style={{ whiteSpace: "nowrap" }}
              >
                Clear filters
              </Link>
            )}
          </Flex>
        )
      }
      filters={<ExperimentSearchFilters {...props} showStatusFilter={false} />}
    />
  );
}

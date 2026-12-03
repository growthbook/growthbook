import { FC } from "react";
import { Flex } from "@radix-ui/themes";
import {
  BaseSearchFiltersProps,
  FilterDropdown,
  useSearchFiltersBase,
} from "@/components/Search/SearchFilters";

const DimensionSearchFilters: FC<
  BaseSearchFiltersProps & { identifierTypes: string[] }
> = ({ searchInputProps, syntaxFilters, setSearchValue, identifierTypes }) => {
  const { dropdownFilterOpen, setDropdownFilterOpen, updateQuery } =
    useSearchFiltersBase({ searchInputProps, syntaxFilters, setSearchValue });

  return (
    <Flex gap="5" align="center" wrap="wrap">
      <FilterDropdown
        filter="source"
        heading="Source"
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        items={[
          {
            name: "Assignment Query",
            id: "assignment",
            searchValue: "assignment",
          },
          { name: "SQL", id: "sql", searchValue: "sql" },
        ]}
        updateQuery={updateQuery}
      />
      <FilterDropdown
        filter="identifier"
        heading="Identifier type"
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        items={identifierTypes.map((t) => ({ name: t, id: t, searchValue: t }))}
        updateQuery={updateQuery}
      />
    </Flex>
  );
};

export default DimensionSearchFilters;

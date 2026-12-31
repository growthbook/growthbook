import { FC } from "react";
import CollapsibleFilters from "@/components/Search/CollapsibleFilters";
import {
  BaseSearchFiltersProps,
  FilterDropdown,
  useSearchFiltersBase,
} from "@/components/Search/SearchFilters";

const DimensionSearchFilters: FC<
  BaseSearchFiltersProps & { identifierTypes: string[] }
> = ({ searchInputProps, syntaxFilters, setSearchValue, identifierTypes }) => {
  const {
    dropdownFilterOpen,
    setDropdownFilterOpen,
    updateQuery,
    collapsible,
  } = useSearchFiltersBase({ searchInputProps, syntaxFilters, setSearchValue });

  return (
    <CollapsibleFilters {...collapsible}>
      <FilterDropdown
        filter="type"
        heading="Type"
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        items={[
          { name: "Exposure", id: "exposure", searchValue: "exposure" },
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
    </CollapsibleFilters>
  );
};

export default DimensionSearchFilters;

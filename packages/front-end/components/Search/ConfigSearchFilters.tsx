import { FC, useMemo } from "react";
import { useNotificationCenter } from "@/components/Notifications/useNotificationCenter";
import CollapsibleFilters from "@/components/Search/CollapsibleFilters";
import {
  BaseSearchFiltersProps,
  FilterDropdown,
  useSearchFiltersBase,
} from "@/components/Search/SearchFilters";
import { useUser } from "@/services/UserContext";

const ConfigSearchFilters: FC<
  BaseSearchFiltersProps & {
    configs: { owner?: string; archived?: boolean }[];
    hasArchived: boolean;
  }
> = ({
  searchInputProps,
  syntaxFilters,
  setSearchValue,
  configs,
  hasArchived,
}) => {
  const notificationCenter = useNotificationCenter();
  const {
    dropdownFilterOpen,
    setDropdownFilterOpen,
    project,
    projects,
    updateQuery,
    collapsible,
  } = useSearchFiltersBase({ searchInputProps, syntaxFilters, setSearchValue });
  const { getOwnerDisplay } = useUser();

  const owners = useMemo(() => {
    const set = new Set<string>();
    configs.forEach((c) => {
      if (c.owner) set.add(getOwnerDisplay(c.owner));
    });
    return Array.from(set).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" }),
    );
  }, [configs, getOwnerDisplay]);

  return (
    <CollapsibleFilters {...collapsible}>
      {!project && (
        <FilterDropdown
          filter="project"
          syntaxFilters={syntaxFilters}
          open={dropdownFilterOpen}
          setOpen={setDropdownFilterOpen}
          items={projects.map((p) => ({
            name: p.name,
            id: p.id,
            searchValue: p.name,
          }))}
          updateQuery={updateQuery}
          menuPlacement="end"
        />
      )}
      <FilterDropdown
        filter="owner"
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        items={owners.map((o) => ({ name: o, id: o, searchValue: o }))}
        updateQuery={updateQuery}
        menuPlacement="end"
      />
      <FilterDropdown
        filter="more"
        heading="More"
        menuLabel={null}
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        items={[
          ...(notificationCenter
            ? [
                {
                  id: "watched",
                  name: "Watched Configs",
                  filter: "is",
                  searchValue: "watched",
                },
              ]
            : []),
          {
            id: "archived",
            name: "Archived Configs",
            filter: "is",
            searchValue: "archived",
            disabled: !hasArchived,
          },
          {
            id: "draft",
            name: "Has active draft",
            filter: "has",
            searchValue: "draft",
          },
        ]}
        updateQuery={updateQuery}
        menuPlacement="end"
      />
    </CollapsibleFilters>
  );
};

export default ConfigSearchFilters;

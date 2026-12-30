import React, { FC, ReactNode, useMemo } from "react";
import { MetricTableItem } from "@/components/Metrics/MetricsList";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import Tag from "@/components/Tags/Tag";
import CollapsibleFilters from "@/components/Search/CollapsibleFilters";
import {
  BaseSearchFiltersProps,
  FilterDropdown,
  useSearchFiltersBase,
} from "@/components/Search/SearchFilters";

const MetricSearchFilters: FC<
  BaseSearchFiltersProps & {
    combinedMetrics: MetricTableItem[];
    sortMenu?: ReactNode;
  }
> = ({
  searchInputProps,
  syntaxFilters,
  combinedMetrics,
  setSearchValue,
  sortMenu,
}) => {
  const {
    dropdownFilterOpen,
    setDropdownFilterOpen,
    projects,
    updateQuery,
    collapsible,
  } = useSearchFiltersBase({
    searchInputProps,
    syntaxFilters,
    setSearchValue,
  });
  const { datasources } = useDefinitions();
  const { getOwnerDisplay } = useUser();

  // Metric specific state
  const availableTags = useMemo(() => {
    const availableTags: string[] = [];
    combinedMetrics.forEach((item) => {
      if (item.tags) {
        item.tags.forEach((tag) => {
          if (!availableTags.includes(tag)) {
            availableTags.push(tag);
          }
        });
      }
    });
    return availableTags;
  }, [combinedMetrics]);

  const owners = useMemo(() => {
    const owners = new Set<string>();
    combinedMetrics.forEach((m) => {
      if (m.owner) {
        owners.add(getOwnerDisplay(m.owner));
      }
    });
    return Array.from(owners).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" }),
    );
  }, [combinedMetrics, getOwnerDisplay]);

  const hasArchivedMetrics = combinedMetrics.some((m) => m.archived);
  const metricTypes = [
    "ratio",
    "binomial",
    "proportion",
    "mean",
    "duration",
    "revenue",
    "count",
    "funnel",
    "compound",
  ];

  return (
    <CollapsibleFilters {...collapsible} sort={sortMenu}>
      <FilterDropdown
        filter="datasource"
        heading="Data Source"
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        items={datasources.map((d) => {
          return { name: d.name, id: d.id, searchValue: d.name };
        })}
        updateQuery={updateQuery}
      />
      <FilterDropdown
        filter="project"
        heading="Project"
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        items={projects.map((p) => {
          return { name: p.name, id: p.id, searchValue: p.name };
        })}
        updateQuery={updateQuery}
      />
      <FilterDropdown
        filter="owner"
        heading="Owner"
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        items={owners.map((o) => {
          return { name: o, id: o, searchValue: o };
        })}
        updateQuery={updateQuery}
      />
      <FilterDropdown
        filter="tag"
        heading="Tag"
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        items={availableTags.map((t) => {
          return {
            name: <Tag tag={t} key={t} skipMargin={true} variant="dot" />,
            id: t,
            searchValue: t,
          };
        })}
        updateQuery={updateQuery}
      />
      <FilterDropdown
        filter="type"
        heading="Type"
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        items={metricTypes.map((t) => {
          return { name: t, id: t, searchValue: t };
        })}
        updateQuery={updateQuery}
      />

      <FilterDropdown
        filter="more"
        heading="More"
        menuLabel={null}
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        items={[
          {
            id: "official",
            name: "Official metrics",
            filter: "is",
            searchValue: "official",
          },
          {
            id: "archived",
            name: "Archived metrics",
            filter: "is",
            searchValue: "archived",
            disabled: !hasArchivedMetrics,
          },
          {
            id: "fact",
            name: "Fact metric",
            filter: "is",
            searchValue: "fact",
            negated: false,
          },
          {
            id: "non-fact",
            name: "Non-fact metric",
            filter: "is",
            searchValue: "fact",
            negated: true,
          },
        ]}
        updateQuery={updateQuery}
      />
    </CollapsibleFilters>
  );
};

export default MetricSearchFilters;

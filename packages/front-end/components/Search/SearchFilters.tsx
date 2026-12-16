import {
  ChangeEvent,
  FC,
  Fragment,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { FaAngleDown, FaAngleUp, FaCheck } from "react-icons/fa";
import { useDefinitions } from "@/services/DefinitionsContext";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/ui/DropdownMenu";
import { SearchTermFilterOperator, SyntaxFilter } from "@/services/search";
import Field from "@/components/Forms/Field";
import OverflowText from "@/components/Experiment/TabbedPage/OverflowText";
import Checkbox from "@/ui/Checkbox";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import { FiltersLaidOut, LaidOutFilter } from "./filtersLaidOut";

const USE_SEARCH_BOX = true;

// Serialize a parsed filter back into `field:[!][op]v1,v2` search-string syntax.
// Exported so other filter UIs (e.g. SidebarExperimentFilters) reuse the same
// round-trip format instead of re-implementing it.
export function filterToString(filter: SyntaxFilter): string {
  return (
    filter.field +
    ":" +
    (filter.negated ? "!" : "") +
    filter.operator +
    filter.values
      // Quote values containing spaces (token separators) or commas (value
      // separators) so they round-trip through the parser as a single value.
      .map((v) => (v.includes(" ") || v.includes(",") ? '"' + v + '"' : v))
      .join(",")
  );
}

// Regex matching one serialized filter token (`field:[!][op]values`) in the
// raw search string. The prefix is regex-escaped (operators like `^` are regex
// metacharacters), and a negative lookahead keeps a plain `field:` pattern
// from also swallowing `field:!...` / `field:>...` tokens for the same field.
function filterTokenRegex(filter: SyntaxFilter): RegExp {
  const prefix = (
    filter.field +
    ":" +
    (filter.negated ? "!" : "") +
    filter.operator
  ).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const guard = filter.operator
    ? ""
    : filter.negated
      ? "(?![><^~=])"
      : "(?![!><^~=])";
  return new RegExp(`${prefix}${guard}(?:"[^"]*"|[^\\s])*`, "g");
}

// Common interfaces
export interface SearchFiltersItem {
  id: string;
  name: string | JSX.Element;
  // The name in words, when it's an element and the search value won't do.
  text?: string;
  searchValue: string;
  operator?: SearchTermFilterOperator;
  negated?: boolean;
  filter?: string;
  hr?: boolean;
  // Grouped under this name, with the items beside it that share it.
  section?: string;
  disabled?: boolean;
}

export interface BaseSearchFiltersProps {
  searchInputProps: {
    value: string;
    onChange: (e: ChangeEvent<HTMLInputElement>) => void;
  };
  syntaxFilters: SyntaxFilter[];
  setSearchValue: (value: string) => void;
}

export const FilterHeading: FC<{
  heading: string;
  open: boolean;
}> = ({ heading, open }) => {
  return (
    <IconButton
      variant="ghost"
      color="gray"
      radius="small"
      size="3"
      highContrast
    >
      <Flex gap="2" align="center">
        <Flex gap="0" align="center">
          {heading}
        </Flex>
        {open ? <FaAngleUp /> : <FaAngleDown />}
      </Flex>
    </IconButton>
  );
};

export const FilterItem: FC<{
  item: string | JSX.Element;
  exists: boolean;
}> = ({ item, exists }) => {
  return (
    <Box className="position-relative">
      {exists ? (
        <Box
          className="position-absolute"
          style={{ left: "-2px", fontSize: "0.8rem" }}
        >
          <FaCheck />{" "}
        </Box>
      ) : (
        ""
      )}
      <Box pl="4">
        {typeof item === "string" ? <OverflowText>{item}</OverflowText> : item}
      </Box>
    </Box>
  );
};

// More options than this get a search box, and in a phone's sheet only the
// first few show until asked for.
const LONG_LIST = 10;

// Names the options after it, inside a filter menu.
export function FilterSection({
  label,
  first = false,
}: {
  label: string;
  first?: boolean;
}) {
  if (useContext(FiltersLaidOut)) {
    return (
      <Text color="text-mid" weight="medium">
        {label}
      </Text>
    );
  }
  return (
    <>
      {first ? null : <DropdownMenuSeparator />}
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
    </>
  );
}

export const FilterDropdown: FC<{
  filter: string;
  items?: SearchFiltersItem[];
  syntaxFilters: SyntaxFilter[];
  open: string;
  setOpen: (value: string) => void;
  updateQuery: (filter: SyntaxFilter) => void;
  operator?: string;
  heading?: string;
  // What's chosen, after the heading on the menu's button.
  summary?: string;
  // The menu's first line; null for none.
  menuLabel?: string | null;
  menuPlacement?: "start" | "center" | "end";
  // Rows of the menu's own, after its items, and what's chosen in them.
  children?: ReactNode;
  chosen?: string[];
}> = ({
  filter,
  items = [],
  open,
  setOpen,
  updateQuery,
  syntaxFilters,
  operator = "",
  heading,
  summary,
  menuLabel,
  menuPlacement = "start",
  children,
  chosen = [],
}) => {
  const laidOut = useContext(FiltersLaidOut);
  const [filterSearch, setFilterSearch] = useState<string>("");
  const [showAll, setShowAll] = useState(false);
  const filterLabel =
    heading ?? filter.charAt(0).toUpperCase() + filter.slice(1);
  // A list in sections is a fixed set, not one that grows with use.
  const showSearchFilter =
    USE_SEARCH_BOX && items.length > LONG_LIST && !items.some((i) => i.section);
  const filteredItems = useMemo(() => {
    if (!filterSearch) return items;
    const query = filterSearch.toLowerCase();
    return items.filter((i) => {
      const haystack = typeof i.name === "string" ? i.name : i.searchValue;
      return haystack.toLowerCase().includes(query);
    });
  }, [items, filterSearch]);

  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (laidOut) return;
    if (open !== filter) {
      setFilterSearch("");
      return;
    }

    if (!showSearchFilter) return;

    const focusTimer = setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
    return () => clearTimeout(focusTimer);
  }, [filter, laidOut, open, showSearchFilter]);

  const searchField = showSearchFilter && (
    <Field
      size="legacy"
      ref={inputRef}
      value={filterSearch}
      onChange={(e) => setFilterSearch(e.target.value)}
      type="search"
      placeholder={`Search ${filterLabel}`}
      aria-label={`Search ${filterLabel} filters`}
      onKeyDown={(e) => {
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") {
          e.stopPropagation();
        }
      }}
    />
  );
  const isChosen = (i: SearchFiltersItem) =>
    doesFilterExistInSearch({
      syntaxFilters,
      field: i.filter ?? filter,
      value: i.searchValue,
      operator: i.operator ?? operator,
      negated: i.negated,
    });
  const toggle = (i: SearchFiltersItem) =>
    updateQuery({
      field: i.filter ?? filter,
      values: [i.searchValue],
      operator: i.operator ?? "",
      negated: i.negated ?? false,
    });
  const startsSection = (list: SearchFiltersItem[], index: number) =>
    list[index].section !== undefined &&
    list[index].section !== list[index - 1]?.section;

  if (laidOut) {
    // Nothing to pick from, as a menu would only show when opened.
    if (!items.length && !children) return null;
    const previewing = showSearchFilter && !showAll && !filterSearch;
    const shown = previewing
      ? items.filter((i, index) => index < LONG_LIST || isChosen(i))
      : filteredItems;
    const names = items
      .filter(isChosen)
      .map((i) =>
        typeof i.name === "string" ? i.name : (i.text ?? i.searchValue),
      );
    return (
      <LaidOutFilter
        label={filterLabel}
        chosen={[...names, ...chosen].join(", ")}
      >
        {searchField}
        {shown.map((i, index) => (
          <Fragment key={i.id}>
            {startsSection(shown, index) && (
              <FilterSection label={i.section ?? ""} />
            )}
            <Checkbox
              label={typeof i.name === "string" ? i.name : <>{i.name}</>}
              weight="regular"
              disabled={i.disabled}
              value={isChosen(i)}
              setValue={() => toggle(i)}
            />
          </Fragment>
        ))}
        {previewing && shown.length < items.length && (
          <Link onClick={() => setShowAll(true)}>Show all {items.length}</Link>
        )}
        {children}
      </LaidOutFilter>
    );
  }

  const firstLine =
    menuLabel === undefined ? `Filter by ${filterLabel}` : menuLabel;
  return (
    <DropdownMenu
      trigger={FilterHeading({
        heading: summary ? `${filterLabel}: ${summary}` : filterLabel,
        open: open === filter,
      })}
      variant="soft"
      open={open === filter}
      menuPlacement={menuPlacement}
      onOpenChange={(o) => {
        setOpen(o ? filter : "");
      }}
    >
      {firstLine && <DropdownMenuLabel>{firstLine}</DropdownMenuLabel>}
      {searchField && (
        <Box px="2" pb="1" style={{ maxWidth: "250px" }}>
          {searchField}
        </Box>
      )}
      {filteredItems.map((i, index) => (
        <Fragment key={i.id}>
          {i.hr && <Box my="2" style={{ borderBottom: "1px solid #ccc" }} />}
          {startsSection(filteredItems, index) && (
            <FilterSection label={i.section ?? ""} first={index === 0} />
          )}
          <DropdownMenuItem
            disabled={i.disabled}
            style={{ maxWidth: "250px" }}
            onClick={() => toggle(i)}
          >
            <FilterItem item={i.name} exists={isChosen(i)} />
          </DropdownMenuItem>
        </Fragment>
      ))}
      {children}
    </DropdownMenu>
  );
};

// Helper function for checking if a filter exists in the syntax filters
function doesFilterExistInSearch({
  syntaxFilters,
  field,
  value,
  operator,
  negated,
}: {
  syntaxFilters: SyntaxFilter[];
  field: string;
  value: string;
  operator?: string;
  negated?: boolean;
}): boolean {
  // Value matching is case-insensitive to mirror how filterSearchTerm actually
  // filters (it lowercases both sides), so hand-typed `status:Running` still
  // maps to the "running" option.
  const hasValue = (filter: SyntaxFilter) =>
    filter.values.some((v) => v.toLowerCase() === value.toLowerCase());

  if (negated !== undefined && operator !== undefined) {
    return syntaxFilters.some(
      (filter) =>
        filter.field === field &&
        filter.operator === operator &&
        hasValue(filter) &&
        filter.negated === negated,
    );
  }
  if (operator !== undefined) {
    return syntaxFilters.some(
      (filter) =>
        filter.field === field &&
        filter.operator === operator &&
        hasValue(filter),
    );
  } else {
    return syntaxFilters.some(
      (filter) => filter.field === field && hasValue(filter),
    );
  }
}

// Base hook
export const useSearchFiltersBase = ({
  searchInputProps,
  syntaxFilters,
  setSearchValue,
}: BaseSearchFiltersProps) => {
  const [dropdownFilterOpen, setDropdownFilterOpen] = useState("");
  const { projects, project } = useDefinitions();

  const addFilterToSearch = useCallback(
    (filter: SyntaxFilter) => {
      const term = filterToString(filter);
      setSearchValue(
        (searchInputProps.value.length > 0
          ? searchInputProps.value + " " + term
          : term
        ).trim(),
      );
    },
    [searchInputProps.value, setSearchValue],
  );

  const updateFilterToSearch = useCallback(
    (filter: SyntaxFilter) => {
      const term = filterToString(filter);
      const newValue = searchInputProps.value.replace(
        filterTokenRegex(filter),
        term,
      );
      setSearchValue(newValue.trim());
    },
    [searchInputProps, setSearchValue],
  );

  const removeFilterToSearch = useCallback(
    (filter: SyntaxFilter) => {
      const newValue = searchInputProps.value.replace(
        filterTokenRegex(filter),
        "",
      );
      setSearchValue(newValue.trim());
    },
    [searchInputProps.value, setSearchValue],
  );

  const updateQuery = useCallback(
    (filter: SyntaxFilter) => {
      const existingFilter = syntaxFilters.find(
        (f) =>
          f.field === filter.field &&
          f.operator === filter.operator &&
          f.negated === filter.negated,
      );

      if (existingFilter) {
        // Case-insensitive, matching how filterSearchTerm filters and how the
        // UI decides an option is checked — otherwise a hand-typed
        // `status:Running` renders checked but can never be unchecked.
        const newValue = (filter.values[0] ?? "").toLowerCase();
        const valueExists = existingFilter.values.some(
          (v) => v.toLowerCase() === newValue,
        );

        if (valueExists) {
          existingFilter.values = existingFilter.values.filter(
            (v) => v.toLowerCase() !== newValue,
          );

          if (existingFilter.values.length === 0) {
            removeFilterToSearch(existingFilter);
          } else {
            updateFilterToSearch(existingFilter);
          }
        } else {
          existingFilter.values = existingFilter.values.concat(filter.values);
          updateFilterToSearch(existingFilter);
        }
      } else {
        addFilterToSearch(filter);
      }
    },
    [
      syntaxFilters,
      addFilterToSearch,
      updateFilterToSearch,
      removeFilterToSearch,
    ],
  );

  return {
    dropdownFilterOpen,
    setDropdownFilterOpen,
    // For CollapsibleFilters.
    collapsible: {
      active: syntaxFilters.length > 0,
      onClear: () =>
        setSearchValue(
          syntaxFilters
            .reduce(
              (value, f) => value.replace(filterTokenRegex(f), ""),
              searchInputProps.value,
            )
            .replace(/\s+/g, " ")
            .trim(),
        ),
    },
    project,
    projects,
    updateQuery,
    doesFilterExist: useCallback(
      (field: string, value: string, operator?: string, negated?: boolean) =>
        doesFilterExistInSearch({
          syntaxFilters,
          field,
          value,
          operator,
          negated,
        }),
      [syntaxFilters],
    ),
  };
};

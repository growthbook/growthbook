import {
  useState,
  useMemo,
  ButtonHTMLAttributes,
  ChangeEvent,
  forwardRef,
  FC,
  MouseEvent,
  ReactNode,
  useCallback,
  useEffect,
  useRef,
} from "react";
import { FaSort, FaSortDown, FaSortUp } from "react-icons/fa";
import { PiCaretDown, PiCaretUp, PiCaretUpDown, PiInfo } from "react-icons/pi";
import { useRouter } from "next/router";
import MiniSearch, { SearchOptions } from "minisearch";
import clsx from "clsx";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import Pagination from "@/components/Pagination";
import { TableColumnHeader } from "@/ui/Table";
import Tooltip from "@/ui/Tooltip";
import sortStyles from "./SortButton.module.scss";

export function useAddComputedFields<T, ExtraFields>(
  items: T[] | undefined,
  add: (item: T) => ExtraFields,
  dependencies: unknown[] = [],
): (T & ExtraFields)[] {
  return useMemo(() => {
    return (items || []).map((item) => ({
      ...item,
      ...add(item),
    }));
  }, [items, ...dependencies]);
}

export type SearchFields<T> = (
  | keyof T
  | `${Exclude<keyof T, symbol>}^${number}`
)[];

// Builds a list-page URL with a pre-applied `q` syntax filter for useSearch.
// Always quotes value so reserved chars are literal; strips inner quotes (parser has no escape).
export function buildFilterUrl(
  pathname: string,
  field: string,
  value: string,
): string {
  const params = new URLSearchParams();
  params.set("q", `${field}:"${value.replace(/"/g, "")}"`);
  return `${pathname}?${params.toString()}`;
}

// Props for <SortedTags> to link each tag to `/${entity}?q=tag:"..."`.
export function tagLinkProps(
  entity:
    | "features"
    | "experiments"
    | "metrics"
    | "bandits"
    | "contextual-bandits",
) {
  return {
    getTagHref: (tag: string) => buildFilterUrl(`/${entity}`, "tag", tag),
    linkEntity: entity,
  };
}

// Matches a `tag:` clause in a search value so we can replace just that portion.
const tagFilterClauseRegex =
  /(^|\s)tag:!?[><=^~]?(?:"[^"]*"|[^\s,]+)(?:,(?:"[^"]*"|[^\s,]+))*/gi;

// Click handler for list pages: filter the current list in place instead of navigating.
// Replaces only the tag clause in the current search value so other filters are preserved.
// Modifier clicks (cmd/ctrl/shift/alt) fall through to the anchor's href so the browser
// can open the filter page in a new tab/window as the user expects.
export function tagFilterOnClick(
  currentValue: string,
  setSearchValue: (value: string) => void,
): (tag: string, e: MouseEvent) => void {
  return (tag, e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const safe = tag.replace(/"/g, "");
    const stripped = currentValue
      .replace(tagFilterClauseRegex, " ")
      .replace(/\s+/g, " ")
      .trim();
    setSearchValue(stripped ? `${stripped} tag:"${safe}"` : `tag:"${safe}"`);
  };
}

// Whitespace separates distinct words; punctuation (incl. _ and -) separates
// sub-tokens within a word.
const wordBoundary = /[\n\r\p{Z}]+/u;
const tokenSeparators = /\p{P}+/u;

// Suffix expansion is O(parts²) in string data, so it's only safe for
// identifier-like words (a handful of underscore/hyphen-separated parts).
// Above this threshold a "word" is almost certainly free text or JSON without
// whitespace (e.g. a saved-group condition), where joining suffixes is both
// meaningless and can produce hundreds of MB of strings — index the individual
// parts instead.
const maxPartsForSuffixExpansion = 16;

// Split a string into normalized words. MiniSearch can only match terms by
// prefix/fuzzy (no substring search), so for indexing we emit every
// "boundary suffix" of each word — e.g. "search_test_key" -> ["search_test_key",
// "test_key", "key"] — which turns a prefix query into a substring-at-word-
// boundary match. For queries we keep each word whole (one normalized term), so
// "test_key" / "test-key" both prefix-match the "test_key" suffix of
// "search_test_key" but never match "test-my-key".
function tokenizeFields(text: string, expandSuffixes: boolean): string[] {
  return text.split(wordBoundary).flatMap((word) => {
    const parts = word.split(tokenSeparators).filter(Boolean);
    if (!expandSuffixes) return parts.length ? [parts.join("_")] : [];
    return parts.length > maxPartsForSuffixExpansion
      ? parts
      : parts.map((_, i) => parts.slice(i).join("_"));
  });
}

// How every search box matches: whole words by prefix, with typos allowed.
// useSearch adds its fields and weights.
const matchRules = {
  tokenize: (text: string) => tokenizeFields(text, true),
  searchOptions: {
    fuzzy: true,
    prefix: true,
    tokenize: (text: string) => tokenizeFields(text, false),
  },
};

// The texts a query finds, by the same rules as useSearch, for parts of an
// item (such as a column's JSON sub-fields) that the item's search matched.
// `options` overrides those rules for this search.
export function searchTexts(
  texts: string[],
  query: string,
  options?: SearchOptions,
): string[] {
  const index = new MiniSearch({ fields: ["text"], ...matchRules });
  index.addAll(texts.map((text, id) => ({ id, text })));
  const hits = new Set(index.search(query, options).map((r) => r.id));
  return texts.filter((_, i) => hits.has(i));
}

const searchTermOperators = [">", "<", "^", "=", "~", ""] as const;

export type SyntaxFilter = {
  field: string;
  values: string[];
  operator: SearchTermFilterOperator;
  negated: boolean;
};

export type SearchTermFilterOperator = (typeof searchTermOperators)[number];

export interface SearchProps<T extends { id: string }> {
  items: T[];
  searchFields: SearchFields<T>;
  localStorageKey: string;
  // When false, the sort state is held in component state and reset each time
  // the consumer remounts instead of being persisted to localStorage. Defaults
  // to true to preserve existing behavior across the app.
  persistSort?: boolean;
  defaultSortField: keyof T;
  defaultSortDir?: number;
  undefinedLast?: boolean;
  defaultMappings?: Partial<Record<keyof T, unknown>>;
  searchTermFilters?: {
    [key: string]: (
      item: T,
    ) =>
      | number
      | string
      | null
      | undefined
      | Date
      | (number | null | undefined)[]
      | (string | null | undefined)[]
      | (Date | null | undefined)[];
  };
  filterResults?: (items: T[]) => T[];
  // Return true for (field, value) pairs that should always pass client-side
  // syntax filtering. Useful when a search token is handled externally (e.g.
  // via a server-side content search + filterResults) and shouldn't be
  // double-filtered on the client.
  syntaxFilterPassthrough?: (field: string, value: string) => boolean;
  updateSearchQueryOnChange?: boolean;
  // When true, the hook will not initialize its search term from the URL `q`
  // param. Use this when an enclosing useSearch instance owns the `q` param
  // (e.g. a sort-only inner table inside a search-filtered page) so the inner
  // hook doesn't latch onto the outer hook's filter string.
  disableUrlSearchTerm?: boolean;
  // When provided, the search term is fully controlled by the caller: internal
  // state, URL init, and URL sync are all bypassed. Use this to drive filtering
  // from stored config (e.g. a dashboard block's saved filter string) rather
  // than from a user-typed input.
  controlledSearchValue?: string;
  pageSize?: number;
  // Gray caret sort icons on SortableTableColumnHeader instead of the filled arrows.
  subtleSortIcons?: boolean;
  // Extra values that `searchTermFilters` closes over but that change
  // asynchronously (e.g. lazily-fetched indexes). Including them here lets the
  // filtered-results memo recompute when that data arrives instead of going
  // stale. Must be a fixed-length array across renders.
  searchTermFilterDeps?: unknown[];
}

export interface SearchReturn<T> {
  items: T[];
  unpaginatedItems: T[];
  isFiltered: boolean;
  filteredItems: T[];
  clear: () => void;
  syntaxFilters: SyntaxFilter[];
  searchInputProps: {
    value: string;
    onChange: (e: ChangeEvent<HTMLInputElement>) => void;
  };
  setSearchValue: (value: string) => void;
  sort: { field: keyof T; dir: number };
  /** True while a search term orders results by relevance instead of `sort`. */
  isRelevanceSortActive: boolean;
  /** Sets the sort the way a header click does, overriding relevance sort. */
  setSort: (sort: { field: keyof T; dir: number }) => void;
  SortableTH: FC<{
    field: keyof T;
    className?: string;
    children: ReactNode;
    style?: React.CSSProperties;
  }>;
  /** Radix Table header with same sort UI/callbacks; use with TableColumnHeader in ui/Table. */
  SortableTableColumnHeader: FC<{
    field: keyof T;
    className?: string;
    children: ReactNode;
    style?: React.CSSProperties;
    /** Rendered as a sibling of the sort target, e.g. a resize handle. */
    endAdornment?: ReactNode;
    /** Shown in a tooltip on the sort button, with an info icon by the label. */
    help?: ReactNode;
  }>;
  page: number;
  setPage: (page: number) => void;
  resetPage: () => void;
  pagination: ReactNode;
}

export function ariaSort(
  active: boolean,
  dir: number,
): "ascending" | "descending" | "none" {
  if (!active) return "none";
  return dir < 0 ? "descending" : "ascending";
}

// Forwards a ref and extra props, so it can be a tooltip trigger.
export const SortButton = forwardRef<
  HTMLButtonElement,
  {
    active: boolean;
    dir: number;
    subtle?: boolean;
    onClick: () => void;
    children: ReactNode;
  } & Omit<
    ButtonHTMLAttributes<HTMLButtonElement>,
    "onClick" | "children" | "dir"
  >
>(function SortButton(
  { active, dir, subtle = false, onClick, children, ...rest },
  ref,
) {
  return (
    <button
      {...rest}
      ref={ref}
      type="button"
      onClick={onClick}
      className={sortStyles.button}
    >
      {children}
      {subtle ? (
        <span
          aria-hidden="true"
          className={clsx(sortStyles.subtleIcon, {
            [sortStyles.subtleIconActive]: active,
          })}
        >
          {active ? (
            dir < 0 ? (
              <PiCaretDown size={14} />
            ) : (
              <PiCaretUp size={14} />
            )
          ) : (
            <PiCaretUpDown size={14} />
          )}
        </span>
      ) : (
        <span
          aria-hidden="true"
          className={active ? "activesort" : "inactivesort"}
        >
          {active ? dir < 0 ? <FaSortDown /> : <FaSortUp /> : <FaSort />}
        </span>
      )}
    </button>
  );
});

export function useSearch<T extends { id: string }>({
  items,
  searchFields,
  filterResults,
  localStorageKey,
  persistSort = true,
  defaultSortField,
  defaultSortDir,
  undefinedLast,
  defaultMappings = {},
  searchTermFilters,
  syntaxFilterPassthrough,
  updateSearchQueryOnChange,
  disableUrlSearchTerm,
  controlledSearchValue,
  pageSize,
  subtleSortIcons = false,
  searchTermFilterDeps = [],
}: SearchProps<T>): SearchReturn<T> {
  const defaultSort = { field: defaultSortField, dir: defaultSortDir || 1 };
  const persistedSort = useLocalStorage(
    `${localStorageKey}:sort-dir`,
    defaultSort,
  );
  const ephemeralSort = useState(defaultSort);
  const [sort, setSort] = persistSort ? persistedSort : ephemeralSort;

  const router = useRouter();
  const { q } = router.query;
  const isControlled = controlledSearchValue !== undefined;
  const initialSearchTerm =
    disableUrlSearchTerm || isControlled
      ? ""
      : Array.isArray(q)
        ? q.join(" ")
        : q;
  const [internalValue, setValue] = useState(initialSearchTerm ?? "");
  // When controlled, the caller owns the search term; otherwise use internal state.
  const value = isControlled ? controlledSearchValue : internalValue;
  const [disableRelevanceSort, setDisableRelevanceSort] = useState(false);

  const [page, setPage] = useState(1);

  // We only want to re-create the MiniSearch instance if the fields actually changed
  // It's really easy to forget to add `useMemo` around the fields declaration
  // So, we turn it into a string here to use in the dependency array
  const { miniSearch, itemMap } = useMemo(() => {
    const keys: Record<string, number> = Object.fromEntries(
      searchFields.map((f) => {
        const [key, weight] = (f as string).split("^");
        const weightNum = weight ? parseFloat(weight) : 1;
        return [key, weightNum];
      }),
    );
    const fields = Object.keys(keys);

    // MiniSearch requires globally unique document IDs.
    // Some lists can contain duplicate business IDs (e.g. experiment tracking keys),
    // so we store a separate internal ID only for indexing.
    const internalSearchIdField = "__gb_search_id";
    const itemMap = new Map<string, T>();
    const indexedItems = items.map((item, index) => {
      const indexedId = `${item.id}::${index}`;
      itemMap.set(indexedId, item);
      return {
        ...item,
        [internalSearchIdField]: indexedId,
      };
    });

    const miniSearchInstance = new MiniSearch({
      idField: internalSearchIdField,
      fields,
      tokenize: matchRules.tokenize,
      searchOptions: { ...matchRules.searchOptions, boost: keys },
    });

    // Add items to the index
    try {
      miniSearchInstance.addAll(indexedItems);
    } catch (error) {
      console.error("Error adding items to search index:", error);
    }

    return { miniSearch: miniSearchInstance, itemMap };
  }, [items, JSON.stringify(searchFields)]);

  const { filtered, syntaxFilters, searchTerm } = useMemo(() => {
    // remove any syntax filters from the search term
    const { searchTerm, syntaxFilters } = searchTermFilters
      ? transformQuery(value, Object.keys(searchTermFilters))
      : { searchTerm: value, syntaxFilters: [] };

    let filtered = items;
    if (searchTerm.length > 0) {
      const searchResults = miniSearch.search(searchTerm);
      filtered = searchResults
        .map((result) => itemMap.get(result.id + ""))
        .filter((item): item is T => !!item);
    }
    if (updateSearchQueryOnChange && !isControlled) {
      const searchParams = new URLSearchParams(window.location.search);
      const currentQ = searchParams.has("q") ? searchParams.get("q") : null;

      const shouldRemoveQ = value.length === 0 && currentQ !== null;
      const shouldSetQ = value !== currentQ && value.length > 0;
      const shouldUpdateURL = shouldRemoveQ || shouldSetQ;

      if (shouldRemoveQ) {
        searchParams.delete("q");
      } else if (shouldSetQ) {
        searchParams.set("q", value);
      }

      if (shouldUpdateURL) {
        router
          .replace(
            router.pathname +
              (searchParams.size > 0 ? `?${searchParams.toString()}` : "") +
              window.location.hash,
            undefined,
            {
              shallow: true,
            },
          )
          .then();
      }
    }

    // Search term filters
    if (syntaxFilters.length > 0) {
      // If multiple filters are present, we want to match all of them
      filtered = filtered.filter((item) =>
        syntaxFilters.every((filter) => {
          // If a filter has multiple values, at least one has to match
          const res = filter.values.some((searchValue) => {
            if (syntaxFilterPassthrough?.(filter.field, searchValue))
              return true;
            const itemValue = searchTermFilters?.[filter.field]?.(item) ?? null;
            return filterSearchTerm(itemValue, filter.operator, searchValue);
          });

          return filter.negated ? !res : res;
        }),
      );
    }

    // Custom filtering logic
    if (filterResults) {
      filtered = filterResults(filtered);
    }
    return { filtered, syntaxFilters, searchTerm };
  }, [
    value,
    miniSearch,
    filterResults,
    syntaxFilterPassthrough,
    transformQuery,
    // Recompute when async filter data (e.g. the dependents index) loads.
    ...searchTermFilterDeps,
  ]);

  const previousSearchTerm = useRef(searchTerm);
  const hasSearchTerm = searchTerm.length > 0;
  const isRelevanceSortActive = hasSearchTerm && !disableRelevanceSort;

  useEffect(() => {
    if (previousSearchTerm.current !== searchTerm) {
      const previousHadSearchTerm = previousSearchTerm.current.length > 0;
      const nextHasSearchTerm = searchTerm.length > 0;

      if (previousHadSearchTerm || nextHasSearchTerm) {
        setDisableRelevanceSort(false);
      }
      previousSearchTerm.current = searchTerm;
    }
  }, [searchTerm]);

  const isFiltered = value.length > 0;

  const sorted = useMemo(() => {
    if (isRelevanceSortActive) return filtered;

    const sorted = [...filtered];

    // 0 is a real value; other falsy values fall back to the default mapping
    const sortValue = (item: T) =>
      item[sort.field] === 0
        ? 0
        : item[sort.field] || defaultMappings[sort.field];
    sorted.sort((a, b) => {
      const comp1 = sortValue(a);
      const comp2 = sortValue(b);
      if (undefinedLast) {
        if (comp1 === undefined && comp2 !== undefined) return 1;
        if (comp2 === undefined && comp1 !== undefined) return -1;
      }
      if (typeof comp1 === "string" && typeof comp2 === "string") {
        return comp1.localeCompare(comp2) * sort.dir;
      }
      if (Array.isArray(comp1) && Array.isArray(comp2)) {
        // Sorting an array is a bit odd
        // We'll just sort length of the array, then by the first element alphabetically
        // This is typically for tags
        if (comp1.length !== comp2.length) {
          return (comp2.length - comp1.length) * sort.dir;
        }
        const temp1 = comp1[0] ?? "";
        const temp2 = comp2[0] ?? "";
        if (typeof temp1 === "string" && typeof temp2 === "string") {
          return temp1.localeCompare(temp2) * sort.dir;
        }
        return (temp1 - temp2) * sort.dir;
      }
      if (typeof comp1 === "number" && typeof comp2 === "number") {
        return (comp1 - comp2) * sort.dir;
      }
      return 0;
    });
    return sorted;
  }, [sort.field, sort.dir, filtered, isRelevanceSortActive]);

  const paginated = useMemo(() => {
    if (!pageSize) return sorted;

    const start = (page - 1) * pageSize;
    const end = start + pageSize;
    return sorted.slice(start, end);
  }, [sorted, page, pageSize]);

  // When a filter is applied, reset the page
  useEffect(() => {
    setPage(1);
  }, [sorted.length]);

  const SortableTH = useMemo(() => {
    const th: FC<{
      field: keyof T;
      className?: string;
      children: ReactNode;
      style?: React.CSSProperties;
    }> = ({ children, field, className = "", style }) => {
      const showSortDirection = !isRelevanceSortActive && sort.field === field;

      return (
        <th className={className} style={style}>
          <span
            className="cursor-pointer"
            onClick={(e) => {
              e.preventDefault();
              setDisableRelevanceSort(true);
              setSort({
                field,
                dir: sort.field === field ? sort.dir * -1 : 1,
              });
            }}
          >
            {children}{" "}
            <a
              href="#"
              className={showSortDirection ? "activesort" : "inactivesort"}
            >
              {showSortDirection ? (
                sort.dir < 0 ? (
                  <FaSortDown />
                ) : (
                  <FaSortUp />
                )
              ) : (
                <FaSort />
              )}
            </a>
          </span>
        </th>
      );
    };
    return th;
  }, [sort.dir, sort.field, isRelevanceSortActive]);

  const SortableTableColumnHeader = useMemo(() => {
    const Header: FC<{
      field: keyof T;
      className?: string;
      children: ReactNode;
      style?: React.CSSProperties;
      /** Rendered as a sibling of the sort target, e.g. a resize handle. */
      endAdornment?: ReactNode;
      help?: ReactNode;
    }> = ({ children, field, className, style, endAdornment, help }) => {
      const showSortDirection = !isRelevanceSortActive && sort.field === field;
      const button = (
        <SortButton
          active={showSortDirection}
          dir={sort.dir}
          subtle={subtleSortIcons}
          onClick={() => {
            setDisableRelevanceSort(true);
            setSort({
              field,
              dir: sort.field === field ? sort.dir * -1 : 1,
            });
          }}
        >
          {children}
          {help ? (
            <PiInfo aria-hidden="true" color="var(--color-text-low)" />
          ) : null}
        </SortButton>
      );

      return (
        <TableColumnHeader
          className={className}
          style={style}
          aria-sort={ariaSort(showSortDirection, sort.dir)}
        >
          {help ? <Tooltip content={help}>{button}</Tooltip> : button}
          {endAdornment}
        </TableColumnHeader>
      );
    };
    return Header;
  }, [sort.dir, sort.field, isRelevanceSortActive, subtleSortIcons]);

  const clear = useCallback(() => {
    setValue("");
  }, []);

  const onChange = useCallback((e: ChangeEvent<HTMLInputElement>): void => {
    setValue(e.target.value);
  }, []);

  const applySort = useCallback(
    (newSort: { field: keyof T; dir: number }) => {
      setDisableRelevanceSort(true);
      setSort(newSort);
    },
    [setSort],
  );

  return {
    items: paginated,
    unpaginatedItems: sorted,
    isFiltered,
    filteredItems: filtered,
    clear,
    syntaxFilters,
    searchInputProps: {
      value,
      onChange,
    },
    setSearchValue: setValue,
    sort,
    isRelevanceSortActive,
    setSort: applySort,
    SortableTH,
    SortableTableColumnHeader,
    page,
    setPage,
    resetPage: () => setPage(1),
    pagination:
      pageSize && sorted.length > pageSize ? (
        <Pagination
          currentPage={page}
          numItemsTotal={sorted.length}
          onPageChange={setPage}
          perPage={pageSize}
        />
      ) : null,
  };
}

export function filterSearchTerm(
  itemValue: unknown,
  op: SearchTermFilterOperator,
  searchValue: string,
): boolean {
  if ((!itemValue && itemValue !== 0) || !searchValue) {
    return false;
  }

  if (Array.isArray(itemValue)) {
    return itemValue.some((v) => filterSearchTerm(v, op, searchValue));
  }

  searchValue = searchValue.toLowerCase();
  const strVal =
    itemValue instanceof Date
      ? itemValue.toISOString()
      : (itemValue + "").toLowerCase();
  const [comp1, comp2]: [number, number] | [string, string] | [Date, Date] =
    typeof itemValue === "number"
      ? [itemValue, parseFloat(searchValue)]
      : (op === ">" || op === "<") && itemValue instanceof Date
        ? [itemValue, new Date(Date.parse(searchValue))]
        : [strVal, searchValue];

  switch (op) {
    case ">":
      return comp1 > comp2;
    case "<":
      return comp1 < comp2;
    case "=":
      return strVal === searchValue;
    case "~":
      return strVal.includes(searchValue);
    case "^":
      return strVal.startsWith(searchValue);
    // The default comparison depends on the type
    case "":
      if (itemValue instanceof Date) {
        // This is the full datetime object,
        // but most people will just type "2024" or "2024-01-01"
        return strVal.startsWith(searchValue);
      } else {
        return strVal === searchValue;
      }
  }
}

export function transformQuery(
  searchTerm: string,
  searchTermFilterKeys: string[],
) {
  // split up the string into the search term and the filters, and support OR'ing
  // multiple search terms, even if they are in quotes
  const regex = new RegExp(
    `(^|\\s)(${searchTermFilterKeys.join(
      "|",
    )}):(\\!?)([${searchTermOperators.join(
      "",
    )}]?)((?:"[^"]*"|[^\\s,]+)(?:,(?:"[^"]*"|[^\\s,]+))*)`,
    "gi",
  );
  return parseQuery(searchTerm, regex);
}

export function parseQuery(query: string, regex: RegExp) {
  const syntaxFilters: SyntaxFilter[] = [];

  const matches = query.matchAll(regex);
  for (const match of matches) {
    if (match && match.length >= 3) {
      // The regex matches field names case-insensitively, but downstream
      // lookups (searchTermFilters keys, filter UIs) are all lowercase — so
      // normalize the field here or `Status:running` becomes an invisible
      // always-false filter. Values keep their case (matching happens
      // case-insensitively in filterSearchTerm).
      const field = match[2].toLowerCase();
      const negated = !!match[3];
      const operator = match[4] as SearchTermFilterOperator;
      const rawValue = match[5];
      // Split on commas that are outside of quotes, then strip quotes
      const values = (rawValue.match(/"[^"]*"|[^,]+/g) || []).map((s) =>
        s.trim().replace(/^"|"$/g, ""),
      );

      syntaxFilters.push({
        field,
        operator,
        negated,
        values,
      });
    }
  }

  const searchTerm = query.replace(regex, "$1").trim().replace(/\s+/g, " ");

  return {
    searchTerm,
    syntaxFilters,
  };
}

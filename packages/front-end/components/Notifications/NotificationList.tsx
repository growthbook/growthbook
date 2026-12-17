import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { useRouter } from "next/router";
import { Box, Flex, VisuallyHidden } from "@radix-ui/themes";
import { PiGearSix, PiMagnifyingGlass } from "react-icons/pi";
import { notificationEntityTypes } from "shared/validators";
import { PHONE_QUERY } from "@/components/Layout/constants";
import ListPageTitle from "@/components/Layout/ListPageTitle";
import useMediaQuery from "@/hooks/useMediaQuery";
import { SortButton } from "@/services/search";
import { useUser } from "@/services/UserContext";
import useDebouncedValue from "@/hooks/useDebouncedValue";
import LoadingSpinner from "@/components/LoadingSpinner";
import { entityNoun } from "@/components/ReviewRequests/utils";
import CollapsibleFilters from "@/components/Search/CollapsibleFilters";
import SearchFilterRow from "@/components/Search/SearchFilterRow";
import {
  FilterDropdown,
  useSearchFiltersBase,
} from "@/components/Search/SearchFilters";
import Callout from "@/ui/Callout";
import Frame from "@/ui/Frame";
import Link from "@/ui/Link";
import { Select, SelectItem, SelectSeparator } from "@/ui/Select";
import Text from "@/ui/Text";
import { TextField } from "@/ui/TextField";
import ChoiceMenu from "./ChoiceMenu";
import { UpdateRow } from "./InboxRow";
import { EmptyList, LoadMore } from "./inboxParts";
import {
  isInboxView,
  listQuery,
  type ListState,
  type NotificationSort,
  type NotificationView,
  shownView,
} from "./listFilters";
import { NOTIFICATION_GROUPS } from "./notificationGroups";
import NotificationInbox from "./NotificationInbox";
import {
  NOTIFICATION_SETTINGS_PATH,
  NOTIFICATIONS_PATH,
} from "./useNotificationCenter";
import { useNotificationList } from "./useNotificationList";
import { saysTheSame, useTodos } from "./useTodos";
import styles from "./NotificationInbox.module.scss";

const INBOX_VIEWS: { value: NotificationView; label: string }[] = [
  { value: "inbox", label: "Inbox" },
  { value: "todo", label: "To Do" },
  { value: "updates", label: "Updates" },
];
const PAST_VIEWS: { value: NotificationView; label: string }[] = [
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "All" },
];
const SORT_OPTIONS: { value: NotificationSort; label: string }[] = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
];

function readState(url: string): ListState {
  const params = new URLSearchParams(url.split("#")[0].split("?")[1]);
  return {
    search: params.get("q") ?? "",
    view:
      [...INBOX_VIEWS, ...PAST_VIEWS].find(
        (v) => v.value === params.get("view"),
      )?.value ?? "inbox",
    sort: params.get("sort") === "oldest" ? "oldest" : "newest",
  };
}

function writeState({ search, view, sort }: ListState): string {
  const params = new URLSearchParams();
  if (search) params.set("q", search);
  if (view !== "inbox") params.set("view", view);
  if (sort === "oldest") params.set("sort", "oldest");
  return params.size ? `${NOTIFICATIONS_PATH}?${params}` : NOTIFICATIONS_PATH;
}

// The list's search, view and order, kept in the URL so Back returns to them.
function useListState() {
  const router = useRouter();
  const [state, setState] = useState(() => readState(router.asPath));
  const settled = useDebouncedValue(state.search, state, 300);
  const applied = { ...state, search: settled.search };

  const url = writeState(applied);
  const written = useRef(url);
  useEffect(() => {
    if (written.current === url) return;
    written.current = url;
    void router.replace(url, undefined, { shallow: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  // A link to this page from this page, such as the bell's, or Back.
  useEffect(() => {
    const follow = (to: string) => {
      if (!to.split(/[?#]/)[0].endsWith(NOTIFICATIONS_PATH)) return;
      const next = readState(to);
      if (writeState(next) === written.current) return;
      written.current = writeState(next);
      setState(next);
    };
    router.events.on("routeChangeComplete", follow);
    return () => router.events.off("routeChangeComplete", follow);
  }, [router.events]);

  return {
    state,
    applied,
    update: (changes: Partial<ListState>) =>
      setState((s) => ({ ...s, ...changes })),
  };
}

// Notifications past and present, by date.
function ByDate({
  filters,
  view,
  sort,
  setSort,
  clearSearch,
}: {
  filters: ReturnType<typeof listQuery>;
  view: NotificationView;
  sort: NotificationSort;
  setSort: (sort: NotificationSort) => void;
  clearSearch: () => void;
}) {
  const phone = useMediaQuery(PHONE_QUERY);
  const list = useNotificationList({ query: filters.query, repeats: true });
  const { todos, dismiss } = useTodos();

  if (list.error) return <Callout status="error">{list.error.message}</Callout>;
  if (!list.loaded) return <LoadingSpinner />;
  return (
    <Frame mb="0" px="0" py="0" flushOnPhone>
      {list.rows.length === 0 ? (
        <EmptyList>
          <Text color="text-mid" align="center">
            {list.nextCursor && filters.filtered
              ? "No matches so far"
              : filters.filtered
                ? "No notifications match your search"
                : view === "resolved"
                  ? "Nothing resolved yet"
                  : "No notifications yet"}
          </Text>
          {filters.filtered && (
            <Link size="sm" onClick={clearSearch}>
              Clear search
            </Link>
          )}
        </EmptyList>
      ) : (
        <div className={styles.table}>
          {/* A phone has no columns: its sort is with the filters. */}
          {!phone && (
            <div className={styles.head}>
              <span>Notification</span>
              <SortButton
                active
                subtle
                dir={sort === "newest" ? -1 : 1}
                onClick={() => setSort(sort === "newest" ? "oldest" : "newest")}
              >
                Date
                <VisuallyHidden>
                  {sort === "newest" ? ", newest first" : ", oldest first"}
                </VisuallyHidden>
              </SortButton>
            </div>
          )}
          <ul className={clsx(styles.list, list.stale && styles.stale)}>
            {list.rows.map((n) => (
              <UpdateRow
                key={n.id}
                n={n}
                view={view}
                todo={todos.find((item) => saysTheSame(item, n))}
                dismiss={dismiss}
                markRead={list.markRead}
                resolve={list.resolve}
              />
            ))}
          </ul>
        </div>
      )}
      {list.nextCursor && !list.stale && (
        <LoadMore
          label={filters.filtered ? "Search more" : "Load more"}
          load={list.loadMore}
        />
      )}
    </Frame>
  );
}

export default function NotificationList() {
  const phone = useMediaQuery(PHONE_QUERY);
  const { userId, teams } = useUser();
  const { state, applied, update } = useListState();

  const myTeams = useMemo(
    () => (teams ?? []).filter((t) => t.members?.some((m) => m.id === userId)),
    [teams, userId],
  );
  const filters = listQuery(applied, userId ?? "", myTeams);
  const view = shownView(applied.view, filters.filtered);

  // The box shows what's typed at once; the list follows.
  const { syntaxFilters, searchTerm } = listQuery(state, userId ?? "", myTeams);
  const { dropdownFilterOpen, setDropdownFilterOpen, updateQuery } =
    useSearchFiltersBase({
      searchInputProps: {
        value: state.search,
        onChange: (e) => update({ search: e.target.value }),
      },
      syntaxFilters,
      setSearchValue: (search) => update({ search }),
    });
  const facet = (
    filter: string,
    heading: string,
    items: { id: string; name: string }[],
  ) => (
    <FilterDropdown
      filter={filter}
      heading={heading}
      syntaxFilters={syntaxFilters}
      open={dropdownFilterOpen}
      setOpen={setDropdownFilterOpen}
      items={items.map((i) => ({ ...i, searchValue: i.id }))}
      updateQuery={updateQuery}
    />
  );

  const viewMenu = (
    <Select
      aria-label="View"
      value={view}
      setValue={(v) => {
        const next = v as NotificationView;
        update({ view: next, ...(isInboxView(next) ? { search: "" } : {}) });
      }}
      style={{ width: 120, flexShrink: 0 }}
    >
      {INBOX_VIEWS.map(({ value, label }) => (
        <SelectItem key={value} value={value}>
          {label}
        </SelectItem>
      ))}
      <SelectSeparator />
      {PAST_VIEWS.map(({ value, label }) => (
        <SelectItem key={value} value={value}>
          {label}
        </SelectItem>
      ))}
    </Select>
  );
  const searches =
    applied.view === "resolved" ? "Search resolved" : "Search all";
  const search = (
    <TextField
      type="search"
      placeholder={`${searches}...`}
      aria-label={`${searches} notifications`}
      prepend={<PiMagnifyingGlass />}
      value={state.search}
      onChange={(e) => update({ search: e.target.value })}
    />
  );

  return (
    <>
      <ListPageTitle
        size="lg"
        mb="3"
        actions={
          <Flex align="center" justify={phone ? "between" : "end"} flexGrow="1">
            {phone && viewMenu}
            <Link href={NOTIFICATION_SETTINGS_PATH} color="gray">
              <Flex as="span" align="center" gap="1">
                <PiGearSix aria-hidden />
                Settings
              </Flex>
            </Link>
          </Flex>
        }
      >
        Notifications
      </ListPageTitle>
      <Flex direction="column" gap="4">
        <SearchFilterRow
          searchMaxWidth="480px"
          search={
            phone ? (
              search
            ) : (
              <Flex gap="2">
                {viewMenu}
                <Box flexGrow="1" minWidth="0">
                  {search}
                </Box>
              </Flex>
            )
          }
          filters={
            <CollapsibleFilters
              active={syntaxFilters.length > 0}
              onClear={() => update({ search: searchTerm })}
            >
              {facet("activity", "Activity", NOTIFICATION_GROUPS)}
              {facet(
                "entity",
                "Entity type",
                notificationEntityTypes.map((id) => ({
                  id,
                  name: entityNoun(id),
                })),
              )}
              {myTeams.length > 0 &&
                facet("to", "Sent to", [
                  { id: "me", name: "Me" },
                  ...myTeams.map((t) => ({ id: t.name, name: t.name })),
                ])}
              {phone && !isInboxView(view) && (
                <ChoiceMenu
                  label="Sort by"
                  options={SORT_OPTIONS}
                  value={state.sort}
                  setValue={(sort) => update({ sort })}
                />
              )}
            </CollapsibleFilters>
          }
        />
        {isInboxView(view) ? (
          <NotificationInbox key={view} view={view} />
        ) : (
          <ByDate
            filters={filters}
            view={view}
            sort={state.sort}
            setSort={(sort) => update({ sort })}
            clearSearch={() => update({ search: "" })}
          />
        )}
      </Flex>
    </>
  );
}

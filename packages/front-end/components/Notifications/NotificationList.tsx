import { Fragment, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { useRouter } from "next/router";
import { Box, Flex, VisuallyHidden } from "@radix-ui/themes";
import { PiGearSix, PiMagnifyingGlass } from "react-icons/pi";
import { notificationEntityTypes } from "shared/validators";
import { PHONE_QUERY } from "@/components/Layout/constants";
import ListPageTitle from "@/components/Layout/ListPageTitle";
import useMediaQuery from "@/hooks/useMediaQuery";
import useMyTeams from "@/hooks/useMyTeams";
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
import ChoiceMenu from "@/components/Search/ChoiceMenu";
import { UpdateRow } from "./InboxRow";
import { EmptyList, LoadMore } from "./inboxParts";
import {
  isInboxView,
  listQuery,
  type ListState,
  NOTIFICATION_SORTS,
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
import { saysTheSame, useDismissedTodos, useTodos } from "./useTodos";
import styles from "./NotificationInbox.module.scss";

const VIEWS: { value: NotificationView; label: string }[] = [
  { value: "inbox", label: "Inbox" },
  { value: "todo", label: "To Do" },
  { value: "updates", label: "Updates" },
  { value: "resolved", label: "Cleared" },
  { value: "all", label: "All" },
];
const sortLabel = (sort: NotificationSort, view: NotificationView) =>
  ({
    newest: "Newest first",
    oldest: "Oldest first",
    active: view === "resolved" ? "Dismissed first" : "Active first",
    cleared: "Cleared first",
  })[sort];

const SORT_COLUMNS: {
  label: string;
  down: NotificationSort;
  up: NotificationSort;
}[] = [
  { label: "Date", down: "newest", up: "oldest" },
  { label: "Status", down: "active", up: "cleared" },
];

function readState(url: string): ListState {
  const params = new URLSearchParams(url.split("#")[0].split("?")[1]);
  return {
    search: params.get("q") ?? "",
    view: VIEWS.find((v) => v.value === params.get("view"))?.value ?? "inbox",
    sort: NOTIFICATION_SORTS.find((s) => s === params.get("sort")) ?? "newest",
  };
}

function writeState({ search, view, sort }: ListState): string {
  const params = new URLSearchParams();
  if (search) params.set("q", search);
  if (view !== "inbox") params.set("view", view);
  if (sort !== "newest") params.set("sort", sort);
  return params.size ? `${NOTIFICATIONS_PATH}?${params}` : NOTIFICATIONS_PATH;
}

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
  const { dismissed, error: dismissedError, restore } = useDismissedTodos();

  if (list.error) return <Callout status="error">{list.error.message}</Callout>;
  if (!list.loaded) return <LoadingSpinner />;
  return (
    <>
      {dismissedError && (
        <Callout status="error" mb="3">
          Couldn&apos;t load dismissed to-dos, so some may show as Cleared:{" "}
          {dismissedError.message}
        </Callout>
      )}
      <Frame mb="0" px="0" py="0" flushOnPhone className={styles.tracksPast}>
        {list.rows.length === 0 ? (
          <EmptyList>
            <Text color="text-mid" align="center">
              {list.nextCursor && filters.filtered
                ? "No matches so far"
                : filters.filtered
                  ? "No notifications match your search"
                  : view === "resolved"
                    ? "Nothing cleared yet"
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
            {!phone && (
              <div className={styles.head}>
                <span>Notification</span>
                {SORT_COLUMNS.map(({ label, down, up }) => {
                  const active = sort === down || sort === up;
                  return (
                    <SortButton
                      key={label}
                      active={active}
                      subtle
                      dir={sort === up ? 1 : -1}
                      onClick={() => setSort(sort === down ? up : down)}
                    >
                      {label}
                      {active && (
                        <VisuallyHidden>
                          , {sortLabel(sort, view).toLowerCase()}
                        </VisuallyHidden>
                      )}
                    </SortButton>
                  );
                })}
              </div>
            )}
            <ul className={clsx(styles.list, list.stale && styles.stale)}>
              {list.rows.map((n) => (
                <UpdateRow
                  key={n.id}
                  n={n}
                  todo={todos.find((item) => saysTheSame(item, n))}
                  dismiss={dismiss}
                  dismissed={dismissed.find((item) => saysTheSame(item, n))}
                  restore={restore}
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
    </>
  );
}

export default function NotificationList() {
  const phone = useMediaQuery(PHONE_QUERY);
  const { userId } = useUser();
  const { state, applied, update } = useListState();

  const myTeams = useMyTeams();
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
      {VIEWS.map(({ value, label }) => (
        <Fragment key={value}>
          {value === "resolved" && <SelectSeparator />}
          <SelectItem value={value}>{label}</SelectItem>
        </Fragment>
      ))}
    </Select>
  );
  const searches =
    applied.view === "resolved" ? "Search cleared" : "Search all";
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
              sort={
                phone &&
                !isInboxView(view) && (
                  <ChoiceMenu
                    label="Sort by"
                    options={NOTIFICATION_SORTS.map((value) => ({
                      value,
                      label: sortLabel(value, view),
                    }))}
                    value={state.sort}
                    setValue={(sort) => update({ sort })}
                  />
                )
              }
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

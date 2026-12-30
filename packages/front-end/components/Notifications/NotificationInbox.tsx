import { type ReactNode, useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import { useRouter } from "next/router";
import { Box, Flex, IconButton, VisuallyHidden } from "@radix-ui/themes";
import {
  PiArrowSquareOut,
  PiCheck,
  PiMagnifyingGlass,
  PiX,
} from "react-icons/pi";
import { datetime } from "shared/dates";
import type { NotificationRecipient, RevisionStatus } from "shared/validators";
import { notificationEntityTypes } from "shared/validators";
import { PHONE_QUERY } from "@/components/Layout/constants";
import useMediaQuery from "@/hooks/useMediaQuery";
import { SortButton } from "@/services/search";
import { useUser } from "@/services/UserContext";
import useDebouncedValue from "@/hooks/useDebouncedValue";
import LoadingSpinner from "@/components/LoadingSpinner";
import { compactAge, entityNoun } from "@/components/ReviewRequests/utils";
import {
  revisionStatusColor,
  revisionStatusLabel,
} from "@/components/Reviews/RevisionStatusBadge";
import CollapsibleFilters from "@/components/Search/CollapsibleFilters";
import SearchFilterRow from "@/components/Search/SearchFilterRow";
import {
  FilterDropdown,
  useSearchFiltersBase,
} from "@/components/Search/SearchFilters";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import { TextField } from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import ChoiceMenu from "./ChoiceMenu";
import DismissAllDialog from "./DismissAllDialog";
import {
  inboxQuery,
  type InboxSort,
  type InboxState,
  workGroup,
} from "./inboxFilters";
import { NOTIFICATION_GROUPS } from "./notificationGroups";
import NotificationSection from "./NotificationSection";
import {
  dismissLabel,
  isPast,
  openLabel,
  pathOf,
  Sentence,
  SubjectIcon,
  UpdatesToggle,
  VIEW_OPTIONS,
} from "./notificationParts";
import type { NotificationRow } from "./types";
import { NOTIFICATIONS_PATH } from "./useNotificationCenter";
import { useNotificationList } from "./useNotificationList";
import styles from "./NotificationInbox.module.scss";

const SORT_OPTIONS: { value: InboxSort; label: string }[] = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
];

// The list's search, view and order, kept in the URL so Back returns to them.
function useInboxState() {
  const router = useRouter();
  const [state, setState] = useState<InboxState>(() => ({
    search: typeof router.query.q === "string" ? router.query.q : "",
    view: router.query.show === "all" ? "all" : "relevant",
    updates: router.query.updates === "all" ? "all" : "important",
    sort: router.query.sort === "oldest" ? "oldest" : "newest",
  }));
  const settled = useDebouncedValue(state.search, state, 300);
  const applied = { ...state, search: settled.search };

  const query = new URLSearchParams();
  if (applied.search) query.set("q", applied.search);
  if (applied.view === "all") query.set("show", "all");
  if (applied.updates === "all") query.set("updates", "all");
  if (applied.sort === "oldest") query.set("sort", "oldest");
  const search = query.size ? `?${query}` : "";
  useEffect(() => {
    if (window.location.search === search) return;
    void router.replace(
      `${NOTIFICATIONS_PATH}${search}${window.location.hash}`,
      undefined,
      { shallow: true },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  return {
    state,
    applied,
    update: (changes: Partial<InboxState>) =>
      setState((s) => ({ ...s, ...changes })),
  };
}

function statusBadge(state: string | null) {
  if (!state) return null;
  const status = state as RevisionStatus;
  return (
    <Badge
      size="sm"
      label={
        state === "merged" || state === "published"
          ? "Published"
          : revisionStatusLabel(status)
      }
      color={revisionStatusColor(status)}
    />
  );
}

function InboxRow({
  icon,
  sentence,
  detail,
  about,
  why,
  badge,
  date,
  href,
  opens,
  onOpen,
  past = false,
  action,
}: {
  icon: ReactNode;
  sentence: ReactNode;
  detail?: string | null;
  about: (string | null | undefined)[];
  why: string | null;
  badge?: ReactNode;
  date: string;
  href: string | null;
  opens: string;
  onOpen?: () => void;
  past?: boolean;
  action: { label: string; icon: ReactNode; run: () => Promise<void> } | null;
}) {
  const [busy, setBusy] = useState(false);
  const age = compactAge(date);
  return (
    <li className={clsx(styles.row, past && styles.past)}>
      {icon}
      <div className={styles.sentence}>
        {href ? (
          <Link
            href={href}
            color="dark"
            underline="none"
            className={styles.open}
            onClick={onOpen}
          >
            {sentence}
          </Link>
        ) : (
          sentence
        )}
      </div>
      {detail && <div className={styles.detail}>{detail}</div>}
      <div className={styles.facts}>
        <div className={styles.meta}>
          <span className={styles.about}>
            {about.filter(Boolean).join(" · ")}
            {why && <span className={styles.why}> · {why}</span>}
          </span>
          {badge && <span className={styles.badge}>{badge}</span>}
          {href && (
            <span className={styles.opens} aria-hidden>
              {opens}
              <PiArrowSquareOut />
            </span>
          )}
        </div>
        <Tooltip content={datetime(date)}>
          <span className={styles.when}>
            {age === "now" ? age : `${age} ago`}
          </span>
        </Tooltip>
      </div>
      <span className={styles.action}>
        {action && (
          <Tooltip content={action.label}>
            <IconButton
              type="button"
              variant="ghost"
              color="gray"
              size="2"
              aria-label={action.label}
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await action
                  .run()
                  .catch(() => undefined)
                  .finally(() => setBusy(false));
              }}
            >
              {action.icon}
            </IconButton>
          </Tooltip>
        )}
      </span>
    </li>
  );
}

// A phone has no columns: each age follows its row's details, and the sort is
// with the filters.
function InboxList({
  sort,
  setSort,
  stale = false,
  children,
}: {
  sort: InboxSort;
  setSort: (sort: InboxSort) => void;
  stale?: boolean;
  children: ReactNode;
}) {
  const phone = useMediaQuery(PHONE_QUERY);
  return (
    <div className={styles.table}>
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
      <ul className={clsx(styles.list, stale && styles.stale)}>{children}</ul>
    </div>
  );
}

export default function NotificationInbox() {
  const phone = useMediaQuery(PHONE_QUERY);
  const { userId, teams } = useUser();
  const { state, applied, update } = useInboxState();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmDismissAll, setConfirmDismissAll] = useState(false);

  const myTeams = useMemo(
    () => (teams ?? []).filter((t) => t.members?.some((m) => m.id === userId)),
    [teams, userId],
  );
  const filters = inboxQuery(applied, userId ?? "", myTeams);
  const list = useNotificationList(filters);

  // The box shows what's typed at once; the list follows.
  const { syntaxFilters, searchTerm } = inboxQuery(
    state,
    userId ?? "",
    myTeams,
  );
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

  const work = list.work.filter(filters.matchesWork);
  if (applied.sort === "oldest") work.reverse();
  // A request still waiting on me is already in the to-dos.
  const owed = new Set(list.work.map((w) => JSON.stringify(w.subject)));
  const rows = list.rows.filter(
    (n) =>
      (applied.view === "all" || n.unread) &&
      !(n.type === "reviews.requested" && owed.has(JSON.stringify(n.target))),
  );

  const sentTo = (recipient: NotificationRecipient) =>
    recipient.type === "team"
      ? `Sent to ${teams?.find((t) => t.id === recipient.teamId)?.name ?? "your team"}`
      : null;
  const about = (type: string, context: NotificationRow["context"]) => [
    entityNoun(type),
    context?.version,
  ];
  const why = (n: NotificationRow) =>
    sentTo(n.recipient) ??
    (n.reason === "author"
      ? "You wrote this draft"
      : n.reason === "contributor"
        ? "You worked on this draft"
        : n.reason === "direct"
          ? "You’re a reviewer"
          : n.reason === "watcher"
            ? "You’re watching this"
            : null);

  const setSort = (sort: InboxSort) => update({ sort });
  const empty = rows.length === 0;
  return (
    <Flex direction="column" gap="4">
      <SearchFilterRow
        searchMaxWidth="360px"
        search={
          <TextField
            type="search"
            placeholder="Search..."
            aria-label="Search notifications"
            prepend={<PiMagnifyingGlass />}
            value={state.search}
            onChange={(e) => update({ search: e.target.value })}
          />
        }
        filters={
          <CollapsibleFilters
            active={syntaxFilters.length > 0 || state.view === "all"}
            onClear={() => update({ search: searchTerm, view: "relevant" })}
          >
            {facet(
              "activity",
              "Activity",
              NOTIFICATION_GROUPS.map((g) => ({
                id: g.id,
                name: g.shortName ?? g.name,
              })),
            )}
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
            <ChoiceMenu
              label="Show"
              options={VIEW_OPTIONS}
              value={state.view}
              setValue={(view) => update({ view })}
            />
            {phone && (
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

      {work.length > 0 && (
        <NotificationSection
          title="To Do"
          action={
            // It dismisses all of them, so not while some are filtered out.
            list.work.length > 1 && work.length === list.work.length ? (
              <Link size="sm" onClick={() => setConfirmDismissAll(true)}>
                Dismiss all
              </Link>
            ) : null
          }
        >
          <InboxList sort={state.sort} setSort={setSort}>
            {work.map((item) => (
              <InboxRow
                key={item.key}
                icon={
                  <SubjectIcon type={item.subject.type} event={item.icon} />
                }
                sentence={<Sentence parts={item.sentence} />}
                about={about(item.subject.type, item.context)}
                why={sentTo(item.recipient)}
                date={item.since}
                href={item.path}
                opens={
                  workGroup(item) === "requested" ? "Review" : "View draft"
                }
                action={{
                  label: dismissLabel(item.recipient),
                  icon: <PiX size={16} />,
                  run: () => list.dismiss(item),
                }}
              />
            ))}
          </InboxList>
        </NotificationSection>
      )}

      <NotificationSection
        title="Updates"
        filter={
          <UpdatesToggle
            value={state.updates}
            setValue={(updates) => update({ updates })}
          />
        }
        action={
          !filters.filtered && rows.some((n) => n.unread) ? (
            <Link size="sm" onClick={() => list.resolveAll(applied.updates)}>
              Resolve all
            </Link>
          ) : null
        }
      >
        {list.error ? (
          <Box px="4" pb="4">
            <Callout status="error">{list.error.message}</Callout>
          </Box>
        ) : !list.loaded ? (
          <Box px="4" pb="4">
            <LoadingSpinner />
          </Box>
        ) : (
          <>
            {empty && (
              <Flex
                direction="column"
                align="center"
                gap="1"
                px="4"
                pt="3"
                pb="5"
              >
                <Text color="text-mid" align="center">
                  {list.nextCursor && filters.filtered
                    ? "No matches so far"
                    : filters.filtered
                      ? "No updates match your search"
                      : applied.updates === "important"
                        ? "No important updates"
                        : applied.view === "all"
                          ? "No notifications yet"
                          : "You’re all caught up"}
                </Text>
                {applied.updates === "important" && (
                  <Link size="sm" onClick={() => update({ updates: "all" })}>
                    Show all updates
                  </Link>
                )}
                {filters.filtered && (
                  <Link size="sm" onClick={() => update({ search: "" })}>
                    Clear search
                  </Link>
                )}
              </Flex>
            )}
            {!empty && (
              <InboxList sort={state.sort} setSort={setSort} stale={list.stale}>
                {rows.map((n) => (
                  <InboxRow
                    key={n.id}
                    icon={<SubjectIcon type={n.target.type} event={n.icon} />}
                    sentence={
                      <Sentence parts={n.sentence} fallback={n.title} />
                    }
                    detail={n.detail}
                    about={about(n.target.type, n.context)}
                    why={why(n)}
                    badge={statusBadge(n.state)}
                    date={n.dateCreated}
                    href={pathOf(n.url)}
                    opens={openLabel(n.type)}
                    onOpen={() => {
                      list.markRead(n).catch(() => undefined);
                    }}
                    past={isPast(n)}
                    action={
                      n.unread
                        ? {
                            label: "Resolve",
                            icon: <PiCheck size={16} />,
                            run: () => list.resolve(n),
                          }
                        : null
                    }
                  />
                ))}
              </InboxList>
            )}
            {list.nextCursor && !list.stale && (
              <Flex direction="column" align="center" gap="1" p="3">
                <Button
                  variant="ghost"
                  onClick={list.loadMore}
                  setError={setLoadError}
                >
                  {filters.filtered ? "Search more" : "Load more"}
                </Button>
                {loadError && (
                  <Text size="sm" color="text-mid">
                    {loadError}
                  </Text>
                )}
              </Flex>
            )}
          </>
        )}
      </NotificationSection>

      {confirmDismissAll && (
        <DismissAllDialog
          dismissAll={list.dismissAll}
          close={() => setConfirmDismissAll(false)}
        />
      )}
    </Flex>
  );
}

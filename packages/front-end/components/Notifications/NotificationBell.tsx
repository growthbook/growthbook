import {
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import clsx from "clsx";
import router from "next/router";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import {
  PiBell,
  PiBellFill,
  PiClipboardTextFill,
  PiInfo,
  PiWarningFill,
  PiX,
} from "react-icons/pi";
import type { WorkSeverity } from "shared/validators";
import useApi from "@/hooks/useApi";
import useIdle from "@/hooks/useIdle";
import { useAuth } from "@/services/auth";
import Button from "@/ui/Button";
import { Popover } from "@/ui/Popover";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
} from "@/ui/DropdownMenu";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import ConfirmDialog from "@/ui/ConfirmDialog";
import { compactAge } from "@/components/ReviewRequests/utils";
import { FilterHeading, FilterItem } from "@/components/Search/SearchFilters";
import type {
  BadgeResponse,
  NotificationRow,
  NotificationsResponse,
  WorkItem,
  WorkResponse,
} from "./types";
import { useNotificationCenter } from "./useNotificationCenter";
import {
  bellRows,
  type BellPages,
  nextPageCursor,
  withFirstPage,
  withOlderPage,
} from "./bellPages";
import styles from "./NotificationBell.module.scss";

const TERMINAL = new Set(["published", "merged", "discarded", "closed"]);

function isSettled(n: NotificationRow) {
  return TERMINAL.has(n.state ?? "") || (!n.open && !!n.resolvedAt);
}

function pathOf(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url, window.location.origin);
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return null;
  }
}

function Sentence({
  parts,
  fallback = "",
}: {
  parts: NotificationRow["sentence"];
  fallback?: string;
}) {
  if (!parts) return <>{fallback}</>;
  const actor = parts.actorName ? parts.actorName.split(" ")[0] : null;
  return (
    <>
      {actor && <b>{actor}</b>}
      {actor ? " " : ""}
      {parts.verb} <b>{parts.objectName}</b>
      {parts.suffix ? ` ${parts.suffix}` : ""}
    </>
  );
}

function Row({
  n,
  onOpen,
}: {
  n: NotificationRow;
  onOpen: (n: NotificationRow) => void;
}) {
  const initial = (n.actor?.name || n.title || "?").charAt(0).toUpperCase();
  // Only "All" lists these: what is unresolved shows at full strength.
  const past = isSettled(n) || !n.unread;
  return (
    <button
      type="button"
      className={clsx(styles.row, past && styles.settled)}
      onClick={() => onOpen(n)}
    >
      <span
        className={clsx(
          styles.avatar,
          n.recipient.type === "team" && styles.team,
        )}
      >
        {initial}
      </span>
      <span className={styles.title}>
        <Sentence parts={n.sentence} fallback={n.title} />
      </span>
      <span className={styles.when}>{compactAge(n.dateCreated)}</span>
    </button>
  );
}

const WORK_ICONS: Record<string, ReactNode> = {
  clipboard: <PiClipboardTextFill />,
};
const SEVERITY_ICONS: Record<WorkSeverity, ReactNode> = {
  alert: <PiWarningFill />,
  action: <PiBellFill />,
  notice: <PiInfo />,
};
const SEVERITY_COLORS: Record<WorkSeverity, string> = {
  alert: "red",
  action: "violet",
  notice: "gray",
};

// The icon says what kind of thing it is and its colour how much it matters,
// never the subject's state: the sentence says that.
function WorkIcon({ icon, severity }: Pick<WorkItem, "icon" | "severity">) {
  const color = SEVERITY_COLORS[severity];
  // Solid for what needs them, so it reads louder than the news below.
  const solid = severity !== "notice";
  return (
    <span
      className={styles.kindIcon}
      style={
        solid
          ? {
              background: `var(--${color}-9)`,
              color: `var(--${color}-contrast)`,
            }
          : { background: `var(--${color}-a3)`, color: `var(--${color}-11)` }
      }
    >
      {WORK_ICONS[icon] ?? SEVERITY_ICONS[severity]}
    </span>
  );
}

function WorkRow({
  item,
  onOpen,
  onDismiss,
}: {
  item: WorkItem;
  onOpen: (item: WorkItem) => void;
  onDismiss: (item: WorkItem) => Promise<void>;
}) {
  return (
    <div className={styles.workRow}>
      <button type="button" className={styles.row} onClick={() => onOpen(item)}>
        <WorkIcon icon={item.icon} severity={item.severity} />
        <span className={styles.title}>
          <Sentence parts={item.sentence} />
        </span>
        <span className={styles.when}>{compactAge(item.since)}</span>
      </button>
      <Tooltip content="Dismiss">
        <IconButton
          type="button"
          variant="ghost"
          color="gray"
          size="1"
          className={styles.dismiss}
          onClick={() => onDismiss(item)}
          aria-label="Dismiss"
        >
          <PiX />
        </IconButton>
      </Tooltip>
    </div>
  );
}

function Panel({
  close,
  mutateBadge,
  panelRef,
}: {
  close: () => void;
  mutateBadge: () => Promise<unknown>;
  panelRef: RefObject<HTMLDivElement>;
}) {
  const { apiCall } = useAuth();
  // Unresolved: what I haven't opened, or viewed the subject of. All: history
  // too.
  const [showRead, setShowRead] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const view = showRead ? "all" : "relevant";
  const pickView = (all: boolean) => {
    setFilterOpen(false);
    if (all === showRead) return;
    setPages({ first: null, older: null });
    setShowRead(all);
  };
  const { data, error, mutate } = useApi<NotificationsResponse>(
    `/notifications?view=${view}`,
  );

  // Pages after the first, loaded on request, kept while the first one's end
  // stays.
  const [pages, setPages] = useState<BellPages>({ first: null, older: null });
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    if (data) setPages((p) => withFirstPage(p, data));
  }, [data]);
  // The view the effect stores, so no render shows a refresh half applied.
  const current = data ? withFirstPage(pages, data) : pages;
  const nextCursor = nextPageCursor(current);

  const loadMore = async () => {
    if (!nextCursor) return;
    const page = await apiCall<NotificationsResponse>(
      `/notifications?view=${view}&cursor=${encodeURIComponent(nextCursor)}`,
    );
    setPages((p) => withOlderPage(p, nextCursor, page));
  };

  const rows = bellRows(current);

  // What I owe leads, until it's done or dismissed.
  const { data: workData, mutate: mutateWork } = useApi<WorkResponse>("/work");
  const work = workData?.items ?? [];
  const [confirmDismissAll, setConfirmDismissAll] = useState(false);

  const refresh = async () => {
    await Promise.all([mutate(), mutateWork(), mutateBadge()]);
  };

  const dismiss = async (item: WorkItem) => {
    await mutateWork(
      { items: work.filter((w) => w.key !== item.key) },
      { revalidate: false },
    );
    await apiCall("/work/dismiss", {
      method: "POST",
      body: JSON.stringify({ source: item.source, subject: item.subject }),
    }).finally(refresh);
  };

  const openWork = async (item: WorkItem) => {
    close();
    if (item.path) await router.push(item.path);
  };

  const onOpen = async (n: NotificationRow) => {
    const path = pathOf(n.url);
    close();
    if (n.unread) {
      apiCall(`/notifications/${n.id}/read`, { method: "POST" })
        .then(refresh)
        .catch(() => undefined);
    }
    if (path) await router.push(path);
  };

  return (
    <div
      ref={panelRef}
      className={styles.panel}
      tabIndex={-1}
      role="region"
      aria-label="Notifications"
    >
      <div className={styles.header}>
        <Heading as="h2" size="sm" weight="semibold">
          Notifications
        </Heading>
        <Box flexGrow="1" />
        <DropdownMenu
          trigger={FilterHeading({
            heading: showRead ? "All" : "Unresolved",
            open: filterOpen,
          })}
          variant="soft"
          open={filterOpen}
          onOpenChange={setFilterOpen}
          menuPlacement="end"
        >
          <DropdownMenuLabel>Show</DropdownMenuLabel>
          <DropdownMenuItem onClick={() => pickView(false)}>
            <FilterItem item="Unresolved" exists={!showRead} />
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => pickView(true)}>
            <FilterItem item="All" exists={showRead} />
          </DropdownMenuItem>
        </DropdownMenu>
        <Link
          size="sm"
          onClick={async () => {
            await apiCall("/notifications/read-all", { method: "POST" });
            setPages((p) => ({
              ...p,
              older: p.older && {
                ...p.older,
                rows: p.older.rows.map((n) => ({ ...n, unread: false })),
              },
            }));
            await refresh();
          }}
        >
          Resolve all
        </Link>
      </div>
      <div className={styles.list}>
        {work.length > 0 && (
          <>
            <div className={styles.section}>
              <Text size="sm" weight="semibold" color="text-mid">
                To do
              </Text>
              <Box flexGrow="1" />
              {work.length > 1 && (
                <Link size="sm" onClick={() => setConfirmDismissAll(true)}>
                  Dismiss all
                </Link>
              )}
            </div>
            {work.map((item) => (
              <WorkRow
                key={item.key}
                item={item}
                onOpen={openWork}
                onDismiss={dismiss}
              />
            ))}
            {rows.length > 0 && <div className={styles.divider} />}
          </>
        )}
        {error ? (
          <Box p="4">
            <Text color="text-mid">{error.message}</Text>
          </Box>
        ) : !data ? (
          <Box p="4">
            <Text color="text-low">Loading…</Text>
          </Box>
        ) : rows.length === 0 && work.length === 0 ? (
          <Box py="6" px="4" style={{ textAlign: "center" }}>
            <Text color="text-mid" size="sm">
              You’re all caught up
            </Text>
          </Box>
        ) : (
          rows.map((n) => <Row key={n.id} n={n} onOpen={onOpen} />)
        )}
        {data && !error && nextCursor && (
          <Flex direction="column" align="center" gap="1" p="2">
            <Button
              variant="ghost"
              size="sm"
              onClick={loadMore}
              setError={setLoadError}
            >
              Load more
            </Button>
            {loadError && (
              <Text size="sm" color="text-mid">
                {loadError}
              </Text>
            )}
          </Flex>
        )}
      </div>
      {confirmDismissAll && (
        <ConfirmDialog
          title={`Dismiss ${work.length} review requests?`}
          content="Each one leaves your to-dos until someone asks you again"
          yesText="Dismiss all"
          onConfirm={async () => {
            await apiCall("/work/dismiss-all", { method: "POST" });
            setConfirmDismissAll(false);
            await refresh();
          }}
          onCancel={() => setConfirmDismissAll(false)}
        />
      )}
    </div>
  );
}

function Bell() {
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = () => setOpen(false);
    router.events.on("routeChangeStart", close);
    return () => router.events.off("routeChangeStart", close);
  }, []);
  // Polls only while someone's here: SWR skips hidden tabs and refetches on
  // focus, and an idle tab stops until the next input.
  const idle = useIdle(5 * 60_000);
  const { data, mutate } = useApi<BadgeResponse>("/notifications/badge", {
    refreshInterval: idle ? 0 : 60_000,
  });
  const wasIdle = useRef(idle);
  useEffect(() => {
    if (wasIdle.current && !idle) void mutate();
    wasIdle.current = idle;
  }, [idle, mutate]);
  const count = data?.count ?? 0;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="bottom"
      align="end"
      showArrow={false}
      // Focus the panel, not its first control, so nothing shows a ring on open.
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        panelRef.current?.focus();
      }}
      contentStyle={{ padding: 0, width: 360, maxWidth: "calc(100vw - 32px)" }}
      trigger={
        // A plain button, like the Agent button beside it in TopNav, so the
        // header keeps one look.
        <button
          type="button"
          className={styles.trigger}
          aria-label={
            count ? `Notifications, ${count} unresolved` : "Notifications"
          }
        >
          <PiBell size={16} />
          {count > 0 && (
            <span className={styles.count}>
              {data?.capped ? `${count}+` : count}
            </span>
          )}
        </button>
      }
      content={
        open ? (
          <Panel
            close={() => setOpen(false)}
            mutateBadge={() => mutate()}
            panelRef={panelRef}
          />
        ) : null
      }
    />
  );
}

export default function NotificationBell() {
  const enabled = useNotificationCenter();
  if (!enabled) return null;
  return <Bell />;
}

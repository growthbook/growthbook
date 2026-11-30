import { type RefObject, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import router from "next/router";
import { Box, Flex, VisuallyHidden } from "@radix-ui/themes";
import { PiBell } from "react-icons/pi";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import Button from "@/ui/Button";
import { Popover } from "@/ui/Popover";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import { compactAge } from "@/components/ReviewRequests/utils";
import type {
  BadgeResponse,
  NotificationRow,
  NotificationsResponse,
} from "./types";
import { useNotificationCenter } from "./useNotificationCenter";
import styles from "./NotificationBell.module.scss";

const TERMINAL = new Set(["published", "merged", "discarded", "closed"]);

function isOpenAsk(n: NotificationRow) {
  return n.kind === "action" && n.open;
}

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

function Sentence({ n }: { n: NotificationRow }) {
  const parts = n.sentence;
  if (!parts) return <>{n.title}</>;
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
  return (
    <button
      type="button"
      className={clsx(styles.row, isSettled(n) && styles.settled)}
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
        <Sentence n={n} />
      </span>
      <span className={styles.when}>{compactAge(n.dateCreated)}</span>
      <span
        className={styles.unread}
        style={{ visibility: n.unread ? "visible" : "hidden" }}
      />
      {n.unread && <VisuallyHidden>Unread</VisuallyHidden>}
    </button>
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
  const { data, error, mutate } =
    useApi<NotificationsResponse>("/notifications");

  // Pages after the first, loaded on request. They start where the first page
  // ended, so they are dropped when that end moves.
  const [older, setOlder] = useState<{
    rows: NotificationRow[];
    nextCursor: string | null;
  } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const firstPageEnd = data?.nextCursor ?? null;
  useEffect(() => setOlder(null), [firstPageEnd]);
  const nextCursor = older ? older.nextCursor : firstPageEnd;

  const loadMore = async () => {
    if (!nextCursor) return;
    const page = await apiCall<NotificationsResponse>(
      `/notifications?cursor=${encodeURIComponent(nextCursor)}`,
    );
    setOlder((prev) => ({
      rows: [...(prev?.rows ?? []), ...page.notifications],
      nextCursor: page.nextCursor,
    }));
  };

  const byId = new Map<string, NotificationRow>();
  for (const n of [...(data?.notifications ?? []), ...(older?.rows ?? [])]) {
    if (!byId.has(n.id)) byId.set(n.id, n);
  }
  const rows = [...byId.values()];
  const ordered = [
    ...rows.filter(isOpenAsk),
    ...rows.filter((n) => !isOpenAsk(n)),
  ];

  const refresh = async () => {
    await Promise.all([mutate(), mutateBadge()]);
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
        <Link
          size="sm"
          onClick={async () => {
            await apiCall("/notifications/read-all", { method: "POST" });
            setOlder(
              (prev) =>
                prev && {
                  ...prev,
                  rows: prev.rows.map((n) => ({ ...n, unread: false })),
                },
            );
            await refresh();
          }}
        >
          Mark all read
        </Link>
      </div>
      <div className={styles.list}>
        {error ? (
          <Box p="4">
            <Text color="text-mid">{error.message}</Text>
          </Box>
        ) : !data ? (
          <Box p="4">
            <Text color="text-low">Loading…</Text>
          </Box>
        ) : ordered.length === 0 ? (
          <Box py="6" px="4" style={{ textAlign: "center" }}>
            <Text color="text-mid" size="sm">
              You’re all caught up
            </Text>
          </Box>
        ) : (
          ordered.map((n) => <Row key={n.id} n={n} onOpen={onOpen} />)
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
  const { data, mutate } = useApi<BadgeResponse>("/notifications/badge", {
    refreshInterval: 60_000,
  });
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
          aria-label={count ? `Notifications, ${count} open` : "Notifications"}
        >
          <PiBell size={18} />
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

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
import { PiArrowsOutSimple, PiBell, PiX } from "react-icons/pi";
import useIdle from "@/hooks/useIdle";
import Button from "@/ui/Button";
import { Popover } from "@/ui/Popover";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { compactAge } from "@/components/ReviewRequests/utils";
import type { NotificationRow, WorkItem } from "./types";
import ChoiceMenu from "./ChoiceMenu";
import DismissAllDialog from "./DismissAllDialog";
import {
  dismissLabel,
  isPast,
  type NotificationView,
  pathOf,
  Sentence,
  SubjectIcon,
  type UpdatesShown,
  UpdatesToggle,
  VIEW_OPTIONS,
} from "./notificationParts";
import { useNotificationBadge } from "./useNotificationBadge";
import {
  NOTIFICATIONS_PATH,
  useNotificationCenter,
} from "./useNotificationCenter";
import { useNotificationList } from "./useNotificationList";
import styles from "./NotificationBell.module.scss";

function Row({
  n,
  onOpen,
}: {
  n: NotificationRow;
  onOpen: (n: NotificationRow) => void;
}) {
  return (
    <button
      type="button"
      className={clsx(styles.row, isPast(n) && styles.settled)}
      onClick={() => onOpen(n)}
    >
      <SubjectIcon type={n.target.type} event={n.icon} />
      <span className={styles.title}>
        <Sentence parts={n.sentence} fallback={n.title} />
      </span>
      <span className={styles.when}>{compactAge(n.dateCreated)}</span>
    </button>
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
        <SubjectIcon type={item.subject.type} severity={item.severity} />
        <span className={styles.title}>
          <Sentence parts={item.sentence} />
        </span>
        <span className={styles.when}>{compactAge(item.since)}</span>
      </button>
      <Tooltip content={dismissLabel(item.recipient)}>
        <IconButton
          type="button"
          variant="ghost"
          color="gray"
          size="1"
          className={styles.dismiss}
          onClick={() => onDismiss(item)}
          aria-label={dismissLabel(item.recipient)}
        >
          <PiX />
        </IconButton>
      </Tooltip>
    </div>
  );
}

function SectionHeader({
  title,
  filter,
  children,
}: {
  title: string;
  filter?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={styles.section}>
      <Text size="sm" weight="semibold" color="text-mid">
        {title}
      </Text>
      {filter}
      <Box flexGrow="1" />
      {children}
    </div>
  );
}

function Panel({
  close,
  panelRef,
}: {
  close: () => void;
  panelRef: RefObject<HTMLDivElement>;
}) {
  // Unresolved: what I haven't opened, or viewed the subject of. All: history
  // too.
  const [view, setView] = useState<NotificationView>("relevant");
  const [updates, setUpdates] = useState<UpdatesShown>("important");
  const list = useNotificationList({
    query: `view=${view}&priority=${updates}`,
  });
  const { rows, work, error, nextCursor } = list;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmDismissAll, setConfirmDismissAll] = useState(false);

  const openWork = async (item: WorkItem) => {
    close();
    if (item.path) await router.push(item.path);
  };

  const onOpen = async (n: NotificationRow) => {
    const path = pathOf(n.url);
    close();
    list.markRead(n).catch(() => undefined);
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
        <ChoiceMenu
          quiet
          label="Show"
          options={VIEW_OPTIONS}
          value={view}
          setValue={(v) => setView(v)}
        />
        <Tooltip content="Open notifications page">
          <IconButton
            type="button"
            variant="ghost"
            color="gray"
            size="1"
            onClick={() => {
              close();
              void router.push(NOTIFICATIONS_PATH);
            }}
            aria-label="Open notifications page"
          >
            <PiArrowsOutSimple size={16} />
          </IconButton>
        </Tooltip>
      </div>
      <div className={styles.list}>
        {work.length > 0 && (
          <>
            <SectionHeader title="To Do">
              {work.length > 1 && (
                <Link size="sm" onClick={() => setConfirmDismissAll(true)}>
                  Dismiss all
                </Link>
              )}
            </SectionHeader>
            {work.map((item) => (
              <WorkRow
                key={item.key}
                item={item}
                onOpen={openWork}
                onDismiss={list.dismiss}
              />
            ))}
            <div className={styles.divider} />
          </>
        )}
        <SectionHeader
          title="Updates"
          filter={<UpdatesToggle value={updates} setValue={setUpdates} />}
        >
          {rows.some((n) => n.unread) && (
            <Link size="sm" onClick={() => list.resolveAll(updates)}>
              Resolve all
            </Link>
          )}
        </SectionHeader>
        {error ? (
          <Box p="4">
            <Text color="text-mid">{error.message}</Text>
          </Box>
        ) : !list.loaded || list.stale ? (
          <Box p="4">
            <Text color="text-low">Loading…</Text>
          </Box>
        ) : rows.length === 0 ? (
          <Box py="5" px="4" style={{ textAlign: "center" }}>
            <Text color="text-mid" size="sm">
              {updates === "important"
                ? "No important updates"
                : "You’re all caught up"}
            </Text>
          </Box>
        ) : (
          rows.map((n) => <Row key={n.id} n={n} onOpen={onOpen} />)
        )}
        {!error && !list.stale && nextCursor && (
          <Flex direction="column" align="center" gap="1" p="2">
            <Button
              variant="ghost"
              size="sm"
              onClick={list.loadMore}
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
        <DismissAllDialog
          dismissAll={list.dismissAll}
          close={() => setConfirmDismissAll(false)}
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
  const { count, label, mutate } = useNotificationBadge({
    refreshInterval: idle ? 0 : 60_000,
  });
  const wasIdle = useRef(idle);
  useEffect(() => {
    if (wasIdle.current && !idle) void mutate();
    wasIdle.current = idle;
  }, [idle, mutate]);

  // Stays while open, so resolving the last one doesn't close the panel.
  if (!count && !open) return null;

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
          {count > 0 && <span className={styles.count}>{label}</span>}
        </button>
      }
      content={
        open ? <Panel close={() => setOpen(false)} panelRef={panelRef} /> : null
      }
    />
  );
}

export default function NotificationBell() {
  const enabled = useNotificationCenter();
  if (!enabled) return null;
  return <Bell />;
}

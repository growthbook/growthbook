import {
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import router from "next/router";
import { Box, IconButton } from "@radix-ui/themes";
import { PiArrowsOutSimple, PiBell, PiCheck, PiX } from "react-icons/pi";
import { useAttempt } from "@/hooks/useAttempt";
import useIdle from "@/hooks/useIdle";
import { Popover } from "@/ui/Popover";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { compactAge } from "@/components/ReviewRequests/utils";
import {
  dismissLabel,
  pathOf,
  Sentence,
  SubjectIcon,
} from "./notificationParts";
import { ResolveAll, type RowAction, RowActionButton } from "./inboxParts";
import { useInbox } from "./useInbox";
import { useNotificationBadge } from "./useNotificationBadge";
import {
  NOTIFICATIONS_PATH,
  useNotificationCenter,
} from "./useNotificationCenter";
import styles from "./NotificationBell.module.scss";

// As many as the badge counts before it says "10+".
const ROWS = 10;
const TODOS = 5;

function Row({
  icon,
  sentence,
  date,
  onOpen,
  action,
}: {
  icon: ReactNode;
  sentence: ReactNode;
  date: string;
  onOpen: () => void;
  action: RowAction;
}) {
  const { attempt, error } = useAttempt();
  return (
    <div className={styles.item}>
      <button type="button" className={styles.row} onClick={onOpen}>
        {icon}
        <span className={styles.title}>{sentence}</span>
        <span className={styles.when}>{compactAge(date)}</span>
      </button>
      <RowActionButton
        action={action}
        attempt={attempt}
        size="1"
        className={styles.action}
      />
      {error && (
        <div className={styles.more}>
          <HelperText status="error" size="sm">
            {error}
          </HelperText>
        </div>
      )}
    </div>
  );
}

function SectionHeader({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className={styles.section}>
      <Text size="sm" weight="semibold" color="text-mid">
        {title}
      </Text>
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
  const { todos, updates, error, loaded, dismiss } = useInbox();
  const [allTodos, setAllTodos] = useState(false);
  const firstTodos = todos.slice(0, TODOS);
  const shownTodos = allTodos ? todos : firstTodos;
  const shownUpdates = updates.rows.slice(0, ROWS - firstTodos.length);
  // Older updates can wait behind rows the panel has no room for, or behind a
  // page that all repeats the to-dos.
  const moreUpdates =
    shownUpdates.length < updates.rows.length || !!updates.nextCursor;

  const go = (path: string | null) => {
    close();
    if (path) void router.push(path);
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
        <Tooltip content="Open notifications page">
          <IconButton
            type="button"
            variant="ghost"
            color="gray"
            size="1"
            onClick={() => go(NOTIFICATIONS_PATH)}
            aria-label="Open notifications page"
          >
            <PiArrowsOutSimple size={16} />
          </IconButton>
        </Tooltip>
      </div>
      <div className={styles.list}>
        {error ? (
          <Box p="4">
            <HelperText status="error">{error.message}</HelperText>
          </Box>
        ) : !loaded ? (
          <Box p="4">
            <Text color="text-low">Loading…</Text>
          </Box>
        ) : todos.length === 0 && updates.rows.length === 0 && !moreUpdates ? (
          <Box py="5" px="4">
            <Text as="div" align="center" color="text-mid" size="sm">
              You’re all caught up
            </Text>
          </Box>
        ) : (
          <>
            {todos.length > 0 && (
              <>
                <SectionHeader title="To Do" />
                {shownTodos.map((item) => (
                  <Row
                    key={item.key}
                    icon={
                      <SubjectIcon type={item.subject.type} event={item.icon} />
                    }
                    sentence={<Sentence parts={item.sentence} />}
                    date={item.since}
                    onOpen={() => go(item.path)}
                    action={{
                      label: dismissLabel(item.recipient),
                      about: item.sentence.objectName,
                      icon: <PiX />,
                      run: () => dismiss(item),
                    }}
                  />
                ))}
                {shownTodos.length < todos.length && (
                  <div className={styles.more}>
                    <Link size="sm" onClick={() => setAllTodos(true)}>
                      Show {todos.length - shownTodos.length} more
                    </Link>
                  </div>
                )}
              </>
            )}
            {todos.length > 0 && shownUpdates.length > 0 && (
              <div className={styles.divider} />
            )}
            {shownUpdates.length > 0 && (
              <>
                <SectionHeader title="Updates">
                  <ResolveAll run={updates.resolveAll} />
                </SectionHeader>
                {shownUpdates.map((n) => (
                  <Row
                    key={n.id}
                    icon={<SubjectIcon type={n.target.type} event={n.icon} />}
                    sentence={
                      <Sentence parts={n.sentence} fallback={n.title} />
                    }
                    date={n.dateCreated}
                    onOpen={() => {
                      updates.markRead(n).catch(() => undefined);
                      go(pathOf(n.url));
                    }}
                    action={{
                      label: "Resolve",
                      about: n.sentence?.objectName ?? n.title,
                      icon: <PiCheck />,
                      run: () => updates.resolve(n),
                    }}
                  />
                ))}
              </>
            )}
            {moreUpdates && (
              <div className={styles.more}>
                <Link
                  size="sm"
                  onClick={() => go(`${NOTIFICATIONS_PATH}?view=updates`)}
                >
                  View all updates
                </Link>
              </div>
            )}
          </>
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
            count ? `Notifications, ${label} unresolved` : "Notifications"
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

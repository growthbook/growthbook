import { useState } from "react";
import { Box } from "@radix-ui/themes";
import LoadingSpinner from "@/components/LoadingSpinner";
import Callout from "@/ui/Callout";
import Frame from "@/ui/Frame";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import { TodoRow, UpdateRow } from "./InboxRow";
import { EmptyList, GroupHeader, LoadMore } from "./inboxParts";
import type { InboxView } from "./listFilters";
import { useInbox } from "./useInbox";
import styles from "./NotificationInbox.module.scss";

const ROWS_SHOWN = 10;

const CAUGHT_UP: Record<InboxView, string> = {
  inbox: "You’re all caught up",
  todo: "Nothing to do",
  updates: "No unresolved updates",
};

// What I owe, then updates. The inbox holds what my settings put in it; a half
// on its own lists everything unresolved.
export default function NotificationInbox({ view }: { view: InboxView }) {
  const { todos, updates, error, loaded, dismiss } = useInbox(view);
  const capped = view === "inbox";
  const [allTodos, setAllTodos] = useState(!capped);
  const [allUpdates, setAllUpdates] = useState(!capped);

  if (error) return <Callout status="error">{error.message}</Callout>;
  if (!loaded) return <LoadingSpinner />;

  const listedTodos = view === "updates" ? [] : todos;
  const listedUpdates = view === "todo" ? [] : updates.rows;
  const shownTodos = allTodos ? listedTodos : listedTodos.slice(0, ROWS_SHOWN);
  const shownUpdates = allUpdates
    ? listedUpdates
    : listedUpdates.slice(0, ROWS_SHOWN);
  return (
    <Frame mb="0" px="0" py="0" flushOnPhone>
      {shownTodos.length > 0 && (
        <Box className={styles.group}>
          <GroupHeader title="To Do" />
          <ul className={styles.list}>
            {shownTodos.map((item) => (
              <TodoRow key={item.key} item={item} dismiss={dismiss} />
            ))}
          </ul>
          {shownTodos.length < listedTodos.length && (
            <LoadMore
              label={`Show ${listedTodos.length - shownTodos.length} more`}
              load={() => setAllTodos(true)}
            />
          )}
        </Box>
      )}
      {shownUpdates.length > 0 && (
        <Box className={styles.group}>
          <GroupHeader
            title="Updates"
            action={
              <Link size="sm" onClick={updates.resolveAll}>
                Resolve all
              </Link>
            }
          />
          <ul className={styles.list}>
            {shownUpdates.map((n) => (
              <UpdateRow
                key={n.id}
                n={n}
                markRead={updates.markRead}
                resolve={updates.resolve}
              />
            ))}
          </ul>
          {(shownUpdates.length < listedUpdates.length ||
            updates.nextCursor) && (
            <LoadMore
              label="Show more"
              load={async () => {
                if (shownUpdates.length === listedUpdates.length) {
                  await updates.loadMore();
                }
                setAllUpdates(true);
              }}
            />
          )}
        </Box>
      )}
      {shownTodos.length === 0 && shownUpdates.length === 0 && (
        <EmptyList>
          <Text color="text-mid">{CAUGHT_UP[view]}</Text>
        </EmptyList>
      )}
    </Frame>
  );
}

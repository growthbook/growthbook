import { useState } from "react";
import { Flex } from "@radix-ui/themes";
import LoadingSpinner from "@/components/LoadingSpinner";
import Callout from "@/ui/Callout";
import Frame from "@/ui/Frame";
import { TodoRow, UpdateRow } from "./InboxRow";
import { EmptyGroup, GroupHeader, LoadMore, ResolveAll } from "./inboxParts";
import type { InboxView } from "./listFilters";
import { DismissedTodos, ResolvedUpdates } from "./PastItems";
import { useInbox } from "./useInbox";
import styles from "./NotificationInbox.module.scss";

const ROWS_SHOWN = 10;

export default function NotificationInbox({ view }: { view: InboxView }) {
  const { todos, updates, error, loaded, dismiss } = useInbox(view);
  const capped = view === "inbox";
  const [allTodos, setAllTodos] = useState(!capped);
  const [allUpdates, setAllUpdates] = useState(!capped);

  if (error) return <Callout status="error">{error.message}</Callout>;
  if (!loaded) return <LoadingSpinner />;

  const listedTodos = view === "updates" ? [] : todos;
  const listedUpdates = view === "todo" ? [] : updates.rows;
  // Older updates can wait behind a page that all repeats the to-dos.
  const moreUpdates = view !== "todo" && !!updates.nextCursor;
  const shownTodos = allTodos ? listedTodos : listedTodos.slice(0, ROWS_SHOWN);
  const shownUpdates = allUpdates
    ? listedUpdates
    : listedUpdates.slice(0, ROWS_SHOWN);
  const table = {
    mb: "0",
    px: "0",
    py: "0",
    flushOnPhone: true,
    className: capped ? undefined : styles.tracksPast,
  } as const;
  return (
    <Flex direction="column" gap="4">
      {view !== "updates" && (
        <Frame {...table}>
          <GroupHeader title="To Do" />
          {shownTodos.length ? (
            <ul className={styles.list}>
              {shownTodos.map((item) => (
                <TodoRow key={item.key} item={item} dismiss={dismiss} />
              ))}
            </ul>
          ) : (
            <EmptyGroup>Nothing to do</EmptyGroup>
          )}
          {shownTodos.length < listedTodos.length && (
            <LoadMore
              label={`Show ${listedTodos.length - shownTodos.length} more`}
              load={() => setAllTodos(true)}
            />
          )}
          {view === "todo" && <DismissedTodos />}
        </Frame>
      )}
      {view !== "todo" && (
        <Frame {...table}>
          <GroupHeader
            title="Updates"
            action={
              (shownUpdates.length > 0 || moreUpdates) && (
                <ResolveAll run={updates.resolveAll} />
              )
            }
          />
          {shownUpdates.length > 0 && (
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
          )}
          {!shownUpdates.length && !moreUpdates && (
            <EmptyGroup>No updates</EmptyGroup>
          )}
          {(shownUpdates.length < listedUpdates.length || moreUpdates) && (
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
          {view === "updates" && <ResolvedUpdates />}
        </Frame>
      )}
    </Flex>
  );
}

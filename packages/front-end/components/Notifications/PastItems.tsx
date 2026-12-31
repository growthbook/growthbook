import { type ReactNode, useState } from "react";
import Collapse, { CollapseTrigger } from "@/ui/Collapse";
import HelperText from "@/ui/HelperText";
import Text from "@/ui/Text";
import { TodoRow, UpdateRow } from "./InboxRow";
import { EmptyList, LoadMore } from "./inboxParts";
import { useNotificationList } from "./useNotificationList";
import { saysTheSame, useDismissedTodos } from "./useTodos";
import styles from "./NotificationInbox.module.scss";

const ROWS_SHOWN = 10;

function PastItems({
  label,
  count,
  children,
}: {
  label: string;
  count?: number | string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className={styles.pastTrigger}>
        <CollapseTrigger open={open} onOpenChange={setOpen} caret="start" fill>
          <Text size="sm" weight="medium" color="text-low">
            {label}
            {count ? ` (${count})` : null}
          </Text>
        </CollapseTrigger>
      </div>
      <Collapse open={open}>{children}</Collapse>
    </>
  );
}

function PastError({ label, error }: { label: string; error: Error }) {
  return (
    <PastItems label={label}>
      <EmptyList>
        <HelperText status="error">{error.message}</HelperText>
      </EmptyList>
    </PastItems>
  );
}

export function DismissedTodos() {
  const { dismissed, error, restore } = useDismissedTodos();
  if (error) return <PastError label="Dismissed" error={error} />;
  const groups = [
    { label: "Dismissed", items: dismissed.filter((i) => !i.acknowledged) },
    { label: "Acknowledged", items: dismissed.filter((i) => i.acknowledged) },
  ];
  return (
    <>
      {groups.map(
        ({ label, items }) =>
          items.length > 0 && (
            <PastItems key={label} label={label} count={items.length}>
              <ul className={styles.list}>
                {items.map((item) => (
                  <TodoRow key={item.key} item={item} restore={restore} />
                ))}
              </ul>
            </PastItems>
          ),
      )}
    </>
  );
}

export function ResolvedUpdates() {
  const list = useNotificationList({ query: "state=resolved" });
  const { dismissed } = useDismissedTodos();
  const rows = list.rows.filter(
    (n) => !dismissed.some((item) => saysTheSame(item, n)),
  );
  const [shown, setShown] = useState(ROWS_SHOWN);

  if (list.error) return <PastError label="Cleared" error={list.error} />;
  if (!rows.length && !list.nextCursor) return null;
  return (
    <PastItems
      label="Cleared"
      count={list.nextCursor && rows.length ? `${rows.length}+` : rows.length}
    >
      <ul className={styles.list}>
        {rows.slice(0, shown).map((n) => (
          <UpdateRow
            key={n.id}
            n={n}
            markRead={list.markRead}
            resolve={list.resolve}
          />
        ))}
      </ul>
      {(shown < rows.length || list.nextCursor) && (
        <LoadMore
          label="Show more"
          load={async () => {
            if (shown >= rows.length) await list.loadMore();
            setShown((n) => n + ROWS_SHOWN);
          }}
        />
      )}
    </PastItems>
  );
}

import { type ReactNode, useState } from "react";
import clsx from "clsx";
import { IconButton } from "@radix-ui/themes";
import { PiArrowSquareOut, PiCheck, PiX } from "react-icons/pi";
import { datetime } from "shared/dates";
import type { NotificationRecipient, RevisionStatus } from "shared/validators";
import { useUser } from "@/services/UserContext";
import { compactAge, entityNoun } from "@/components/ReviewRequests/utils";
import {
  revisionStatusColor,
  revisionStatusLabel,
} from "@/components/Reviews/RevisionStatusBadge";
import Badge from "@/ui/Badge";
import Link from "@/ui/Link";
import Tooltip from "@/ui/Tooltip";
import {
  dismissLabel,
  isPast,
  openLabel,
  pathOf,
  Sentence,
  SubjectIcon,
} from "./notificationParts";
import type { NotificationView } from "./listFilters";
import type { NotificationRow, WorkItem } from "./types";
import styles from "./NotificationInbox.module.scss";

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
  about: (string | false | null | undefined)[];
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

function useSentTo() {
  const { teams } = useUser();
  return (recipient: NotificationRecipient) =>
    recipient.type === "team"
      ? `Sent to ${teams?.find((t) => t.id === recipient.teamId)?.name ?? "your team"}`
      : null;
}

export function TodoRow({
  item,
  dismiss,
}: {
  item: WorkItem & { detail: string | null };
  dismiss: (item: WorkItem) => Promise<void>;
}) {
  const sentTo = useSentTo();
  return (
    <InboxRow
      icon={<SubjectIcon type={item.subject.type} event={item.icon} />}
      sentence={<Sentence parts={item.sentence} />}
      detail={item.detail}
      about={[entityNoun(item.subject.type), item.context?.version]}
      why={sentTo(item.recipient)}
      date={item.since}
      href={item.path}
      opens={item.source === "reviews.requested" ? "Review" : "View draft"}
      action={{
        label: dismissLabel(item.recipient),
        icon: <PiX size={16} />,
        run: () => dismiss(item),
      }}
    />
  );
}

const WHY: Partial<Record<NotificationRow["reason"], string>> = {
  author: "You wrote this draft",
  contributor: "You worked on this draft",
  direct: "You’re a reviewer",
};

export function UpdateRow({
  n,
  view = "inbox",
  todo,
  dismiss,
  markRead,
  resolve,
}: {
  n: NotificationRow;
  view?: NotificationView;
  // The to-do this is also listed as.
  todo?: WorkItem;
  dismiss?: (item: WorkItem) => Promise<void>;
  markRead: (n: NotificationRow) => Promise<void>;
  resolve: (n: NotificationRow) => Promise<void>;
}) {
  const sentTo = useSentTo();
  const resolved = !todo && isPast(n);
  const marked = resolved && view === "all";
  return (
    <InboxRow
      icon={<SubjectIcon type={n.target.type} event={n.icon} />}
      sentence={<Sentence parts={n.sentence} fallback={n.title} />}
      detail={n.detail}
      about={[
        entityNoun(n.target.type),
        n.context?.version,
        marked && "Resolved",
      ]}
      why={sentTo(n.recipient) ?? WHY[n.reason] ?? null}
      badge={statusBadge(n.state)}
      date={n.dateCreated}
      href={pathOf(n.url)}
      opens={openLabel(n.type)}
      onOpen={() => {
        markRead(n).catch(() => undefined);
      }}
      past={marked}
      action={
        todo && dismiss
          ? {
              label: dismissLabel(todo.recipient),
              icon: <PiX size={16} />,
              run: () => dismiss(todo),
            }
          : resolved || n.type === "reviews.requested"
            ? null
            : {
                label: "Resolve",
                icon: <PiCheck size={16} />,
                run: () => resolve(n),
              }
      }
    />
  );
}

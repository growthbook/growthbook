import { createElement } from "react";
import clsx from "clsx";
import type { IconType } from "react-icons";
import {
  PiArrowCounterClockwiseBold,
  PiAtBold,
  PiChatCircleDotsFill,
  PiCheckBold,
  PiEyeBold,
  PiPlusMinusBold,
  PiRocketLaunchFill,
  PiXBold,
} from "react-icons/pi";
import { reviewerKey } from "shared/enterprise";
import type { RadixColor } from "@/ui/HelperText";
import { entityIcon, entityNoun } from "@/components/ReviewRequests/utils";
import type { NotificationRow, WorkItem } from "./types";
import styles from "./notificationParts.module.scss";

function isPast(n: NotificationRow): boolean {
  return (!n.open && !!n.resolvedAt) || !n.unread;
}

// One to-do stands for my request and my team's, but only its own row can dismiss it.
export function rowStanding(
  n: NotificationRow,
  todo: WorkItem | undefined,
): { dismisses: WorkItem | null; resolved: boolean } {
  const dismisses =
    todo && reviewerKey(todo.recipient) === reviewerKey(n.recipient)
      ? todo
      : null;
  const stillOwed = !!todo && (!!dismisses || n.open);
  return { dismisses, resolved: !stillOwed && isPast(n) };
}

export function pathOf(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url, window.location.origin);
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return null;
  }
}

export function Sentence({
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

const EVENT_ICONS: Record<string, { Icon: IconType; color: RadixColor }> = {
  clipboard: { Icon: PiEyeBold, color: "amber" },
  check: { Icon: PiCheckBold, color: "green" },
  "plus-minus": { Icon: PiPlusMinusBold, color: "red" },
  undo: { Icon: PiArrowCounterClockwiseBold, color: "gray" },
  message: { Icon: PiChatCircleDotsFill, color: "violet" },
  "at-sign": { Icon: PiAtBold, color: "violet" },
  rocket: { Icon: PiRocketLaunchFill, color: "indigo" },
  trash: { Icon: PiXBold, color: "gray" },
};

export function SubjectIcon({ type, event }: { type: string; event: string }) {
  const what = EVENT_ICONS[event];
  return (
    <span
      className={clsx(styles.subject, what && styles.event)}
      style={
        what
          ? {
              background: `var(--${what.color}-9)`,
              color: `var(--${what.color}-contrast)`,
            }
          : undefined
      }
      role="img"
      aria-label={entityNoun(type)}
    >
      {what ? <what.Icon /> : createElement(entityIcon(type))}
    </span>
  );
}

// One member's dismissal clears a team's item for all of them.
export const dismissLabel = (recipient: { type: "user" | "team" }) =>
  recipient.type === "team" ? "Dismiss for your team" : "Dismiss";

const OPEN_LABELS: Record<string, string> = {
  "reviews.verdict": "View review",
  "reviews.commented": "View comment",
  "mentions.created": "View comment",
};

export const openLabel = (type: string) => OPEN_LABELS[type] ?? "View changes";

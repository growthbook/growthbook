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
import type { RadixColor } from "@/ui/HelperText";
import { withOpticalWeight } from "@/components/Layout/opticalWeight";
import { entityIcon, entityNoun } from "@/components/ReviewRequests/utils";
import type { NotificationRow } from "./types";
import styles from "./notificationParts.module.scss";

export function isPast(n: NotificationRow): boolean {
  return (!n.open && !!n.resolvedAt) || !n.unread;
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

// By the icon name the server gives a notification or to-do. Phosphor's bold still reads
// thin at 9px, so the line icons are thickened.
const EVENT_BADGES: Record<
  string,
  // ownShape: the icon is the badge, rather than sitting on a disc.
  { Icon: IconType; color: RadixColor; ownShape?: boolean }
> = {
  clipboard: { Icon: PiEyeBold, color: "violet" },
  check: { Icon: withOpticalWeight(PiCheckBold, 20), color: "green" },
  "plus-minus": { Icon: withOpticalWeight(PiPlusMinusBold, 12), color: "red" },
  undo: {
    Icon: withOpticalWeight(PiArrowCounterClockwiseBold, 20),
    color: "gray",
  },
  message: { Icon: PiChatCircleDotsFill, color: "violet", ownShape: true },
  "at-sign": { Icon: PiAtBold, color: "violet" },
  rocket: { Icon: PiRocketLaunchFill, color: "indigo" },
  trash: { Icon: withOpticalWeight(PiXBold, 20), color: "gray" },
};

const solid = (color: RadixColor) => ({
  background: `var(--${color}-9)`,
  color: `var(--${color}-contrast)`,
});

// What it is about, as a tile with a badge for what happened to it.
export function SubjectIcon({ type, event }: { type: string; event: string }) {
  const badge = EVENT_BADGES[event];
  return (
    <span className={styles.subject} role="img" aria-label={entityNoun(type)}>
      {createElement(entityIcon(type))}
      {badge && (
        <span
          className={clsx(styles.badge, badge.ownShape && styles.ownShape)}
          style={
            badge.ownShape
              ? { color: `var(--${badge.color}-9)` }
              : solid(badge.color)
          }
        >
          <badge.Icon />
        </span>
      )}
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

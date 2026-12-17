import { createElement } from "react";
import clsx from "clsx";
import type { IconType } from "react-icons";
import {
  PiArchiveFill,
  PiArrowCounterClockwiseBold,
  PiAtBold,
  PiChartBarFill,
  PiChatCircleDotsFill,
  PiCheckBold,
  PiClockBold,
  PiEyeBold,
  PiPencilSimpleFill,
  PiPlayFill,
  PiPlusMinusBold,
  PiRocketLaunchFill,
  PiStopFill,
  PiWarningFill,
  PiXBold,
} from "react-icons/pi";
import { Flex } from "@radix-ui/themes";
import Button from "@/ui/Button";
import type { RadixColor } from "@/ui/HelperText";
import { withOpticalWeight } from "@/components/Layout/opticalWeight";
import { entityIcon, entityNoun } from "@/components/ReviewRequests/utils";
import type { NotificationRow } from "./types";
import styles from "./notificationParts.module.scss";

export type NotificationView = "relevant" | "all";
export const VIEW_OPTIONS: { value: NotificationView; label: string }[] = [
  { value: "relevant", label: "Unresolved" },
  { value: "all", label: "Include resolved" },
];

export type UpdatesShown = "important" | "all";
const UPDATES_SHOWN: { value: UpdatesShown; label: string }[] = [
  { value: "important", label: "Important" },
  { value: "all", label: "All" },
];

export function UpdatesToggle({
  value,
  setValue,
}: {
  value: UpdatesShown;
  setValue: (value: UpdatesShown) => void;
}) {
  return (
    <Flex align="center" gap="1" role="group" aria-label="Updates shown">
      {UPDATES_SHOWN.map((o) => (
        <Button
          key={o.value}
          size="sm"
          variant={o.value === value ? "soft" : "ghost"}
          color={o.value === value ? "violet" : "gray"}
          aria-pressed={o.value === value}
          onClick={() => setValue(o.value)}
        >
          {o.label}
        </Button>
      ))}
    </Flex>
  );
}

const TERMINAL = new Set(["published", "merged", "discarded", "closed"]);

// Only "All" lists these: what is unresolved shows at full strength.
export function isPast(n: NotificationRow): boolean {
  return (
    TERMINAL.has(n.state ?? "") || (!n.open && !!n.resolvedAt) || !n.unread
  );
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
  archive: { Icon: PiArchiveFill, color: "gray" },
  play: { Icon: PiPlayFill, color: "green" },
  stop: { Icon: PiStopFill, color: "gray" },
  clock: { Icon: PiClockBold, color: "amber" },
  pencil: { Icon: PiPencilSimpleFill, color: "gray" },
  chart: { Icon: PiChartBarFill, color: "indigo" },
  warning: { Icon: PiWarningFill, color: "amber", ownShape: true },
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
  "watched.rollout": "View",
  "watched.lifecycle": "View",
  "watched.results": "View",
  "watched.health": "View",
  "watched.details": "View",
};

export const openLabel = (type: string) => OPEN_LABELS[type] ?? "View changes";

import type { ReactNode } from "react";
import {
  PiBellFill,
  PiClipboardTextFill,
  PiInfo,
  PiWarningFill,
} from "react-icons/pi";
import type { WorkSeverity } from "shared/validators";
import type { NotificationRow, WorkItem } from "./types";
import styles from "./notificationParts.module.scss";

export type NotificationView = "relevant" | "all";
export const VIEW_OPTIONS: { value: NotificationView; label: string }[] = [
  { value: "relevant", label: "Unresolved" },
  { value: "all", label: "All" },
];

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

const WORK_ICONS: Record<string, ReactNode> = {
  clipboard: <PiClipboardTextFill />,
};
const SEVERITY_ICONS: Record<WorkSeverity, ReactNode> = {
  alert: <PiWarningFill />,
  action: <PiBellFill />,
  notice: <PiInfo />,
};
const SEVERITY_COLORS: Record<WorkSeverity, string> = {
  alert: "red",
  action: "violet",
  notice: "gray",
};

// The icon says what kind of thing it is and its colour how much it matters,
// never the subject's state: the sentence says that.
export function WorkIcon({
  icon,
  severity,
}: Pick<WorkItem, "icon" | "severity">) {
  const color = SEVERITY_COLORS[severity];
  // Solid for what needs them, so it reads louder than the news below.
  const solid = severity !== "notice";
  return (
    <span
      className={styles.kindIcon}
      style={
        solid
          ? {
              background: `var(--${color}-9)`,
              color: `var(--${color}-contrast)`,
            }
          : { background: `var(--${color}-a3)`, color: `var(--${color}-11)` }
      }
    >
      {WORK_ICONS[icon] ?? SEVERITY_ICONS[severity]}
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

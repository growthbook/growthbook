import React from "react";
import {
  PiCheckBold,
  PiClockFill,
  PiLockSimpleFill,
  PiPencil,
  PiPlusMinusBold,
  PiSpinnerGap,
  PiXCircleFill,
} from "react-icons/pi";
import type { RevisionStatus } from "shared/validators";
import type { EventUser } from "shared/types/events/event-types";
import Badge from "@/ui/Badge";
import { RadixColor } from "@/ui/HelperText";

// Entity-agnostic revision identity — enough to render status badges, labels,
// and icons without depending on FeatureRevisionInterface.
export interface RevisionLike {
  version: number;
  status: RevisionStatus;
  createdBy?: EventUser | null;
}

export function isRampGenerated(r: Pick<RevisionLike, "createdBy">): boolean {
  return (
    r.createdBy?.type === "system" && r.createdBy.subtype === "ramp-schedule"
  );
}

export interface Props {
  revision: RevisionLike | null | undefined;
  liveVersion: number;
}

export function revisionStatusColor(
  status: RevisionStatus | "live",
): RadixColor {
  switch (status) {
    case "live":
      return "green";
    case "draft":
      return "amber";

    case "pending-review":
      return "orange";
    case "approved":
      return "green";
    case "changes-requested":
      return "red";
    case "discarded":
      // Same gray as Locked; distinguished by the solid (inverted) badge
      // variant — see revisionStatusBadgeVariant.
      return "gray";
    case "published":
    default:
      return "gray";
  }
}

// Discarded renders as a solid (inverted) gray badge so it reads as muted
// but stays distinguishable from Locked's soft gray.
export function revisionStatusBadgeVariant(
  status: RevisionStatus | "live",
): "solid" | "soft" {
  if (status === "discarded" || status === "live") return "solid";
  return "soft";
}

export function revisionStatusIcon(
  status: RevisionStatus | "live",
): React.ReactNode {
  switch (status) {
    case "live":
      return null;
    case "approved":
      // Standalone bold glyph (matching the timeline's verdict icon) — the
      // surrounding chip/band provides the container.
      return <PiCheckBold />;
    case "pending-review":
      // Spinner glyph (not animated) — distinct from the scheduled-publish clock.
      return <PiSpinnerGap />;
    case "changes-requested":
      return <PiPlusMinusBold />;
    case "discarded":
      return <PiXCircleFill />;
    case "pending-parent":
      return <PiClockFill />;
    case "published":
      // Label is "Locked" — a previously-published, now-immutable revision
      return <PiLockSimpleFill />;
    case "draft":
    default:
      return <PiPencil />;
  }
}

export function draftStatusDotColor(status: string): string {
  switch (status) {
    case "approved":
      return "var(--green-9)";
    case "draft":
      return "var(--amber-9)";
    case "merged":
    case "discarded":
      return "var(--gray-9)";
    default:
      return "var(--red-9)"; // pending-review, changes-requested
  }
}

export function revisionStatusLabel(
  status: RevisionStatus | "live" | "merged",
): string {
  switch (status) {
    case "live":
      return "Live";
    case "draft":
      return "Draft";
    case "pending-review":
      return "Ready for review";
    case "approved":
      return "Approved";
    case "changes-requested":
      return "Changes requested";
    case "discarded":
      return "Discarded";
    // Waiting on its ramp schedule to publish it.
    case "pending-parent":
      return "Held";
    case "merged":
      return "Locked";
    case "published":
      return "Locked";
    default:
      return status;
  }
}

export default function RevisionStatusBadge({ revision, liveVersion }: Props) {
  if (!revision) return null;
  const status = revision.version === liveVersion ? "live" : revision.status;
  return (
    <Badge
      label={revisionStatusLabel(status)}
      radius="full"
      color={revisionStatusColor(status)}
      variant={revisionStatusBadgeVariant(status)}
    />
  );
}

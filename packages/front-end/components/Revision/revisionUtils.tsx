import React from "react";
import {
  Revision,
  RevisionStatus,
  applyTopLevelPatchOps,
  landedOps,
} from "shared/enterprise";
import { isActiveDraftStatus } from "shared/validators";
import Badge from "@/ui/Badge";
import type { AuthContextValue } from "@/services/auth";
import {
  revisionStatusColor,
  revisionStatusLabel,
  revisionStatusBadgeVariant,
} from "@/components/Reviews/RevisionStatusBadge";

export type RevisionBadgeStatus = RevisionStatus | "live";

// Where an edit made in view lands: the draft in view, or a new draft cut from
// live. Null on a published or discarded revision, which is history.
function draftWriteQuery(selected: Revision | null): string | null {
  if (!selected) return "?forceCreateRevision=1";
  return isActiveDraftStatus(selected.status)
    ? `?revisionId=${selected.id}`
    : null;
}

export function pastRevisionEditReason(
  selected: Revision | null,
): string | null {
  if (draftWriteQuery(selected) !== null) return null;
  return selected?.status === "discarded"
    ? "You cannot edit a discarded revision"
    : "You cannot edit a published revision";
}

// A PUT made in view, to where draftWriteQuery says. Returns the draft it
// created, if any.
export async function putInDraft(
  apiCall: AuthContextValue["apiCall"],
  path: string,
  selected: Revision | null,
  body: Record<string, unknown>,
): Promise<Revision | null> {
  const query = draftWriteQuery(selected);
  if (query === null) throw new Error(pastRevisionEditReason(selected) ?? "");
  const res = await apiCall<{ revision?: Revision }>(`${path}${query}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
  return res?.revision ?? null;
}

// What publishing a draft lands: only what it changed from its base, so
// changes made to live since are kept, as the server merges it.
export function draftLandedState<T extends Record<string, unknown>>(
  revision: { target: { snapshot: unknown; proposedChanges: unknown } },
  live: T,
): T {
  return applyTopLevelPatchOps(
    live,
    landedOps(
      live,
      revision.target.snapshot as Record<string, unknown>,
      revision.target.proposedChanges,
    ),
  );
}

// Render a revision status badge. Delegates color/label/variant to the feature
// status helpers (`components/Reviews/RevisionStatusBadge`) so features, saved
// groups, and constants all share one source of truth for draft-state styling.
export function getStatusBadge(
  status: RevisionBadgeStatus,
  requiresApproval: boolean = true,
) {
  // If approvals are not required, show pending-review as Draft.
  const effective: RevisionBadgeStatus =
    status === "pending-review" && !requiresApproval ? "draft" : status;
  // The feature helpers key off the feature revision status, which uses
  // "published" where the generic revision model uses "merged" (both = Locked).
  const featureStatus = (
    effective === "merged" ? "published" : effective
  ) as Parameters<typeof revisionStatusColor>[0];
  return (
    <Badge
      label={revisionStatusLabel(effective)}
      color={revisionStatusColor(featureStatus)}
      variant={revisionStatusBadgeVariant(featureStatus)}
      radius="full"
    />
  );
}

// Builds the saved-group revision deep-link using `?v=<n>`. Falls back to the
// base URL only when the revision has no version populated.
export function buildSavedGroupRevisionUrl(
  savedGroupId: string,
  revision?: Pick<Revision, "version"> | null,
): string {
  const base = `/saved-groups/${savedGroupId}`;
  if (revision && revision.version !== undefined)
    return `${base}?v=${revision.version}`;
  return base;
}

// Builds the constant revision deep-link using `?v=<n>` (mirrors saved groups).
// The detail page is addressed by the constant's `key`, not its internal id.
export function buildConstantRevisionUrl(
  constantKey: string,
  revision?: Pick<Revision, "version"> | null,
): string {
  const base = `/constants/${constantKey}`;
  if (revision && revision.version !== undefined)
    return `${base}?v=${revision.version}`;
  return base;
}

// Config revision deep-link. Configs are `config`-type constants but live on the
// dedicated `/configs` route.
export function buildConfigRevisionUrl(
  configKey: string,
  revision?: Pick<Revision, "version"> | null,
): string {
  const base = `/configs/${configKey}`;
  if (revision && revision.version !== undefined)
    return `${base}?v=${revision.version}`;
  return base;
}

export function buildSDKConnectionRevisionUrl(
  sdkConnectionId: string,
  revision?: Pick<Revision, "version"> | null,
): string {
  const base = `/sdks/${sdkConnectionId}`;
  if (revision && revision.version !== undefined)
    return `${base}?v=${revision.version}`;
  return base;
}

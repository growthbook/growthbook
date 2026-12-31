import type {
  ChannelId,
  NotificationEntity,
  NotificationInterface,
  NotificationKind,
  NotificationRecipient,
  NotificationType,
  RequestedReviewer,
  ReviewAnchor,
  ReviewerRef,
  NotificationPriority,
  NotificationReason,
} from "shared/validators";
import type { ReviewerVerdict } from "shared/enterprise";
import type { EventName } from "shared/types/events/base-types";
import type { EventUser } from "shared/types/events/event-types";
import type { Context } from "back-end/src/models/BaseModel";
import type { ReviewEventVerb } from "back-end/src/notifications/define";

export type RevisionEvent = {
  id: string;
  date: Date;
  name: EventName;
  verb: ReviewEventVerb;
  actor: EventUser;
  actorId: string | null;
  entity: NotificationEntity;
  authorId: string | null;
  contributorIds: string[];
  requestedReviewers: ReviewerRef[];
  added: ReviewerRef[];
  removed: ReviewerRef[];
  reRequested: ReviewerRef[];
  fulfilledTeamIds: string[];
  commentId: string | null;
  anchor: ReviewAnchor | null;
  mentioned: ReviewerRef[];
  reviewComment: string | null;
  previousComment: string | null;
  // Not in the payload; the handler reads it from the draft's comments.
  threadParticipantIds: string[];
};

// `note`: rows that show the event's comment without being keyed on it, i.e. a verdict's.
export type RowMatch =
  | "entity"
  | "reviewer"
  | "removed"
  | "comment"
  | "mentioned"
  | "note";

export type EventRule<M extends RowMatch = RowMatch> = {
  events: EventName[];
  match: M;
};

export type EntityRef =
  | NotificationEntity
  | { type: "user" | "team" | "api_key" | "system"; id: string };

export type Hydrated = {
  name: string;
  // Set when the entity's page and API are addressed by key rather than id.
  key?: string;
  title?: string;
  version?: number;
  status?: string;
  endedAt?: Date;
  fulfilledTeams?: string[];
  verdicts?: ReviewerVerdict[];
  asks?: RequestedReviewer[];
  // The author and contributors: their team's asks wait on the others.
  authors?: string[];
  // The entity itself, whatever the revision's status.
  archived?: boolean;
  exists: boolean;
  canView: boolean;
  // Unknown, not missing: nothing is settled or sent on it.
  failed?: boolean;
};

// Null when the recipient cannot see the draft.
export type RowContext = {
  name: string;
  title: string | null;
  version: string | null;
};

export type SentenceParts = {
  actorName: string | null;
  verb: string;
  objectName: string;
  title: string | null;
  suffix?: string;
};

export type Rendered = {
  title: string;
  body?: string;
  icon: string;
  sentence?: SentenceParts;
  // Mention tokens are kept for each channel to render.
  detail: string | null;
};

export type RenderView = {
  recipient: NotificationRecipient;
  actor: Hydrated | null;
  team: Hydrated | null;
};

// `since` dates the event that made the ask, or the row's state.
export type AskCheck = {
  recipient: NotificationRecipient;
  since: Date;
  live: Hydrated;
  membersOf: (teamId: string) => string[];
};

export interface NotificationDefinition {
  type: NotificationType;
  kind: NotificationKind;
  on: EventName[];
  recipients(event: RevisionEvent): NotificationRecipient[];
  priority(reason: NotificationReason): NotificationPriority;
  // One row per comment, not per entity.
  perComment?: boolean;
  closesOn?: EventRule[];
  // In the bell a to-do (back-end/src/work) stands for these rows; they still push.
  shownAsWork?: boolean;
  // Reports its subject ending, so that end doesn't settle it.
  reportsEnd?: boolean;
  reopensOn?: EventRule<"reviewer">[];
  updatesOn?: EventRule<"comment" | "note">[];
  removesOn?: EventRule<"comment" | "mentioned">[];
  // Catches a closing event that was handled before the row existed.
  stillOpen?(ask: AskCheck): boolean;
  stillNews?(news: { actorId: string | null; live: Hydrated }): boolean;
  // A null event could not be loaded: render without detail.
  render(
    event: RevisionEvent | null,
    entity: Hydrated,
    view: RenderView,
  ): Rendered;
  // Used when the user has no matching rule. In-app is always on.
  defaults: Partial<Record<ChannelId, boolean>>;
}

export interface EntityFactory<R extends EntityRef = EntityRef> {
  type: R["type"];
  // Keyed by refKey(ref).
  loadMany(ctx: Context, refs: R[]): Promise<Map<string, Hydrated>>;
  // Relative to APP_ORIGIN. `entity` is what loadMany returned for the ref.
  route(ref: R, anchor?: ReviewAnchor | null, entity?: Hydrated): string | null;
}

// "unavailable": the recipient became unreachable after the check, so the send is a skip.
export type Delivery = "sent" | "unavailable";

export interface Channel {
  id: ChannelId;
  // Both throw when a lookup fails, so the send is retried rather than skipped for good.
  isAvailable(ctx: Context, userId: string): Promise<boolean>;
  deliver(
    ctx: Context,
    args: {
      row: NotificationInterface;
      userId: string;
      rendered: Rendered;
      url: string | null;
      context: RowContext | null;
    },
  ): Promise<Delivery>;
}

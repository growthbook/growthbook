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
  WatchTopic,
} from "shared/validators";
import type { ReviewerVerdict } from "shared/enterprise";
import type { EventName } from "shared/types/events/base-types";
import type { EventUser } from "shared/types/events/event-types";
import type { Context } from "back-end/src/models/BaseModel";
import type { ReviewEventVerb } from "back-end/src/notifications/define";

export type RevisionEvent = {
  id: string;
  // When the event was stored; orders events for folding.
  date: Date;
  name: EventName;
  verb: ReviewEventVerb;
  actor: EventUser;
  // The person behind the actor, when there is one.
  actorId: string | null;
  entity: NotificationEntity;
  authorId: string | null;
  contributorIds: string[];
  // Every live ask on the draft when the event was emitted.
  requestedReviewers: ReviewerRef[];
  // reviewersChanged only.
  added: ReviewerRef[];
  removed: ReviewerRef[];
  reRequested: ReviewerRef[];
  // Requested teams a verdict (or the withdrawn verdict) answered.
  fulfilledTeamIds: string[];
  commentId: string | null;
  anchor: ReviewAnchor | null;
  // Everyone the comment @mentions.
  mentioned: ReviewerRef[];
  // The comment, verdict note or request note, as written at the time.
  reviewComment: string | null;
  // The comment's text before an edit.
  previousComment: string | null;
  // What a publish that did nothing else archived (true) or unarchived (false).
  archives: boolean | null;
};

// Something that happened to an item, for the people watching it.
export type ItemEvent = Pick<
  RevisionEvent,
  "id" | "date" | "name" | "actor" | "actorId" | "entity"
> & {
  topic: WatchTopic;
  says: {
    icon: string;
    // After the name of whoever did it; null when no one did.
    active: string | null;
    // After the item's name, when no person did it.
    passive: string;
    detail: string | null;
    // Everything the detail is cut from, a line each.
    body?: string;
  };
  // The Feature Flag's live revision.
  version: number | null;
  // Who wrote or reviewed it: their own notification about it stands for this
  // one.
  participants: string[];
  // The item's projects at the time, which decide who may hear about it.
  projects: string[];
  // The item's name, once it can only be read from here.
  deletedName: string | null;
};

export type NotificationEvent = RevisionEvent | ItemEvent;

// Which of a definition's open rows a rule reaches: every row on the event's
// entity, the asks of whoever gave or withdrew a verdict (and the teams it
// answered), the asks the event removed, the rows from the event's comment,
// the rows from the event's comment for whoever it newly mentions, or the rows
// that show the event's comment without being keyed on it (a verdict's note).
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
  // The entity's own key, when its page and API are addressed by one
  // (Constants, Configs) rather than by id.
  key?: string;
  // The revision's title, when the ref names a revision.
  title?: string;
  // Its name before it was deleted, for someone who could see it.
  deletedName?: string;
  // The generic revision's version number, when it has one.
  version?: number;
  status?: string;
  // Teams whose live review ask on this entity a member has fulfilled.
  fulfilledTeams?: string[];
  // The verdicts given on the revision.
  verdicts?: ReviewerVerdict[];
  // The review asks on the revision that were not withdrawn.
  asks?: RequestedReviewer[];
  // The entity itself is archived, whatever the revision's status.
  archived?: boolean;
  exists: boolean;
  canView: boolean;
  // The lookup failed: unknown, not missing. Nothing is settled or sent on it.
  failed?: boolean;
};

// Which draft a row is about, as the bell and push channels show it beside
// the sentence. Null when the recipient cannot see the draft.
export type RowContext = {
  // The entity's name, e.g. the Feature Flag key.
  name: string;
  title: string | null;
  // "v4".
  version: string | null;
};

// The sentence a title is built from, so a client can emphasise the actor and
// the object without parsing the rendered text.
export type SentenceParts = {
  actorName: string | null;
  verb: string;
  objectName: string;
  title: string | null;
  // Words after the object, e.g. "again".
  suffix?: string;
};

export type Rendered = {
  title: string;
  body?: string;
  icon: string;
  // The label on an email or Slack button; a review's when left out.
  opens?: string;
  // The tab of the page to land on.
  tab?: string;
  sentence?: SentenceParts;
  // The event's comment, clipped, with mention tokens kept for each channel.
  detail: string | null;
};

// What is true now, loaded live, next to the row's event.
export type RenderView = {
  recipient: NotificationRecipient;
  actor: Hydrated | null;
  // The recipient team, for team rows.
  team: Hydrated | null;
};

// An ask as the live entity shows it. `since` is the date of the event that
// made the ask (or of the row's state).
export type AskCheck = {
  recipient: NotificationRecipient;
  since: Date;
  live: Hydrated;
  membersOf: (teamId: string) => string[];
};

// Declarative: maps events to rows. No database reads.
export interface NotificationDefinition<
  E extends NotificationEvent = NotificationEvent,
> {
  type: NotificationType;
  kind: NotificationKind;
  // Events that write this definition's rows.
  on: EventName[];
  recipients(event: RevisionEvent): NotificationRecipient[];
  // How much it matters to someone who gets it for this reason.
  priority(reason: NotificationReason): NotificationPriority;
  // Rows key on the event's comment: one row per comment, not per entity.
  perComment?: boolean;
  // Settle this definition's open rows.
  closesOn?: EventRule[];
  // In the bell, the open to-do (back-end/src/work) stands for these rows;
  // they still go out on push channels.
  shownAsWork?: boolean;
  // Reports its subject ending (a publish), so that end doesn't settle it.
  // Every other row settles once its subject is gone or has ended.
  reportsEnd?: boolean;
  // Events this close together are one story: a row tells all of them, and
  // sends wait this long so that only the last one goes.
  batchMs?: number;
  // Reopen the reviewer's latest settled row, when the entity still wants it.
  reopensOn?: EventRule<"reviewer">[];
  // Show this edit on the comment's rows, in place of the text they show.
  updatesOn?: EventRule<"comment" | "note">[];
  // Delete the rows that came from the comment.
  removesOn?: EventRule<"comment" | "mentioned">[];
  // For an ask: false once the live entity shows that an event closesOn names
  // happened since. Handled first, that event found no row to close.
  stillOpen?(ask: AskCheck): boolean;
  // For news: false once the live draft shows it no longer matters.
  stillNews?(news: { actorId: string | null; live: Hydrated }): boolean;
  // A null event is one that could not be loaded: render without detail.
  render(event: E | null, entity: Hydrated, view: RenderView): Rendered;
  // Push channels on when the user has no matching rule. In-app is always on.
  defaults: Partial<Record<ChannelId, boolean>>;
}

// One per entity type. Loads entities, and the revision a ref names, in one
// batched pass per type.
export interface EntityFactory<R extends EntityRef = EntityRef> {
  type: R["type"];
  // Keyed by refKey(ref).
  loadMany(ctx: Context, refs: R[]): Promise<Map<string, Hydrated>>;
  // The only place a URL is built. Relative to APP_ORIGIN. `entity` is what
  // loadMany returned for the ref.
  route(ref: R, anchor?: ReviewAnchor | null, entity?: Hydrated): string | null;
}

// "unavailable": at send time the channel found no way to reach the recipient
// (e.g. deleted since the check), so the send is a skip, not a send.
export type Delivery = "sent" | "unavailable";

export interface Channel {
  id: ChannelId;
  // Both throw when they cannot tell (a lookup failed), so a send is retried
  // rather than skipped for good.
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

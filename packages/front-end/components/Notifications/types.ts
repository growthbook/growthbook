import type {
  ChannelId,
  NotificationActor,
  NotificationKind,
  NotificationReason,
  MutedTarget,
  NotificationEntity,
  NotificationRecipient,
  NotificationType,
  ReviewAnchor,
  ReviewerRef,
  TeamAskChannels,
  TypeChannels,
  UserChannelsEnabled,
} from "shared/validators";
import type { PreviousVerdict, ReviewerState } from "shared/enterprise";

// Wire shapes of the notification-center and review endpoints. The back-end
// builds these in its controllers without shared types, so they live here.

export type NotificationRow = {
  id: string;
  type: string;
  kind: NotificationKind;
  reason: NotificationReason;
  recipient: NotificationRecipient;
  target: NotificationEntity;
  anchor: ReviewAnchor | null;
  detail: string | null;
  // The draft's title and version, e.g. "Raise rollout to 50%" and "v4".
  context?: { title: string | null; version: string | null } | null;
  open: boolean;
  resolvedAt: string | null;
  unread: boolean;
  dateCreated: string;
  title: string;
  sentence: {
    actorName: string | null;
    verb: string;
    objectName: string;
    title: string | null;
    // Words after the object, e.g. "again".
    suffix?: string;
  } | null;
  body: string | null;
  icon: string;
  url: string | null;
  state: string | null;
  actor: { type: NotificationActor["type"]; id: string; name: string } | null;
};

export type NotificationsResponse = {
  notifications: NotificationRow[];
  nextCursor: string | null;
};

export type BadgeResponse = { count: number; capped: boolean };

export type NotificationTypeInfo = {
  type: NotificationType;
  category: string;
  kind: NotificationKind;
  defaults: Partial<Record<ChannelId, boolean>>;
};

export type SlackState = {
  slack: "linked" | "unlinked" | "not-installed";
  workspaceName?: string;
  slackHandle?: string;
};

export type NotificationSettingsResponse = {
  typeChannels: TypeChannels[];
  muted: MutedTarget[];
  teamAsks: TeamAskChannels[];
  channelsEnabled: UserChannelsEnabled;
  slack: SlackState;
  channels: { id: ChannelId; available: boolean }[];
  types: NotificationTypeInfo[];
};

export type InboxLane = "need" | "again" | "yours" | "waiting" | "ready";

export type InboxReviewer = ReviewerRef & {
  name: string;
  state: ReviewerState;
  // The verdict given before a re-request, while the ask is open again.
  previousState: PreviousVerdict | null;
};

export type ReviewViewReviewer = InboxReviewer & {
  // "user": someone who reviewed; "ask": a live ask nobody has fulfilled yet.
  kind: "user" | "ask";
  // The team ask the verdict fulfilled, when they weren't asked by name.
  viaTeamId: string | null;
  canApprove: boolean;
  requiredByPolicy: boolean;
};

export type ReviewEngine = "feature" | "generic";

export type InboxItem = {
  engine: ReviewEngine;
  ref: string;
  target: NotificationEntity;
  lane: InboxLane;
  status: string;
  name: string;
  title: string | null;
  parent: { type: string; key: string; name: string } | null;
  version: number | null;
  author: { id: string; name: string } | null;
  reviewers: InboxReviewer[];
  reviewRequestedAt: string | null;
  lastActivityAt: string;
  environments: string[];
  commentCount: number;
};

export type InboxResponse = {
  items: InboxItem[];
  counts: Partial<Record<InboxLane, number>>;
  nextCursor: string | null;
};

export type InboxNeighbor = Pick<
  InboxItem,
  "engine" | "ref" | "parent" | "version"
>;

// Where a review sits in the whole inbox (every lane, newest first), for the
// review page's previous and next arrows. Null when the inbox does not list it.
export type InboxPositionResponse = {
  position: {
    index: number;
    total: number;
    lane: InboxLane;
    lastActivityAt: string;
    previous: InboxNeighbor | null;
    next: InboxNeighbor | null;
  } | null;
};

export type Person = { id: string; name: string };

export type RuleChange = {
  ruleId: string;
  change: "added" | "removed" | "modified" | "moved";
  environments: string[];
  before: unknown;
  after: unknown;
  commentCount: number;
};

export type ChangeSet = {
  fields: { field: string; before: unknown; after: unknown }[];
  rules: RuleChange[];
  lists: { field: string; added: unknown[]; removed: unknown[] }[];
};

export type ReviewComment = {
  id: string;
  author: Person | null;
  text: string;
  dateCreated: string;
  anchor: ReviewAnchor | null;
  decision: "comment" | "approve" | "request-changes";
  anchorMissing: boolean;
};

export type ReviewRequestView = {
  engine: ReviewEngine;
  ref: string;
  target: NotificationEntity;
  status: string;
  reviewCycle: number;
  name: string;
  title: string | null;
  parent: { type: string; key: string; name: string };
  versions: { draft: number | null; base: number | null; live: number | null };
  author: Person | null;
  contributors: Person[];
  reviewers: ReviewViewReviewer[];
  verdicts: {
    userId: string;
    decision: "approved" | "changes-requested";
    stale: boolean;
    dateCreated: string | null;
    name: string;
  }[];
  comments: ReviewComment[];
  publish: {
    requiresReview: boolean;
    satisfied: boolean;
    unmet: { id: string; name: string }[][];
  };
  divergence: boolean;
  liveNow: {
    version: number | null;
    dateUpdated: string | null;
    publishedBy: Person | null;
    datePublished: string | null;
    defaultValue: string | null;
    environments: { id: string; enabled: boolean; rules: string }[];
    summary: string | null;
  };
  changes: ChangeSet;
  description: string;
  opened: string | null;
  schedule: {
    autoPublishOnApproval: boolean;
    scheduledPublishAt: string | null;
    scheduledPublishLockEdits: boolean;
    scheduledPublishLockOthers: boolean;
    scheduledPublishBypassApproval: boolean;
    scheduledPublishLastError: string | null;
    scheduledPublishGaveUpAt: string | null;
  };
  project: { id: string; name: string } | null;
  owner: { id: string | null; name: string } | null;
  environments: string[];
  // Each asked the way the control's endpoint asks it.
  permissions: {
    canManageAsks: boolean;
    canApprove: boolean;
    canRequestChanges: boolean;
    canComment: boolean;
    canRequestReview: boolean;
    canRecall: boolean;
    canDiscard: boolean;
    canReopen: boolean;
    canEditTitle: boolean;
    canEditDescription: boolean;
    canPublish: boolean;
    canBypassApproval: boolean;
  };
};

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
  WorkSeverity,
} from "shared/validators";
import type { PreviousVerdict, ReviewerState } from "shared/enterprise";

// The back-end controllers build these without shared types.

export type NotificationRow = {
  id: string;
  type: string;
  kind: NotificationKind;
  reason: NotificationReason;
  recipient: NotificationRecipient;
  target: NotificationEntity;
  anchor: ReviewAnchor | null;
  detail: string | null;
  context?: { version: string | null } | null;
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
    suffix?: string;
  } | null;
  body: string | null;
  icon: string;
  url: string | null;
  state: string | null;
  actor: { type: NotificationActor["type"]; id: string; name: string } | null;
};

export type WorkItem = {
  key: string;
  source: string;
  standsFor: NotificationType[];
  inInbox: boolean;
  subject: NotificationEntity;
  recipient: NotificationRecipient;
  since: string;
  dismissedAt: string | null;
  acknowledged: boolean;
  severity: WorkSeverity;
  sentence: NonNullable<NotificationRow["sentence"]>;
  icon: string;
  context: NotificationRow["context"];
  path: string | null;
};

export type WorkResponse = { items: WorkItem[] };

export type NotificationsResponse = {
  notifications: NotificationRow[];
  nextCursor: string | null;
};

export type BadgeResponse = { count: number; capped: boolean };

type NotificationTypeInfo = {
  type: NotificationType;
  category: string;
  kind: NotificationKind;
  defaults: Partial<Record<ChannelId, boolean>>;
};

type SlackState = {
  slack: "linked" | "unlinked" | "not-installed";
  workspaceName?: string;
  slackHandle?: string;
  reason?: "no-slack-user" | "unverified-email" | "lookup-failed";
};

export type NotificationSettingsResponse = {
  typeChannels: TypeChannels[];
  muted: MutedTarget[];
  teamAsks: TeamAskChannels[];
  channelsEnabled: UserChannelsEnabled;
  email: "ready" | "not-configured" | "unverified";
  slack: SlackState;
  channels: { id: ChannelId; available: boolean }[];
  types: NotificationTypeInfo[];
};

export type ReviewViewReviewer = ReviewerRef & {
  name: string;
  state: ReviewerState;
  previousState: PreviousVerdict | null;
  // "ask": a live ask nobody has fulfilled yet.
  kind: "user" | "ask";
  viaTeamId: string | null;
  canApprove: boolean;
  requiredByPolicy: boolean;
  askedById: string | null;
  askAnswered: boolean;
};

export type ReviewEngine = "feature" | "generic";

type Person = { id: string; name: string };

type RuleChange = {
  ruleId: string;
  change: "added" | "removed" | "modified" | "moved";
  environments: string[];
  before: unknown;
  after: unknown;
};

export type ChangeSet = {
  fields: { field: string; before: unknown; after: unknown }[];
  rules: RuleChange[];
  lists: { field: string; added: unknown[]; removed: unknown[] }[];
  ruleOrder: { before: RuleName[]; after: RuleName[] } | null;
};

type RuleName = { id: string; description: string };

export type ReviewComment = {
  id: string;
  author: Person | null;
  text: string;
  dateCreated: string;
  anchor: ReviewAnchor | null;
  decision: "comment" | "approve" | "request-changes";
  resolved: boolean;
  anchorMissing: boolean;
  deleted: boolean;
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
  publish: { requiresReview: boolean; satisfied: boolean };
  divergence: boolean;
  changes: ChangeSet;
  description: string;
  opened: string | null;
  schedule: {
    autoPublishOnApproval: boolean;
    scheduledPublishAt: string | null;
  };
  projectId: string | null;
  permissions: {
    canManageAsks: boolean;
    canApprove: boolean;
    canRequestChanges: boolean;
    canComment: boolean;
    canRequestReview: boolean;
    canRecall: boolean;
    canReopen: boolean;
    canEditTitle: boolean;
    canEditDescription: boolean;
    canPublish: boolean;
    canBypassApproval: boolean;
  };
};

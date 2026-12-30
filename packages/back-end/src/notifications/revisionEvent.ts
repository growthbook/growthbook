import { z } from "zod";
import {
  eventUserPersonId,
  reviewAnchorSchema,
  reviewerRefSchema,
  toEntity,
  type NotificationEntity,
  type ReviewerRef,
} from "shared/validators";
import type { EventInterface } from "shared/types/events/event";
import {
  REVIEW_EVENT_VERBS,
  REVIEW_RESOURCES,
  type ReviewEventVerb,
} from "back-end/src/notifications/define";
import type { RevisionEvent } from "back-end/src/notifications/types";

type Resource = (typeof REVIEW_RESOURCES)[number];

const isResource = (r: string): r is Resource =>
  (REVIEW_RESOURCES as readonly string[]).includes(r);
const isVerb = (v: string): v is ReviewEventVerb =>
  (REVIEW_EVENT_VERBS as readonly string[]).includes(v);

const keyed = z.object({ id: z.string() }).passthrough();
const refs = z.array(reviewerRefSchema).optional();

// Only the fields notifications read. The rest of the payload is not checked:
// a stored event loses empty objects (mongoose minimize), so the full schema
// can fail on an event that is fine to notify about.
const reviewFields = z
  .object({
    id: z.string().optional(),
    version: z.number(),
    authorId: z.string().optional(),
    author: z.object({ id: z.string().optional() }).passthrough().optional(),
    reviewer: z.object({ id: z.string().optional() }).passthrough().optional(),
    contributors: z.array(z.string()).optional(),
    requestedReviewers: refs,
    added: refs,
    removed: refs,
    reRequested: refs,
    fulfilledTeamIds: z.array(z.string()).optional(),
    commentId: z.string().optional(),
    anchor: reviewAnchorSchema.nullable().optional(),
    mentionedUserIds: z.array(z.string()).optional(),
    mentionedTeamIds: z.array(z.string()).optional(),
    reviewComment: z.string().nullable().optional(),
    previousComment: z.string().optional(),
    proposedChanges: z
      .array(z.object({ path: z.string(), value: z.unknown().optional() }))
      .optional()
      .catch(undefined),
    previousDecision: z
      .enum(["approve", "request-changes"])
      .nullable()
      .optional(),
    feature: keyed.optional(),
    savedGroup: keyed.optional(),
    constant: keyed.optional(),
    config: keyed.optional(),
  })
  .passthrough();
type ReviewFields = z.infer<typeof reviewFields>;

const GENERIC_TYPES = {
  savedGroup: "saved-group",
  constant: "constant",
  config: "config",
} as const;

function entityOf(
  resource: Resource,
  d: ReviewFields,
): NotificationEntity | null {
  if (resource === "feature") {
    if (!d.feature) return null;
    return toEntity({
      type: "feature",
      id: d.feature.id,
      ...(d.version >= 1 ? { version: d.version } : {}),
    });
  }
  const ref = d[resource];
  if (!ref) return null;
  return toEntity({
    type: GENERIC_TYPES[resource],
    id: ref.id,
    ...(d.id ? { revisionId: d.id } : {}),
  });
}

function archivesOf({ proposedChanges = [] }: ReviewFields): boolean | null {
  const last = proposedChanges[proposedChanges.length - 1];
  return last && proposedChanges.every((c) => c.path === "/archived")
    ? last.value === true
    : null;
}

function uniqueRefs(list: ReviewerRef[]): ReviewerRef[] {
  const seen = new Set<string>();
  return list.filter((r) => {
    const key = r.type === "user" ? `u:${r.userId}` : `t:${r.teamId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function toRevisionEvent(event: EventInterface): RevisionEvent | null {
  if (!event.version) return null;
  const name = event.data.event;
  const [resource, middle, verb, ...rest] = name.split(".");
  if (rest.length || middle !== "revision") return null;
  if (!isResource(resource) || !isVerb(verb)) return null;
  const parsed = reviewFields.safeParse(event.data.data?.object);
  if (!parsed.success) return null;
  const d = parsed.data;
  const entity = entityOf(resource, d);
  if (!entity) return null;
  const authorId = d.author ? (d.author.id ?? null) : d.authorId || null;
  return {
    id: event.id,
    date: new Date(event.dateCreated),
    name,
    verb,
    actor: event.data.user,
    actorId: eventUserPersonId(event.data.user),
    entity,
    authorId,
    contributorIds: [...new Set(d.contributors ?? [])].filter(
      (id) => id !== authorId,
    ),
    requestedReviewers: uniqueRefs(d.requestedReviewers ?? []),
    added: d.added ?? [],
    removed: d.removed ?? [],
    reRequested: d.reRequested ?? [],
    fulfilledTeamIds: d.fulfilledTeamIds ?? [],
    commentId: d.commentId ?? null,
    anchor: d.anchor ?? null,
    mentioned: uniqueRefs([
      ...(d.mentionedUserIds ?? []).map((userId) => ({
        type: "user" as const,
        userId,
      })),
      ...(d.mentionedTeamIds ?? []).map((teamId) => ({
        type: "team" as const,
        teamId,
      })),
    ]),
    reviewComment: d.reviewComment ?? null,
    previousComment: d.previousComment ?? null,
    archives: verb === "published" ? archivesOf(d) : null,
  };
}

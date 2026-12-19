import type { NotificationInterface } from "shared/validators";
import type { EventInterface } from "shared/types/events/event";
import type { ReviewEventVerb } from "back-end/src/notifications/define";
import type { RevisionEvent } from "back-end/src/notifications/types";

export const ORG = "org_notif";
export const entity = { type: "feature" as const, id: "feat_x", version: 5 };
export const guy = { type: "user" as const, userId: "u_guy" };
export const bryce = { type: "user" as const, userId: "u_bryce" };
export const ana = { type: "user" as const, userId: "u_ana" };
export const priya = { type: "user" as const, userId: "u_priya" };
export const platform = { type: "team" as const, teamId: "team_platform" };

export const dashboardUser = (id: string) => ({
  type: "dashboard" as const,
  id,
  name: id,
  email: `${id}@example.com`,
});

let n = 0;
export const nextEventId = () => `event-${++n}`;

// A revision event as definitions see it, for table tests.
export function ev(
  verb: ReviewEventVerb,
  over: Partial<RevisionEvent> = {},
): RevisionEvent {
  return {
    id: nextEventId(),
    date: new Date(),
    name: `feature.revision.${verb}`,
    verb,
    actor: dashboardUser("u_priya"),
    actorId: "u_priya",
    entity,
    authorId: "u_priya",
    contributorIds: ["u_bryce"],
    requestedReviewers: [guy, platform],
    added: [],
    removed: [],
    reRequested: [],
    fulfilledTeamIds: [],
    commentId: null,
    anchor: null,
    mentioned: [],
    reviewComment: null,
    previousComment: null,
    threadParticipantIds: [],
    ...over,
  };
}

const iso = new Date("2026-10-22T09:00:00Z").toISOString();

// The fields every feature revision payload carries.
export function featurePayload(over: Record<string, unknown> = {}) {
  return {
    version: 5,
    baseVersion: 4,
    status: "pending-review",
    comment: "",
    dateCreated: iso,
    dateUpdated: iso,
    authorId: "u_priya",
    author: dashboardUser("u_priya"),
    requestedReviewers: [guy, platform],
    feature: { id: "feat_x" },
    contributors: [],
    featureId: "feat_x",
    date: iso,
    // Stored events lose empty objects (mongoose minimize).
    rules: { production: [] },
    ...over,
  };
}

// An event as the events collection stores it.
export function storedEvent(
  verb: ReviewEventVerb,
  object: Record<string, unknown>,
  {
    actor = "u_priya",
    id = nextEventId(),
    resource = "feature",
  }: { actor?: string; id?: string; resource?: string } = {},
): EventInterface {
  const name = `${resource}.revision.${verb}`;
  return {
    id,
    version: 1,
    event: name,
    dateCreated: new Date(),
    organizationId: ORG,
    data: {
      event: name,
      object: resource,
      data: { object },
      api_version: "2024-07-31",
      created: Date.now(),
      projects: [],
      tags: [],
      environments: [],
      containsSecrets: false,
      user: dashboardUser(actor),
    },
  } as unknown as EventInterface;
}

export function row(
  over: Partial<NotificationInterface> = {},
): NotificationInterface {
  return {
    id: "ntf_1",
    organization: ORG,
    recipient: guy,
    type: "reviews.requested",
    entity,
    commentId: null,
    eventId: "event-0",
    priority: "important",
    open: true,
    resolvedAt: null,
    readBy: [],
    dateCreated: new Date(),
    dateUpdated: new Date(),
    ...over,
  };
}

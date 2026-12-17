import type { NotificationType } from "shared/validators";

export type NotificationGroup = {
  id: string;
  section: "reviews" | "watched";
  name: string;
  // Where the full name doesn't fit.
  shortName?: string;
  when: string;
  types: NotificationType[];
};

// The kinds of notification a person chooses between, in the settings and when
// filtering the list.
export const NOTIFICATION_GROUPS: NotificationGroup[] = [
  {
    id: "requested",
    section: "reviews",
    name: "Review requested",
    when: "Someone asks you to review",
    types: ["reviews.requested"],
  },
  {
    id: "verdict",
    section: "reviews",
    name: "Approved or changes requested",
    shortName: "Review submitted",
    when: "On a draft you wrote",
    types: ["reviews.verdict", "reviews.retracted"],
  },
  {
    id: "commented",
    section: "reviews",
    name: "Comments",
    when: "On a draft you wrote or review",
    types: ["reviews.commented"],
  },
  {
    id: "mentions",
    section: "reviews",
    name: "Mentions",
    when: "Someone @mentions you",
    types: ["mentions.created"],
  },
  {
    id: "closed",
    section: "reviews",
    name: "Published or discarded",
    when: "A draft you reviewed is closed",
    types: ["reviews.published", "reviews.discarded", "reviews.recalled"],
  },
  {
    id: "rollout",
    section: "watched",
    name: "Published and rollout changes",
    shortName: "Item changes",
    when: "What users get changes, such as values, targeting or traffic",
    types: ["watched.rollout"],
  },
  {
    id: "lifecycle",
    section: "watched",
    name: "Started, stopped, archived or deleted",
    shortName: "Status changes",
    when: "Including experiments that end soon or have run a long time",
    types: ["watched.lifecycle"],
  },
  {
    id: "results",
    section: "watched",
    name: "Experiment results",
    when: "A result is significant, or an experiment is ready for a decision",
    types: ["watched.results"],
  },
  {
    id: "health",
    section: "watched",
    name: "Experiment health",
    when: "A guardrail fails, traffic is uneven, or there’s no data",
    types: ["watched.health"],
  },
  {
    id: "details",
    section: "watched",
    name: "Other edits",
    when: "Details users don’t notice, such as metrics, owner or tags",
    types: ["watched.details"],
  },
];

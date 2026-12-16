import type { NotificationType } from "shared/validators";

export type NotificationGroup = {
  id: string;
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
    name: "Review requested",
    when: "Someone asks you to review",
    types: ["reviews.requested"],
  },
  {
    id: "verdict",
    name: "Approved or changes requested",
    shortName: "Review submitted",
    when: "On a draft you wrote",
    types: ["reviews.verdict", "reviews.retracted"],
  },
  {
    id: "commented",
    name: "Comments",
    when: "On a draft you wrote or review",
    types: ["reviews.commented"],
  },
  {
    id: "mentions",
    name: "Mentions",
    when: "Someone @mentions you",
    types: ["mentions.created"],
  },
  {
    id: "closed",
    name: "Published or discarded",
    when: "A draft you reviewed is closed",
    types: ["reviews.published", "reviews.discarded", "reviews.recalled"],
  },
];

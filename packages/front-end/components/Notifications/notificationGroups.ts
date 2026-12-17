import type { NotificationPriority, NotificationType } from "shared/validators";

export type NotificationGroup = {
  id: string;
  name: string;
  types: NotificationType[];
};

// What the list's Activity filter offers.
export const NOTIFICATION_GROUPS: NotificationGroup[] = [
  {
    id: "requested",
    name: "Review requested",
    types: ["reviews.requested"],
  },
  {
    id: "verdict",
    name: "Review submitted",
    types: ["reviews.verdict", "reviews.retracted"],
  },
  { id: "commented", name: "Comments", types: ["reviews.commented"] },
  { id: "mentions", name: "Mentions", types: ["mentions.created"] },
  {
    id: "closed",
    name: "Published or discarded",
    types: ["reviews.published", "reviews.discarded", "reviews.recalled"],
  },
];

export type NotificationChoice = {
  id: string;
  name: string;
  when: string;
  kinds: { type: NotificationType; priority: NotificationPriority }[];
};

// What a person chooses between in the settings. News of a draft closing is
// important to who drafted it, and normal to its reviewers.
export const NOTIFICATION_CHOICES: NotificationChoice[] = [
  {
    id: "requested",
    name: "Review requested",
    when: "Someone asks you to review",
    kinds: [{ type: "reviews.requested", priority: "important" }],
  },
  {
    id: "verdict",
    name: "Approved or changes requested",
    when: "On a draft you wrote",
    kinds: [
      { type: "reviews.verdict", priority: "important" },
      { type: "reviews.retracted", priority: "important" },
    ],
  },
  {
    id: "mentions",
    name: "Mentions",
    when: "Someone @mentions you",
    kinds: [{ type: "mentions.created", priority: "important" }],
  },
  {
    id: "closed",
    name: "Your draft published or discarded",
    when: "By someone else",
    kinds: [
      { type: "reviews.published", priority: "important" },
      { type: "reviews.discarded", priority: "important" },
    ],
  },
  {
    id: "commented",
    name: "Comments",
    when: "On a draft you wrote or review",
    kinds: [{ type: "reviews.commented", priority: "normal" }],
  },
  {
    id: "reviewed-closed",
    name: "Reviewed draft published or discarded",
    when: "Or taken out of review",
    kinds: [
      { type: "reviews.published", priority: "normal" },
      { type: "reviews.discarded", priority: "normal" },
      { type: "reviews.recalled", priority: "normal" },
    ],
  },
];

// What every revision webhook says about its revision: who, when and its review
// and schedule state. Each entity adds the revision's content.

import { z } from "zod";
import { actorIdField, apiEventUser } from "./event-user";
import { reviewAnchorSchema, reviewerRefSchema } from "./review-requests";
import { revisionScheduleResponseFields } from "./shared";

const dateTime = z.string().meta({ format: "date-time" });

export const revisionWebhookReference = z.object({
  id: z.string().optional().describe("Revision ID"),
  version: z
    .number()
    .int()
    .describe("0 for a revision saved before versions were recorded"),
  baseVersion: z
    .number()
    .int()
    .describe("The live version this revision is based on, or 0 if unknown"),
  status: z.string(),
  title: z.string().optional(),
  comment: z.string().describe("The revision's description"),
  dateCreated: dateTime,
  dateUpdated: dateTime,
  authorId: actorIdField,
  author: apiEventUser.optional(),
  requestedReviewers: z
    .array(reviewerRefSchema)
    .describe("Every member and team asked to review, as it stands now")
    .optional(),
  ...revisionScheduleResponseFields,
});

// Loose like main's: the docs generator can't render the strict JSON Patch
// union, and `passthrough` keeps each operation's `value` and `from`.
export const webhookProposedChanges = z
  .array(z.object({ op: z.string(), path: z.string() }).passthrough())
  .describe("The JSON Patch the draft applies, with each change's value");

export const revisionWebhookReview = {
  reviewer: apiEventUser,
  reviewComment: z.string().nullable(),
};

export const keyedEntityReference = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
});

// Review facts an event adds to its revision payload, by event. Ids only: the
// event's `user` already records who acted, by name.
const mentionFields = {
  mentionedUserIds: z
    .array(z.string())
    .describe("Members the comment @mentions")
    .optional(),
  mentionedTeamIds: z
    .array(z.string())
    .describe("Teams the comment @mentions")
    .optional(),
};
const commentLocation = {
  commentId: z.string().describe("The review comment's ID").optional(),
  anchor: reviewAnchorSchema
    .nullable()
    .describe("Where in the draft the comment points")
    .optional(),
};
const fulfilledTeamIds = z
  .array(z.string())
  .describe("Requested teams the reviewer is on, whose ask this answers")
  .optional();

const reviewerList = (description: string) =>
  z.array(reviewerRefSchema).describe(description);

export const revisionReviewFields = {
  // commented; with `fulfilledTeamIds`, approved and changesRequested.
  comment: { ...commentLocation, ...mentionFields },
  verdict: { ...commentLocation, ...mentionFields, fulfilledTeamIds },
  retracted: {
    previousDecision: z
      .enum(["approve", "request-changes"])
      .nullable()
      .describe("The verdict withdrawn")
      .optional(),
    fulfilledTeamIds,
  },
  reviewersChanged: {
    added: reviewerList("Members and teams newly asked to review"),
    removed: reviewerList("Members and teams no longer asked to review"),
    reRequested: reviewerList(
      "Members and teams who already reviewed, asked to review again",
    ),
  },
  commentEdited: {
    ...commentLocation,
    ...mentionFields,
    previousComment: z.string().describe("The comment's text before the edit"),
    reviewComment: z.string().describe("The comment's new text"),
  },
  commentDeleted: {
    ...commentLocation,
    ...mentionFields,
    reviewComment: z
      .string()
      .describe("The comment's text when it was deleted"),
  },
};

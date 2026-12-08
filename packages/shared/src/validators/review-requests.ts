import { z } from "zod";

// Its own file: features.ts and revisions.ts both need it, and revisions.ts
// imports config.ts, which imports features.ts.
// A member or a team, by id.
export const reviewerRefSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), userId: z.string().min(1) }).strict(),
  z.object({ type: z.literal("team"), teamId: z.string().min(1) }).strict(),
]);
export type ReviewerRef = z.infer<typeof reviewerRefSchema>;

// Ids only: whoever asked is a user id, or null for an API key or the system.
const askFields = {
  requestedByUserId: z.string().nullable(),
  dateRequested: z.date(),
  dateRemoved: z.date().nullable().optional(),
  // When the one asked answered without a verdict: dismissed it, or commented.
  dateAnswered: z.date().nullable().optional(),
};

export const requestedReviewerSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("user"),
      userId: z.string().min(1),
      ...askFields,
    })
    .strict(),
  z
    .object({
      type: z.literal("team"),
      teamId: z.string().min(1),
      ...askFields,
    })
    .strict(),
]);
export type RequestedReviewer = z.infer<typeof requestedReviewerSchema>;

export const reviewRequestFields = {
  requestedReviewers: z.array(requestedReviewerSchema).optional(),
  // Derived from requestedReviewers by withReviewerKeys: "user:<id>" and
  // "team:<id>" for live asks: one indexed $in on both engines.
  reviewerKeys: z.array(z.string()).optional(),
  reviewRequestedAt: z.date().nullable().optional(),
  lastActivityAt: z.date().nullable().optional(),
};

export const reviewerInputSchema = reviewerRefSchema;
export type ReviewerInput = z.infer<typeof reviewerInputSchema>;

// What a comment or notification points at inside a review.
export const reviewAnchorSchema = z.discriminatedUnion("type", [
  // A comment or review-log entry. A reaction is a reply of one emoji.
  z
    .object({
      type: z.literal("comment"),
      id: z.string().min(1),
      reaction: z.literal(true).optional(),
    })
    .strict(),
  // A Feature Flag rule in one environment, or one of its settings.
  z
    .object({
      type: z.literal("rule"),
      env: z.string().min(1),
      ruleId: z.string().min(1),
      field: z.string().min(1).optional(),
    })
    .strict(),
  // A top-level field, e.g. defaultValue.
  z.object({ type: z.literal("field"), field: z.string().min(1) }).strict(),
  // A JSON Pointer into a generic snapshot.
  z.object({ type: z.literal("path"), path: z.string() }).strict(),
]);
export type ReviewAnchor = z.infer<typeof reviewAnchorSchema>;

export const reviewerInputListSchema = z.array(reviewerInputSchema).max(50);

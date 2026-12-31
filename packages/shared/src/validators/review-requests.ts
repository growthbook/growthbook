import { z } from "zod";

// Its own file so features.ts and revisions.ts can both import it without a cycle.
export const reviewerRefSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), userId: z.string().min(1) }).strict(),
  z.object({ type: z.literal("team"), teamId: z.string().min(1) }).strict(),
]);
export type ReviewerRef = z.infer<typeof reviewerRefSchema>;

// A null requester is an API key or the system.
const askFields = {
  requestedByUserId: z.string().nullable(),
  dateRequested: z.date(),
  dateRemoved: z.date().nullable().optional(),
  // Answered without a verdict: dismissed it, or commented.
  dateAnswered: z.date().nullable().optional(),
  answeredByComment: z.boolean().optional(),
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
  // Derived by withReviewerKeys, so both engines can match on one indexed $in.
  reviewerKeys: z.array(z.string()).optional(),
  reviewRequestedAt: z.date().nullable().optional(),
  lastActivityAt: z.date().nullable().optional(),
};

export type ReviewerInput = ReviewerRef;

export const reviewAnchorSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("comment"),
      id: z.string().min(1),
      reaction: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("rule"),
      env: z.string().min(1),
      ruleId: z.string().min(1),
      field: z.string().min(1).optional(),
    })
    .strict(),
  z.object({ type: z.literal("field"), field: z.string().min(1) }).strict(),
  z.object({ type: z.literal("path"), path: z.string() }).strict(),
]);
export type ReviewAnchor = z.infer<typeof reviewAnchorSchema>;

export const reviewerInputListSchema = z.array(reviewerRefSchema).max(50);

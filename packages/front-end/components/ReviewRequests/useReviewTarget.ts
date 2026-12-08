import type { ReviewAnchor } from "shared/validators";
import type { ReviewEngine } from "@/components/Notifications/types";
import { splitFeatureRef } from "./utils";

export type ReviewEndpoints = {
  base: string;
  submitUrl?: string;
  title: { url: string; method: "PUT" | "PATCH"; body: (t: string) => string };
  description: {
    url: string;
    method: "PUT" | "PATCH";
    body: (d: string) => string;
  };
  commentBody: (
    comment: string,
    anchor: ReviewAnchor | null,
    requestChanges: boolean,
  ) => string;
  commentUrl: string;
  // Edit (PUT { comment }) or delete one of your own comments.
  ownCommentUrl: (id: string) => string;
  // Resolve (POST) one of your own change requests.
  resolveUrl: (id: string) => string;
  discard: string;
  // The same request the publish panel's Request Review sends.
  requestReview: { url: string; body: (description: string) => string };
};

export function reviewEndpoints(
  engine: ReviewEngine,
  ref: string,
): ReviewEndpoints {
  if (engine === "feature") {
    const { featureId, version } = splitFeatureRef(ref);
    const base = `/feature/${encodeURIComponent(featureId)}/${version}`;
    return {
      base,
      submitUrl: `${base}/submit-review`,
      title: {
        url: `${base}/title`,
        method: "PUT",
        body: (title) => JSON.stringify({ title }),
      },
      description: {
        url: `${base}/comment`,
        method: "PUT",
        body: (comment) => JSON.stringify({ comment }),
      },
      commentUrl: `${base}/submit-review`,
      commentBody: (comment, anchor, requestChanges) =>
        JSON.stringify({
          comment,
          review: requestChanges ? "Requested Changes" : "Comment",
          ...(anchor ? { anchor } : {}),
        }),
      ownCommentUrl: (id) => `${base}/log/${encodeURIComponent(id)}`,
      resolveUrl: (id) => `${base}/log/${encodeURIComponent(id)}/resolve`,
      discard: `${base}/discard`,
      // The request carries the description; without it, it is cleared.
      requestReview: {
        url: `${base}/request`,
        body: (description) => JSON.stringify({ comment: description }),
      },
    };
  }
  const base = `/revision/${encodeURIComponent(ref)}`;
  return {
    base,
    title: {
      url: `${base}/title`,
      method: "PATCH",
      body: (title) => JSON.stringify({ title }),
    },
    description: {
      url: `${base}/description`,
      method: "PATCH",
      body: (description) => JSON.stringify({ description }),
    },
    commentUrl: `${base}/review`,
    commentBody: (comment, anchor, requestChanges) =>
      JSON.stringify({
        decision: requestChanges ? "request-changes" : "comment",
        comment,
        ...(anchor ? { anchor } : {}),
      }),
    ownCommentUrl: (id) => `${base}/comment/${encodeURIComponent(id)}`,
    resolveUrl: (id) => `${base}/comment/${encodeURIComponent(id)}/resolve`,
    discard: `${base}/close`,
    requestReview: { url: `${base}/submit`, body: () => "{}" },
  };
}

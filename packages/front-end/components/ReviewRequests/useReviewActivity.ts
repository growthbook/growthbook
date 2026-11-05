import {
  eventUserIdentity,
  eventUserLabel,
  type EventUser,
} from "shared/validators";
import type { RevisionLog } from "shared/types/feature-revision";
import type { Revision } from "shared/enterprise";
import useApi from "@/hooks/useApi";
import { useUser } from "@/services/UserContext";
import type { ReviewRequestView } from "@/components/Notifications/types";
import { splitFeatureRef, type ReviewRequestEvent } from "./utils";

function commentOf(value: string): string {
  try {
    const parsed: unknown = JSON.parse(value || "{}");
    if (
      parsed &&
      typeof parsed === "object" &&
      "comment" in parsed &&
      typeof parsed.comment === "string"
    ) {
      return parsed.comment;
    }
  } catch {
    return "";
  }
  return "";
}

// Review requests come from the logs the publish panel already loads (same
// keys, so SWR shares the requests); the review view has verdicts only.
export function useReviewRequests(
  view: ReviewRequestView,
): ReviewRequestEvent[] {
  const { users } = useUser();
  const nameFor = (id: string) => users.get(id)?.name;
  const label = (user: EventUser | undefined) =>
    user ? eventUserLabel(user, { nameFor }) : "";
  const feature = view.engine === "feature" ? splitFeatureRef(view.ref) : null;
  const { data: logData } = useApi<{ log: RevisionLog[] }>(
    feature ? `/feature/${feature.featureId}/${feature.version}/log` : "",
    { shouldRun: () => !!feature },
  );
  const { data: revData } = useApi<{ revision: Revision }>(
    `/revision/${encodeURIComponent(view.ref)}`,
    { shouldRun: () => view.engine === "generic" },
  );
  if (feature) {
    return (logData?.log ?? [])
      .filter((l) => l.action === "Review Requested")
      .map((l, i) => ({
        id: l.id ?? `request-${i}`,
        userId: eventUserIdentity(l.user ?? null),
        name: label(l.user),
        comment: commentOf(l.value),
        date: String(l.timestamp),
      }));
  }
  return (revData?.revision.activityLog ?? [])
    .filter((e) => e.action === "review-requested")
    .map((e) => ({
      id: e.id,
      userId: e.userId ?? null,
      name: label(e.user) || (e.userId ? (nameFor(e.userId) ?? "") : ""),
      comment: "",
      date: String(e.dateCreated),
    }));
}

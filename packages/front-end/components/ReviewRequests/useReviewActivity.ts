import { eventUserLabel, type EventUser } from "shared/validators";
import type { RevisionLog } from "shared/types/feature-revision";
import type { Revision } from "shared/enterprise";
import useApi from "@/hooks/useApi";
import { useUser } from "@/services/UserContext";
import type { ReviewRequestView } from "@/components/Notifications/types";
import { revisionTimelineLogs } from "@/components/Revision/revisionTimelineLogs";
import { useRefetchOnChange } from "./useRefetchOnChange";
import {
  NO_HISTORY,
  reviewHistory,
  reviewStamp,
  splitFeatureRef,
  type ReviewHistory,
} from "./utils";

// The request's lifecycle, from the logs the publish panel already loads
// (same keys, so SWR shares the requests); the review view has verdicts only.
export function useReviewHistory(view: ReviewRequestView): ReviewHistory {
  const { users } = useUser();
  const nameFor = (id: string) => users.get(id)?.name;
  const label = (user: EventUser) =>
    user ? eventUserLabel(user, { nameFor }) : "";
  const feature = view.engine === "feature" ? splitFeatureRef(view.ref) : null;
  const { data: logData, mutate: mutateLog } = useApi<{ log: RevisionLog[] }>(
    feature ? `/feature/${feature.featureId}/${feature.version}/log` : "",
    { shouldRun: () => !!feature },
  );
  const { data: revData, mutate: mutateRevision } = useApi<{
    revision: Revision;
  }>(`/revision/${encodeURIComponent(view.ref)}`, {
    shouldRun: () => view.engine === "generic",
  });
  useRefetchOnChange(reviewStamp(view), () =>
    feature ? mutateLog() : mutateRevision(),
  );
  if (feature) {
    return logData ? reviewHistory(logData.log, label) : NO_HISTORY;
  }
  if (!revData) return NO_HISTORY;
  const logs = revisionTimelineLogs(revData.revision, (id) => {
    const u = users.get(id);
    return { name: u?.name, email: u?.email };
  });
  return reviewHistory(logs, label);
}

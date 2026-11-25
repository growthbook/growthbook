import { useEffect, useRef } from "react";
import { useRouter } from "next/router";
import type { Revision } from "shared/enterprise";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import type { SavedGroupInterface } from "shared/types/saved-group";
import type { ConstantInterface } from "shared/types/constant";
import type { ConfigInterface } from "shared/types/config";
import type {
  MinimalFeatureRevisionInterface,
  RampScheduleInterface,
} from "shared/validators";
import useApi from "@/hooks/useApi";
import type { RevisionDiffConfig } from "@/components/Revision/useRevisionDiff";
import { useAuth } from "@/services/auth";
import LoadingSpinner from "@/components/LoadingSpinner";
import ReviewAndPublish from "@/components/Reviews/Feature/ReviewAndPublish";
import ReviewAndPublishTab from "@/components/Revision/ReviewAndPublishTab";
import { REVISION_SAVED_GROUP_DIFF_CONFIG } from "@/components/Revision/RevisionDiffConfig";
import {
  REVISION_CONFIG_DIFF_CONFIG,
  REVISION_CONSTANT_DIFF_CONFIG,
} from "@/components/Constants/ConstantDiffRenders";
import type { ReviewRequestView } from "@/components/Notifications/types";
import type { ReviewTodoSummary } from "@/components/Reviews/ApprovalStatusBand";
import Callout from "@/ui/Callout";
import { reviewHref, reviewStamp, splitFeatureRef } from "./utils";

// The section keeps its own copy of the draft. Refetch it when the request
// changes elsewhere on the page (the menu, the Review popover).
function useRefetchOnChange(stamp: string, refetch: () => unknown) {
  const seen = useRef(stamp);
  useEffect(() => {
    if (seen.current === stamp) return;
    seen.current = stamp;
    void refetch();
  }, [stamp, refetch]);
}

type FeaturePageResponse = {
  feature: FeatureInterface | null;
  revisionList: MinimalFeatureRevisionInterface[];
  revisions: FeatureRevisionInterface[];
  experiments: ExperimentInterfaceStringDates[];
  rampSchedules: RampScheduleInterface[];
};

function FeaturePublish({
  view,
  refreshView,
  reviewTodo,
}: {
  view: ReviewRequestView;
  refreshView: () => Promise<void>;
  reviewTodo: ReviewTodoSummary;
}) {
  const router = useRouter();
  const { featureId, version } = splitFeatureRef(view.ref);
  const { data, error, mutate } = useApi<FeaturePageResponse>(
    `/feature/${encodeURIComponent(featureId)}?v=${version}`,
  );
  useRefetchOnChange(reviewStamp(view), mutate);
  if (error) return <Callout status="error">{error.message}</Callout>;
  if (!data) return <LoadingSpinner />;
  if (!data.feature) return null;
  const refresh = async () => {
    await Promise.all([mutate(), refreshView()]);
  };
  return (
    <ReviewAndPublish
      actionsOnly
      reviewTodo={reviewTodo}
      feature={data.feature}
      revisions={data.revisions}
      revisionList={data.revisionList ?? []}
      version={version}
      setVersion={(v) => {
        const href = reviewHref({ type: "feature", key: featureId }, v);
        if (v !== version && href) void router.push(href);
      }}
      experiments={data.experiments}
      rampSchedules={data.rampSchedules}
      mutate={() => void refresh()}
      onPublish={() => void refresh()}
    />
  );
}

type EntitySource<T> = {
  path: string;
  pick: (data: Record<string, unknown>) => T | undefined;
  diffConfig: RevisionDiffConfig<T>;
  noun: string;
};

function GenericPublish<T>({
  view,
  entity,
  refreshView,
  reviewTodo,
  publishBlockedReason,
}: {
  view: ReviewRequestView;
  entity: EntitySource<T>;
  refreshView: () => Promise<void>;
  reviewTodo: ReviewTodoSummary;
  publishBlockedReason?: string;
}) {
  const { apiCall } = useAuth();
  const { data: rev, mutate: mutateRevision } = useApi<{
    revision: Revision;
  }>(`/revision/${encodeURIComponent(view.ref)}`);
  const revision = rev?.revision;
  const { data: list, mutate: mutateList } = useApi<{
    revisions: Revision[];
  }>(
    revision
      ? `/revision/entity/${revision.target.type}/${encodeURIComponent(revision.target.id)}`
      : "",
    { shouldRun: () => !!revision },
  );
  const { data: current, mutate: mutateEntity } = useApi<
    Record<string, unknown>
  >(entity.path, {
    shouldRun: () => !!view.parent?.key,
  });
  const currentState = current ? entity.pick(current) : undefined;
  const refetch = () =>
    Promise.all([mutateRevision(), mutateList(), mutateEntity()]);
  useRefetchOnChange(reviewStamp(view), refetch);
  if (!revision || !list || !currentState) return <LoadingSpinner />;

  const refresh = async () => {
    await Promise.all([refetch(), refreshView()]);
  };
  const p = view.permissions;
  return (
    <ReviewAndPublishTab<T>
      actionsOnly
      reviewTodo={reviewTodo}
      revision={revision}
      allRevisions={list.revisions}
      currentState={currentState}
      diffConfig={entity.diffConfig}
      entityName={view.parent?.name || view.name}
      entityNoun={entity.noun}
      requiresApproval={view.publish.requiresReview}
      canEditEntity={p.canManageAsks}
      canManageDraftsEntity={p.canManageAsks}
      canCommentOnEntity={p.canComment}
      canReviewEntity={p.canReview}
      canPublishEntity={p.canPublish}
      canPublishEntityCoarse={p.canPublish}
      holdsLandingDestination={p.canPublish}
      canBypassApproval={p.canBypassApproval}
      publishBlockedReason={publishBlockedReason}
      selectRevision={() => undefined}
      onPublish={async (id) => {
        await apiCall(`/revision/${id}/merge`, { method: "POST" });
        await refresh();
      }}
      onDiscard={async (id) => {
        await apiCall(`/revision/${id}/close`, { method: "POST" });
        await refresh();
      }}
      onReopen={async (id) => {
        await apiCall(`/revision/${id}/reopen`, { method: "POST" });
        await refresh();
      }}
      mutate={refresh}
    />
  );
}

export default function ReviewPublishPanel({
  view,
  refreshView,
  reviewTodo,
  publishBlockedReason,
}: {
  view: ReviewRequestView;
  refreshView: () => Promise<void>;
  reviewTodo: ReviewTodoSummary;
  publishBlockedReason?: string;
}) {
  if (view.engine === "feature") {
    return (
      <FeaturePublish
        view={view}
        refreshView={refreshView}
        reviewTodo={reviewTodo}
      />
    );
  }
  if (!view.parent) return null;
  const key = encodeURIComponent(view.parent.key);
  switch (view.parent.type) {
    case "saved-group":
      return (
        <GenericPublish<SavedGroupInterface>
          view={view}
          refreshView={refreshView}
          reviewTodo={reviewTodo}
          publishBlockedReason={publishBlockedReason}
          entity={{
            path: `/saved-groups/${key}`,
            pick: (d) => d.savedGroup as SavedGroupInterface | undefined,
            diffConfig: REVISION_SAVED_GROUP_DIFF_CONFIG,
            noun: "Saved Group",
          }}
        />
      );
    case "constant":
      return (
        <GenericPublish<ConstantInterface>
          view={view}
          refreshView={refreshView}
          reviewTodo={reviewTodo}
          publishBlockedReason={publishBlockedReason}
          entity={{
            path: `/constants/${key}`,
            pick: (d) => d.constant as ConstantInterface | undefined,
            diffConfig: REVISION_CONSTANT_DIFF_CONFIG,
            noun: "Constant",
          }}
        />
      );
    case "config":
      return (
        <GenericPublish<ConfigInterface>
          view={view}
          refreshView={refreshView}
          reviewTodo={reviewTodo}
          publishBlockedReason={publishBlockedReason}
          entity={{
            path: `/configs/${key}/resolved`,
            pick: (d) => d.config as ConfigInterface | undefined,
            diffConfig: REVISION_CONFIG_DIFF_CONFIG,
            noun: "Config",
          }}
        />
      );
    default:
      return null;
  }
}

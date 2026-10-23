import { useSWRConfig } from "swr";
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
import Callout from "@/ui/Callout";
import { splitFeatureRef } from "./utils";

type FeaturePageResponse = {
  feature: FeatureInterface | null;
  revisionList: MinimalFeatureRevisionInterface[];
  revisions: FeatureRevisionInterface[];
  experiments: ExperimentInterfaceStringDates[];
  rampSchedules: RampScheduleInterface[];
};

// Published views refresh the bell too: the asks it counts settle on publish.
function useRefreshAll(refreshView: () => Promise<void>) {
  const { mutate } = useSWRConfig();
  const { orgId } = useAuth();
  return async () => {
    await Promise.all([
      refreshView(),
      mutate(`${orgId}::/notifications/badge`),
      mutate(`${orgId}::/notifications`),
    ]);
  };
}

function FeaturePublish({
  view,
  refreshView,
}: {
  view: ReviewRequestView;
  refreshView: () => Promise<void>;
}) {
  const router = useRouter();
  const { featureId, version } = splitFeatureRef(view.ref);
  const { data, error, mutate } = useApi<FeaturePageResponse>(
    `/feature/${encodeURIComponent(featureId)}?v=${version}`,
  );
  const refreshAll = useRefreshAll(refreshView);
  if (error) return <Callout status="error">{error.message}</Callout>;
  if (!data) return <LoadingSpinner />;
  if (!data.feature) return null;
  const refresh = async () => {
    await Promise.all([mutate(), refreshAll()]);
  };
  return (
    <ReviewAndPublish
      actionsOnly
      feature={data.feature}
      revisions={data.revisions}
      revisionList={data.revisionList ?? []}
      version={version}
      setVersion={(v) => {
        if (v === version) return;
        void router.push(
          `/reviews/feature/${encodeURIComponent(featureId)}/${v}`,
        );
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
}: {
  view: ReviewRequestView;
  entity: EntitySource<T>;
  refreshView: () => Promise<void>;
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
  const refreshAll = useRefreshAll(refreshView);
  const currentState = current ? entity.pick(current) : undefined;
  if (!revision || !list || !currentState) return <LoadingSpinner />;

  const refresh = async () => {
    await Promise.all([
      mutateRevision(),
      mutateList(),
      mutateEntity(),
      refreshAll(),
    ]);
  };
  const p = view.permissions;
  return (
    <ReviewAndPublishTab<T>
      actionsOnly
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
}: {
  view: ReviewRequestView;
  refreshView: () => Promise<void>;
}) {
  if (view.engine === "feature") {
    return <FeaturePublish view={view} refreshView={refreshView} />;
  }
  if (!view.parent) return null;
  const key = encodeURIComponent(view.parent.key);
  switch (view.parent.type) {
    case "saved-group":
      return (
        <GenericPublish<SavedGroupInterface>
          view={view}
          refreshView={refreshView}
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

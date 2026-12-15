import type { ReactNode } from "react";
import { useRouter } from "next/router";
import type { Revision } from "shared/enterprise";
import { NO_ENVIRONMENT_BINDING, revisionPanelAtoms } from "shared/permissions";
import { configPublishEnvironments } from "shared/util";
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
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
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
import { useRefetchOnChange } from "./useRefetchOnChange";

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
  bypassAsked,
  publishPlaceholder,
  dateOnly,
  leadingAction,
}: {
  view: ReviewRequestView;
  refreshView: () => Promise<void>;
  reviewTodo: ReviewTodoSummary;
  bypassAsked: number;
  publishPlaceholder: boolean;
  dateOnly?: boolean;
  leadingAction?: ReactNode;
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
      bypassAsked={bypassAsked}
      publishPlaceholder={publishPlaceholder}
      dateOnly={dateOnly}
      leadingAction={leadingAction}
      description={view.description}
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
      serverRights={{
        ...view.permissions,
        // A draft that needs approval sends its date with the request for
        // review; every other arm saves at once.
        canArmDraft:
          !view.publish.requiresReview || view.permissions.canRequestReview,
      }}
    />
  );
}

type ProjectScoped = { project?: string; projects?: string[] };

type EntitySource<T> = {
  path: string;
  pick: (data: Record<string, unknown>) => T | undefined;
  diffConfig: RevisionDiffConfig<T>;
  noun: string;
  // The environments the entity's own publish atom is scoped to.
  publishScope?: (entity: T) => string[];
};

function GenericPublish<T extends ProjectScoped>({
  view,
  entity,
  refreshView,
  reviewTodo,
  publishBlockedReason,
  bypassAsked,
  publishPlaceholder,
}: {
  view: ReviewRequestView;
  entity: EntitySource<T>;
  refreshView: () => Promise<void>;
  reviewTodo: ReviewTodoSummary;
  publishBlockedReason?: string;
  bypassAsked: number;
  publishPlaceholder: boolean;
}) {
  const { apiCall } = useAuth();
  const permissionsUtil = usePermissionsUtil();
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
  const atoms = revisionPanelAtoms(
    permissionsUtil,
    revision.target.type,
    currentState,
    entity.publishScope?.(currentState) ?? NO_ENVIRONMENT_BINDING,
  );
  return (
    <ReviewAndPublishTab<T>
      actionsOnly
      reviewTodo={reviewTodo}
      bypassAsked={bypassAsked}
      publishPlaceholder={publishPlaceholder}
      revision={revision}
      allRevisions={list.revisions}
      currentState={currentState}
      diffConfig={entity.diffConfig}
      entityName={view.parent?.name || view.name}
      entityNoun={entity.noun}
      requiresApproval={view.publish.requiresReview}
      canEditEntity={atoms.draft}
      canManageDraftsEntity={atoms.draft}
      canRevertEntity={atoms.revert}
      canDeleteEntity={atoms.delete}
      // The publish endpoint's own answer for this change already demands
      // delete authority to archive and covers a pure revert.
      canLandArchiveEntity={p.canPublish}
      canLandRevertEntity={p.canPublish}
      holdsLandingDestination={p.canPublish}
      canCommentOnEntity={p.canComment}
      canReviewEntity={p.canRequestChanges}
      canPublishEntity={p.canPublish}
      canPublishEntityCoarse={atoms.cancelSchedule}
      canBypassApproval={p.canBypassApproval}
      serverRights={p}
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
  bypassAsked = 0,
  publishPlaceholder = true,
  dateOnly,
  leadingAction,
}: {
  view: ReviewRequestView;
  refreshView: () => Promise<void>;
  reviewTodo: ReviewTodoSummary;
  publishBlockedReason?: string;
  bypassAsked?: number;
  // Ends the list in a disabled Publish until it can publish; off where the
  // viewer's own next step is a review instead.
  publishPlaceholder?: boolean;
  // Feature Flags only, for now.
  dateOnly?: boolean;
  leadingAction?: ReactNode;
}) {
  if (view.engine === "feature") {
    return (
      <FeaturePublish
        view={view}
        refreshView={refreshView}
        reviewTodo={reviewTodo}
        bypassAsked={bypassAsked}
        publishPlaceholder={publishPlaceholder}
        dateOnly={dateOnly}
        leadingAction={leadingAction}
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
          bypassAsked={bypassAsked}
          publishPlaceholder={publishPlaceholder}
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
          bypassAsked={bypassAsked}
          publishPlaceholder={publishPlaceholder}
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
          bypassAsked={bypassAsked}
          publishPlaceholder={publishPlaceholder}
          publishBlockedReason={publishBlockedReason}
          entity={{
            path: `/configs/${key}/resolved`,
            pick: (d) => d.config as ConfigInterface | undefined,
            diffConfig: REVISION_CONFIG_DIFF_CONFIG,
            noun: "Config",
            publishScope: configPublishEnvironments,
          }}
        />
      );
    default:
      return null;
  }
}

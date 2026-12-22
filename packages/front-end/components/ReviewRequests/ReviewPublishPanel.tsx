import { useRouter } from "next/router";
import type { Revision } from "shared/enterprise";
import { NO_ENVIRONMENT_BINDING, revisionPanelAtoms } from "shared/permissions";
import { configPublishEnvironments } from "shared/util";
import type { SavedGroupInterface } from "shared/types/saved-group";
import type { ConstantInterface } from "shared/types/constant";
import type { ConfigInterface } from "shared/types/config";
import type { WebhookInterface } from "shared/types/webhook";
import type { SDKConnectionRevisionSnapshot } from "shared/validators";
import { useMemo } from "react";
import useSDKConnections from "@/hooks/useSDKConnections";
import { REVISION_SDK_CONNECTION_DIFF_CONFIG } from "@/components/Features/SDKConnections/SDKConnectionDiffRenders";
import { sdkConnectionSnapshot } from "@/components/Features/SDKConnections/sdkConnectionSnapshot";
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
import { reviewHref, reviewStamp } from "./utils";
import { useReviewFeature } from "./useReviewFeature";
import { useRefetchOnChange } from "./useRefetchOnChange";

function FeaturePublish({
  view,
  refreshView,
  reviewTodo,
  publishPlaceholder,
  dateOnly,
}: {
  view: ReviewRequestView;
  refreshView: () => Promise<unknown>;
  reviewTodo: ReviewTodoSummary;
  publishPlaceholder: boolean;
  dateOnly?: boolean;
}) {
  const router = useRouter();
  const { featureId, version, data, error, mutate } = useReviewFeature(view);
  useRefetchOnChange(reviewStamp(view), mutate);
  if (!data) {
    return error ? (
      <Callout status="error">{error.message}</Callout>
    ) : (
      <LoadingSpinner />
    );
  }
  if (!data.feature) return null;
  const refresh = async () => {
    await Promise.all([mutate(), refreshView()]);
  };
  return (
    <ReviewAndPublish
      reviewTodo={reviewTodo}
      publishPlaceholder={publishPlaceholder}
      dateOnly={dateOnly}
      description={view.description}
      feature={data.feature}
      revisions={data.revisions}
      revisionList={data.revisionList ?? []}
      version={version}
      setVersion={(v) => {
        const href = reviewHref({ type: "feature", key: featureId }, v);
        if (v !== version && href) void router.push(href);
      }}
      experiments={data.experiments ?? []}
      rampSchedules={data.rampSchedules}
      mutate={() => void refresh()}
      onPublish={() => void refresh()}
      serverRights={{
        canBypassApproval: view.permissions.canBypassApproval,
        requiresReview: view.publish.requiresReview,
      }}
    />
  );
}

type ProjectScoped = { project?: string; projects?: string[] };

// Live, from one request or as the entity's own page assembles it.
type Live<T> = {
  state: T | undefined;
  // What its permissions are asked of, where that isn't the state itself.
  scoped?: ProjectScoped;
  error?: Error;
  mutate: () => Promise<unknown>;
};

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
  publishPlaceholder,
  live,
}: {
  view: ReviewRequestView;
  entity: EntitySource<T>;
  live?: Live<T>;
  refreshView: () => Promise<unknown>;
  reviewTodo: ReviewTodoSummary;
  publishBlockedReason?: string;
  publishPlaceholder: boolean;
}) {
  const { apiCall } = useAuth();
  const permissionsUtil = usePermissionsUtil();
  const {
    data: rev,
    error: revisionError,
    mutate: mutateRevision,
  } = useApi<{
    revision: Revision;
  }>(`/revision/${encodeURIComponent(view.ref)}`);
  const revision = rev?.revision;
  const {
    data: list,
    error: listError,
    mutate: mutateList,
  } = useApi<{
    revisions: Revision[];
  }>(
    revision
      ? `/revision/entity/${revision.target.type}/${encodeURIComponent(revision.target.id)}`
      : "",
    { shouldRun: () => !!revision },
  );
  const fetched = useApi<Record<string, unknown>>(entity.path, {
    shouldRun: () => !live,
  });
  const currentState =
    live?.state ?? (fetched.data ? entity.pick(fetched.data) : undefined);
  const entityError = live ? live.error : fetched.error;
  const mutateEntity = live ? live.mutate : fetched.mutate;
  const refetch = () =>
    Promise.all([mutateRevision(), mutateList(), mutateEntity()]);
  useRefetchOnChange(reviewStamp(view), refetch);
  if (!revision || !list || !currentState) {
    const error = revisionError ?? listError ?? entityError;
    return error ? (
      <Callout status="error">{error.message}</Callout>
    ) : (
      <LoadingSpinner />
    );
  }

  const refresh = async () => {
    await Promise.all([refetch(), refreshView()]);
  };
  const p = view.permissions;
  const atoms = revisionPanelAtoms(
    permissionsUtil,
    revision.target.type,
    live?.scoped ?? currentState,
    entity.publishScope?.(currentState) ?? NO_ENVIRONMENT_BINDING,
  );
  return (
    <ReviewAndPublishTab<T>
      reviewTodo={reviewTodo}
      publishPlaceholder={publishPlaceholder}
      revision={revision}
      allRevisions={list.revisions}
      currentState={currentState}
      diffConfig={entity.diffConfig}
      entityName={view.parent.name || view.name}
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
      canReviewEntity={p.canRequestChanges}
      canPublishEntity={p.canPublish}
      canPublishEntityCoarse={atoms.cancelSchedule}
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

// Its permissions are asked of the connection, not of this.
type SdkConnectionState = SDKConnectionRevisionSnapshot & ProjectScoped;

// Its live state joins the connection with its webhooks, as its own page does.
function SdkConnectionPublish(
  props: Omit<
    Parameters<typeof GenericPublish<SdkConnectionState>>[0],
    "entity" | "live"
  >,
) {
  const id = props.view.parent.key;
  const connections = useSDKConnections({ includeArchived: true });
  const webhooks = useApi<{ webhooks?: WebhookInterface[] }>(
    `/sdk-connections/${encodeURIComponent(id)}/webhooks`,
  );
  const connection = connections.data?.connections.find((c) => c.id === id);
  const state = useMemo(
    () =>
      connection && webhooks.data
        ? sdkConnectionSnapshot(connection, webhooks.data.webhooks ?? [])
        : undefined,
    [connection, webhooks.data],
  );
  return (
    <GenericPublish<SdkConnectionState>
      {...props}
      entity={SDK_CONNECTION_SOURCE}
      live={{
        state,
        scoped: connection,
        error:
          connections.error ??
          webhooks.error ??
          (connections.data && !connection
            ? new Error("This SDK Connection no longer exists")
            : undefined),
        mutate: () => Promise.all([connections.mutate(), webhooks.mutate()]),
      }}
    />
  );
}

const SDK_CONNECTION_SOURCE: EntitySource<SdkConnectionState> = {
  path: "",
  pick: () => undefined,
  diffConfig: REVISION_SDK_CONNECTION_DIFF_CONFIG,
  noun: "SDK Connection",
  publishScope: (s) => [s.sdkConnection.environment],
};

export default function ReviewPublishPanel({
  view,
  refreshView,
  reviewTodo,
  publishBlockedReason,
  publishPlaceholder = true,
  dateOnly,
}: {
  view: ReviewRequestView;
  refreshView: () => Promise<unknown>;
  reviewTodo: ReviewTodoSummary;
  publishBlockedReason?: string;
  // Ends the list in a disabled Publish until it can publish; off where the
  // viewer's own next step is a review instead.
  publishPlaceholder?: boolean;
  // Feature Flags only, for now.
  dateOnly?: boolean;
}) {
  const panel = { view, refreshView, reviewTodo, publishPlaceholder };
  if (view.engine === "feature") {
    return <FeaturePublish {...panel} dateOnly={dateOnly} />;
  }
  const key = encodeURIComponent(view.parent.key);
  switch (view.parent.type) {
    case "saved-group":
      return (
        <GenericPublish<SavedGroupInterface>
          {...panel}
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
          {...panel}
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
          {...panel}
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
    case "sdk-connection":
      return (
        <SdkConnectionPublish
          {...panel}
          publishBlockedReason={publishBlockedReason}
        />
      );
    default:
      return null;
  }
}

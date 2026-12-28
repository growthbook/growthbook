import { useFeatureIsOn } from "@growthbook/growthbook-react";
import { AppFeatures } from "shared/types/app-features";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiArrowCounterClockwise, PiMinusSquare } from "react-icons/pi";
import { useRouter } from "next/router";
import {
  DashboardInterface,
  DashboardBlockInterface,
  DashboardBlockInterfaceOrData,
  DashboardAnnotationInput,
  DashboardVersionInterface,
  DASHBOARD_REVISION_FIELDS,
  applyTopLevelPatchOps,
  blockLabel,
  diffDashboardContent,
  getLiveRevision,
} from "shared/enterprise";
import { isActiveDraftStatus } from "shared/validators";
import pick from "lodash/pick";
import { withErrorBoundary } from "@sentry/nextjs";
import { useAgentPanel } from "@/components/Agent/AgentPanelContext";
import useApi from "@/hooks/useApi";
import LoadingOverlay from "@/components/LoadingOverlay";
import DashboardEditor from "@/enterprise/components/Dashboards/DashboardEditor";
import { applyGridLayout } from "@/enterprise/components/Dashboards/DashboardEditor/DashboardCanvas";
import DashboardWorkspace from "@/enterprise/components/Dashboards/DashboardWorkspace";
import { useAuth } from "@/services/auth";
import DashboardSnapshotProvider from "@/enterprise/components/Dashboards/DashboardSnapshotProvider";
import PageHead from "@/components/Layout/PageHead";
import { useUser } from "@/services/UserContext";
import Callout from "@/ui/Callout";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import UpgradeModal from "@/components/Settings/UpgradeModal";
import PremiumCallout from "@/ui/PremiumCallout";
import { REVISION_DASHBOARD_DIFF_CONFIG } from "@/enterprise/components/Dashboards/DashboardRevisionDiff";
import { useEntityRevision } from "@/hooks/useEntityRevision";
import RevisionDropdown from "@/components/Revision/RevisionDropdown";
import {
  DetailsPageTabs,
  ReviewTabCount,
} from "@/components/Layout/DetailsPageHeader";
import { TabsTrigger } from "@/ui/Tabs";
import { draftLandedState } from "@/components/Revision/revisionUtils";
import RevisionStatusBar from "@/components/Revision/RevisionStatusBar";
import ReviewAndPublishTab from "@/components/Revision/ReviewAndPublishTab";
import CompareRevisionsModal from "@/components/Revision/CompareRevisionsModal";
import ConfirmDialog from "@/ui/ConfirmDialog";
import Button from "@/ui/Button";
import Text from "@/ui/Text";
import Switch from "@/ui/Switch";
import styles from "@/enterprise/components/Dashboards/DashboardBuilder.module.scss";
import {
  DOCKED_PANEL_WIDTH,
  useDockedPanels,
} from "@/enterprise/components/AIChat/AssistantRail";
import {
  DashboardBlockActionsProvider,
  SaveDashboardAnnotations,
} from "@/enterprise/components/Dashboards/DashboardAnnotations";

import { useAISettings } from "@/hooks/useOrgSettings";
import DashboardBuilderView from "@/enterprise/components/Dashboards/DashboardBuilderView";
import DashboardBlockEditPanel, {
  useStagedBlock,
  withSavedBlock,
  withStagedBlock,
} from "@/enterprise/components/Dashboards/DashboardBlockEditPanel";

function SingleDashboardPage() {
  const router = useRouter();
  const { did } = router.query;
  const dashboardId = typeof did === "string" ? did : "";
  const { data, isLoading, error, mutate } = useApi<{
    dashboard: DashboardInterface;
  }>(`/dashboards/${dashboardId}`, {
    shouldRun: () => router.isReady && Boolean(dashboardId),
  });
  const dashboard = data?.dashboard;
  const [isEditing, setIsEditing] = useState(false);
  const [initialEditBlockIndex, setInitialEditBlockIndex] = useState<
    number | null
  >(null);
  const {
    staged,
    setStaged,
    opened,
    refused,
    open: openSettings,
    close: closeSettings,
  } = useStagedBlock();
  const { hasCommercialFeature, userId } = useUser();
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);
  const { apiCall } = useAuth();
  const permissionsUtil = usePermissionsUtil();

  const canUpdateDashboards = permissionsUtil.canCreateAnalyses(
    dashboard?.projects,
  );
  const isOwner = !!dashboard?.userId && userId === dashboard.userId;
  const isAdmin = permissionsUtil.canSuperDeleteReport();
  const canManage = isOwner || isAdmin;
  const canEdit =
    canManage || (dashboard?.editLevel === "published" && canUpdateDashboards);

  const builderOn = useFeatureIsOn<AppFeatures>("new-dashboard-builder");
  // Editors change their own draft, a revision of the dashboard.
  const versioned = builderOn && !!dashboard && !dashboard.isDraft;
  const {
    data: draftData,
    error: draftError,
    mutate: mutateDraft,
  } = useApi<{
    draft: DashboardVersionInterface | null;
  }>(`/dashboards/${dashboardId}/draft`, {
    shouldRun: () => versioned && canEdit,
  });
  const {
    selectedApprovalFlow: selectedRevision,
    allApprovalFlows: allRevisions,
    selectFlow,
    handlePublish,
    handleDiscard,
    handleReopen,
    mutateApprovalFlows: mutateRevisions,
  } = useEntityRevision({
    entityType: "dashboard",
    entityId: versioned ? dashboardId : undefined,
    entityMutate: () => void Promise.all([mutate(), mutateDraft()]),
    entity: dashboard,
    // The viewer's own draft is published as the page last read it; one changed since is refused.
    publish: (id) =>
      id === draftData?.draft?.id
        ? apiCall(`/dashboards/${dashboardId}/draft/publish`, {
            method: "POST",
            body: JSON.stringify({ dateUpdated: draftData.draft.dateUpdated }),
          }).catch(async (e) => {
            // A refused publish reloads the draft, so the next try is of what it holds now.
            await mutateDraft();
            throw e;
          })
        : apiCall(`/revision/${id}/merge`, { method: "POST" }),
  });
  // The draft the page edits is cached apart from the revision list these two refresh.
  const discardRevision = async (id: string) => {
    await handleDiscard(id);
    await mutateDraft();
  };
  const reopenRevision = async (id: string) => {
    await handleReopen(id);
    await mutateDraft();
  };
  const draft = draftData?.draft ?? null;
  const hasDraft = !!draft;
  const draftSeen = useRef<Date | undefined>(undefined);
  // Counts draft changes that did not come from this page's own block saves.
  const draftChanges = useRef(0);
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  // The draft's blocks as the last save or load left them, ahead of the render.
  const draftBlocks = useRef<DashboardBlockInterface[] | undefined>(undefined);
  // The same for its annotations; a draft with none still replaces the published ones.
  const draftAnnotations = useRef<DashboardInterface["annotations"]>(undefined);
  useEffect(() => {
    if (String(draft?.dateUpdated) === String(draftSeen.current)) return;
    draftSeen.current = draft?.dateUpdated;
    draftBlocks.current = draft?.content.blocks;
    draftAnnotations.current = draft
      ? (draft.content.annotations ?? [])
      : undefined;
    draftChanges.current++;
    // The draft is one of the revisions the dropdown and the review tab read.
    void mutateRevisions();
  }, [draft, mutateRevisions]);
  // The revision picked in the dropdown: the viewer's own draft can be edited, any other is read-only.
  const preview = useMemo(
    () =>
      selectedRevision &&
      !(
        selectedRevision.authorId === userId &&
        isActiveDraftStatus(selectedRevision.status)
      )
        ? {
            version: selectedRevision.version ?? 1,
            content: pick(
              // An open draft shows what publishing it would make, as its author sees it.
              isActiveDraftStatus(selectedRevision.status) && dashboard
                ? draftLandedState(selectedRevision, dashboard)
                : applyTopLevelPatchOps(
                    selectedRevision.target.snapshot as DashboardInterface,
                    selectedRevision.target.proposedChanges,
                  ),
              DASHBOARD_REVISION_FIELDS,
            ),
          }
        : null,
    [selectedRevision, userId, dashboard],
  );
  const showDraft = !!draft && !!selectedRevision && !preview;
  const selectedId = selectedRevision?.id;
  // Moves the view to the viewer's draft; one just made is not in the list until it reloads.
  const viewDraft = useCallback(
    async (
      d: Pick<DashboardVersionInterface, "id" | "version"> | null | undefined,
    ) => {
      if (!d) return;
      // Reloaded even when it is already selected: the review tab reads the list, and a save just changed it.
      const loaded = await mutateRevisions();
      if (selectedId === d.id) return;
      const revision = loaded?.revisions.find((r) => r.id === d.id);
      if (revision) selectFlow(revision);
    },
    [mutateRevisions, selectFlow, selectedId],
  );
  const [actionError, setActionError] = useState<string | null>(null);
  // The page tab is the URL hash, as on every revisioned page; the review tab reads what follows a comma.
  const review =
    versioned &&
    new URL(router.asPath, "http://x").hash.replace(/^#/, "").split(",")[0] ===
      "review";
  const setTab = (tab: string) =>
    void router
      .replace(
        { pathname: router.pathname, query: router.query, hash: tab },
        undefined,
        { shallow: true },
      )
      // A later URL change supersedes this one and carries the hash; that is no error.
      .catch(() => undefined);
  const [comparing, setComparing] = useState(false);
  // The version awaiting confirmation: restoring replaces the draft's content.
  const [restoreVersion, setRestoreVersion] = useState<number | null>(null);
  const [showChanges, setShowChanges] = useState(true);
  const { aiEnabled } = useAISettings();
  const globalAssistant = useAgentPanel();
  const {
    docked: assistantCanDock,
    closeForPage: closeAssistant,
    dashboardWrites,
  } = globalAssistant;
  // With the builder on and AI available, every edit goes through the assistant.
  const aiEditsOnly =
    builderOn && aiEnabled && hasCommercialFeature("ai-suggestions");
  // Blocks hand questions to the AI Assistant, which edits this dashboard's draft.
  const assistantAvailable =
    // A never-published dashboard has the builder's own assistant.
    aiEditsOnly &&
    canEdit &&
    globalAssistant.available &&
    !!dashboard &&
    !dashboard.isDraft &&
    !isEditing;
  // The docked AI Assistant takes the edge a block's settings dock at; they return when it closes.
  const assistantDocked = assistantCanDock && globalAssistant.open;
  const blockPanelOpen = !!staged && !isEditing && !assistantDocked;
  const docked = useDockedPanels(
    assistantDocked ? 0 : DOCKED_PANEL_WIDTH * +!!staged,
  );
  // An edit the AI Assistant just made is in the viewer's draft, so the draft is what the page shows next.
  const writesSeen = useRef(dashboardWrites);
  useEffect(() => {
    if (writesSeen.current === dashboardWrites) return;
    writesSeen.current = dashboardWrites;
    // Without the builder its writes go live, and the view stays where it is.
    if (builderOn) void mutateDraft().then((res) => viewDraft(res?.draft));
  }, [dashboardWrites, builderOn, mutateDraft, viewDraft]);
  const shown = useMemo(() => {
    if (!dashboard) return dashboard;
    if (preview) {
      // A version from before a setting existed must not show today's value for it.
      return {
        ...dashboard,
        globalControls: undefined,
        comparison: undefined,
        grid: undefined,
        annotations: undefined,
        ...preview.content,
      };
    }
    // Same for the draft: a setting it dropped must not show the published value.
    return draft && (showDraft || isEditing)
      ? {
          ...dashboard,
          globalControls: undefined,
          comparison: undefined,
          grid: undefined,
          annotations: undefined,
          ...draft.content,
        }
      : dashboard;
  }, [dashboard, draft, showDraft, isEditing, preview]);

  const [blocks, setBlocks] = useState<
    DashboardBlockInterfaceOrData<DashboardBlockInterface>[]
  >([]);
  const [globalControls, setGlobalControls] =
    useState<DashboardInterface["globalControls"]>();
  const [dashboardComparison, setDashboardComparison] =
    useState<DashboardInterface["comparison"]>();
  useEffect(() => {
    setBlocks(shown?.blocks ?? []);
    setGlobalControls(shown?.globalControls);
    setDashboardComparison(shown?.comparison);
  }, [shown]);

  const enterEditModeForBlock = useCallback(
    (blockIndex: number) => {
      // The editor opens on the draft, where the same block may sit at another position.
      const block = blocks[blockIndex];
      const id = block && "id" in block ? block.id : null;
      const inDraft = draft?.content.blocks.findIndex((b) => b.id === id) ?? -1;
      if (builderOn) {
        // Edited in place, on the draft; a block the draft dropped has nothing to edit.
        const target = draft ? draft.content.blocks[inDraft] : block;
        if (!target) return;
        // Its settings dock where the AI Assistant is.
        if (assistantCanDock) closeAssistant();
        void viewDraft(draft);
        openSettings(target);
        return;
      }
      setInitialEditBlockIndex(
        draft ? (inDraft === -1 ? null : inDraft) : blockIndex,
      );
      setIsEditing(true);
    },
    [
      blocks,
      draft,
      builderOn,
      viewDraft,
      assistantCanDock,
      closeAssistant,
      openSettings,
    ],
  );

  const submitDashboard = useCallback(
    async ({
      method,
      dashboardId,
      data,
    }: {
      method: "PUT" | "POST";
      dashboardId?: string;
      data: {
        title?: DashboardInterface["title"];
        editLevel?: DashboardInterface["editLevel"];
        enableAutoUpdates?: DashboardInterface["enableAutoUpdates"];
        blocks?: DashboardBlockInterfaceOrData<DashboardBlockInterface>[];
        userId?: string;
        globalControls?: DashboardInterface["globalControls"];
        comparison?: DashboardInterface["comparison"];
        // Built inside the queued save, from the annotations the saves ahead of it left.
        annotations?: (
          draft: DashboardInterface["annotations"],
        ) => DashboardAnnotationInput[];
      };
    }) => {
      // An unknown draft could be overwritten by a live save.
      if (draftError) {
        throw new Error("Could not load the draft. Reload the page.");
      }
      if (method === "PUT" && dashboardId && (builderOn || hasDraft)) {
        // Content goes to the draft; who can see and edit it is not versioned.
        const content = {
          title: data.title,
          blocks: data.blocks,
          globalControls: data.globalControls,
          annotations: data.annotations,
          // Undefined drops out of the body and reads as "leave alone".
          ...("comparison" in data
            ? { comparison: data.comparison ?? { enabled: false } }
            : {}),
        };
        const access = {
          editLevel: data.editLevel,
          enableAutoUpdates: data.enableAutoUpdates,
          userId: data.userId,
        };
        const has = (o: object) =>
          Object.values(o).some((v) => v !== undefined);
        // Blocks and annotations are saved as whole lists, taken from one reading of the draft.
        const lists = !!content.blocks || !!content.annotations;
        if (has(content)) {
          // A draft not read yet is unknown too: lists saved now would replace it unseen.
          if (lists && versioned && canEdit && draftData === undefined) {
            throw new Error("The draft is still loading. Try again shortly.");
          }
          // The draft these blocks were taken from, before any wait in the queue; null when there was none.
          const taken = {
            date:
              draftSeen.current ??
              (draftData?.draft === null ? null : undefined),
            at: draftChanges.current,
          };
          // One at a time, each from the draft the last one left.
          const save = saveQueue.current.then(async () => {
            const res = await apiCall<{ draft: DashboardVersionInterface }>(
              `/dashboards/${dashboardId}/draft`,
              {
                method: "PUT",
                body: JSON.stringify({
                  ...content,
                  annotations: content.annotations?.(draftAnnotations.current),
                  // Whole-list saves say which draft they started from; one edited since is refused.
                  // Follows this page's earlier saves, but not a change these lists never saw.
                  ...(lists
                    ? {
                        dateUpdated:
                          draftChanges.current === taken.at
                            ? (draftSeen.current ?? taken.date)
                            : taken.date,
                      }
                    : {}),
                }),
              },
            );
            // This page's own saves, settings included, move it, so a queued block save follows them.
            draftSeen.current = res.draft.dateUpdated;
            draftBlocks.current = res.draft.content.blocks;
            draftAnnotations.current = res.draft.content.annotations ?? [];
            return res;
          });
          // A refused save reloads the draft, so the next try starts from what it holds now.
          saveQueue.current = save
            .catch(() => mutateDraft())
            .catch(() => undefined);
          const res = await save;
          await mutateDraft({ draft: res.draft }, { revalidate: false });
          void viewDraft(res.draft);
        }
        if (has(access)) {
          const res = await apiCall<{ dashboard: DashboardInterface }>(
            `/dashboards/${dashboardId}`,
            { method: "PUT", body: JSON.stringify(access) },
          );
          await mutate({ dashboard: res.dashboard }, { revalidate: false });
          // A draft behind the dashboard is dated by it, and this write just moved that date.
          await mutateDraft();
        }
        return { dashboardId };
      }
      const res = (await apiCall(
        `/dashboards/${method === "PUT" ? dashboardId : ""}`,
        {
          method,
          body: JSON.stringify(
            method === "PUT"
              ? {
                  blocks: data.blocks,
                  title: data.title,
                  editLevel: data.editLevel,
                  enableAutoUpdates: data.enableAutoUpdates,
                  userId: data.userId,
                  globalControls: data.globalControls,
                  // Undefined drops out of the body and reads as "leave alone",
                  // so "off" must be explicit. Keyed on presence, not value.
                  ...("comparison" in data
                    ? { comparison: data.comparison ?? { enabled: false } }
                    : {}),
                }
              : data,
          ),
        },
      )) as { status: number; dashboard: DashboardInterface };
      if (res.status === 200) {
        await mutate(
          { dashboard: res.dashboard },
          {
            revalidate: false,
          },
        );
        return { dashboardId: res.dashboard.id };
      } else {
        throw new Error("Failed to save dashboard");
      }
    },
    [
      apiCall,
      mutate,
      mutateDraft,
      builderOn,
      hasDraft,
      draftError,
      draftData,
      viewDraft,
      versioned,
      canEdit,
    ],
  );

  const memoizedSetBlock = useCallback(
    (i: number, block: (typeof blocks)[number]) => {
      if (!dashboard) return;
      setActionError(null);
      // The block being edited keeps its changes in the panel until Save & Close.
      if (
        blockPanelOpen &&
        staged &&
        "id" in block &&
        "id" in staged &&
        block.id === staged.id
      ) {
        setStaged(block);
        return;
      }
      const newBlocks = [...blocks.slice(0, i), block, ...blocks.slice(i + 1)];
      setBlocks(newBlocks);
      // On screen are the published blocks: saving them would replace the draft's.
      if (draft && !showDraft && !isEditing) return;
      // New results alone are no edit: they go live and never start a draft.
      if (
        !draft &&
        !diffDashboardContent(
          { ...dashboard, blocks: dashboard.blocks },
          { ...dashboard, blocks: newBlocks as DashboardBlockInterface[] },
        ).length
      ) {
        apiCall<{ dashboard: DashboardInterface }>(
          `/dashboards/${dashboard.id}`,
          { method: "PUT", body: JSON.stringify({ blocks: newBlocks }) },
        )
          .then((res) =>
            mutate({ dashboard: res.dashboard }, { revalidate: false }),
          )
          .catch((e) => setActionError(e.message));
        return;
      }
      submitDashboard({
        method: "PUT",
        dashboardId: dashboard.id,
        data: {
          blocks: newBlocks,
        },
      }).catch((e) => setActionError(e.message));
    },
    [
      blocks,
      submitDashboard,
      dashboard,
      draft,
      showDraft,
      isEditing,
      apiCall,
      mutate,
      staged,
      setStaged,
      blockPanelOpen,
    ],
  );

  if (!hasCommercialFeature("product-analytics-dashboards")) {
    return (
      <PremiumCallout
        id="product-analytics-single-dashboard"
        dismissible={false}
        commercialFeature="product-analytics-dashboards"
      >
        Use of Product Analytics Dashboards requires a paid plan
      </PremiumCallout>
    );
  }

  if (isLoading) {
    return <LoadingOverlay />;
  }

  if (error) {
    return <Callout status="error">An error occurred: {error.message}</Callout>;
  }

  if (!dashboard) {
    router.replace("/404");
    return null;
  }

  // Never published: only its owner can load it, and it is still being built.
  if (dashboard.isDraft) {
    return (
      <DashboardBuilderView
        key={dashboard.id}
        dashboard={dashboard}
        mutate={mutate}
      />
    );
  }

  const viewingDraft = !!draft && (showDraft || isEditing);
  const changes = draft ? diffDashboardContent(dashboard, draft.content) : [];
  const revert = async (target: { blockId?: string; setting?: string }) => {
    setActionError(null);
    await apiCall(`/dashboards/${dashboard.id}/draft/revert`, {
      method: "POST",
      body: JSON.stringify(target),
    });
    await mutateDraft();
  };
  // Takes a block out of the draft, which then lists it with Restore block.
  const removeBlock = async (blockIndex: number) => {
    const block = blocks[blockIndex];
    if (!block || !("id" in block)) return;
    setActionError(null);
    // After any save still queued, so it cannot put the block back.
    await saveQueue.current;
    await apiCall(`/dashboards/${dashboard.id}/draft/ops`, {
      method: "POST",
      body: JSON.stringify({ op: "remove-block", blockId: block.id }),
    });
    void viewDraft((await mutateDraft())?.draft);
  };
  // Onto the draft's annotations: on screen may be the published ones.
  const saveAnnotations: SaveDashboardAnnotations = (edit) =>
    submitDashboard({
      method: "PUT",
      dashboardId: dashboard.id,
      data: {
        annotations: (draft) => edit(draft ?? dashboard.annotations ?? []),
      },
    });
  const liveRevision = getLiveRevision(allRevisions) ?? null;
  const published = liveRevision?.version ?? 1;
  // Blocks the draft dropped, listed where they can be put back.
  const removed = changes.flatMap((c) => {
    const block =
      c.type === "block-removed"
        ? dashboard.blocks.find((b) => b.id === c.blockId)
        : undefined;
    return block ? [block] : [];
  });
  const selectorFor = (type: string) =>
    changes
      .flatMap((c) =>
        c.blockId && c.type === type
          ? [`[data-block-id="${CSS.escape(c.blockId)}"]`]
          : [],
      )
      .join(",");
  const restore = async (version: number) => {
    await apiCall(`/dashboards/${dashboard.id}/draft/restore`, {
      method: "POST",
      body: JSON.stringify({ version }),
    });
    setRestoreVersion(null);
    setTab("overview");
    void viewDraft((await mutateDraft())?.draft);
  };

  const publishedSavedQueryIds =
    builderOn || hasDraft
      ? [
          ...dashboard.blocks,
          // What each published revision started from, so an earlier version's queries are copied too.
          ...allRevisions.flatMap((r) =>
            r.status === "merged"
              ? (r.target.snapshot as DashboardInterface).blocks
              : [],
          ),
          ...(shown ?? dashboard).blocks,
        ].flatMap((b) =>
          "savedQueryId" in b && b.savedQueryId ? [b.savedQueryId] : [],
        )
      : undefined;
  // The tabs, revision picker and status bar every revisioned page shares.
  const revisionTabs = versioned ? (
    <Box mt="4">
      <DetailsPageTabs
        value={review ? "review" : "overview"}
        onValueChange={setTab}
        triggers={
          <>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="review">
              Review &amp; Publish
              <ReviewTabCount statuses={allRevisions.map((r) => r.status)} />
            </TabsTrigger>
          </>
        }
        revisionPicker={
          <RevisionDropdown
            entityId={dashboard.id}
            allRevisions={allRevisions}
            selectedRevisionId={selectedRevision?.id ?? null}
            onSelectRevision={selectFlow}
            context="header"
          />
        }
        statusBar={
          <RevisionStatusBar<DashboardInterface>
            selectedRevision={selectedRevision}
            liveRevision={liveRevision}
            allRevisions={allRevisions}
            liveSnapshot={dashboard}
            diffConfig={REVISION_DASHBOARD_DIFF_CONFIG}
            entityNoun="dashboard"
            requiresApproval={false}
            canDiscard={canEdit || selectedRevision?.authorId === userId}
            onSelectRevision={selectFlow}
            onReviewPublish={() => setTab("review")}
            onPublish={canEdit ? handlePublish : null}
            onDiscard={discardRevision}
            serving={["Viewers still see", "Viewers see"]}
            extra={
              showDraft && !review && changes.length > 0 ? (
                <Switch
                  label="Show changes"
                  size="sm"
                  value={showChanges}
                  onChange={setShowChanges}
                />
              ) : null
            }
          />
        }
      />
    </Box>
  ) : undefined;

  return (
    <div
      className={`container-fluid pagecontents ${
        blockPanelOpen && !docked ? styles.withHistory : ""
      }`}
    >
      <PageHead
        breadcrumb={[
          {
            display: "Product Analytics",
            href: "/product-analytics/dashboards",
          },
          { display: (shown ?? dashboard).title },
        ]}
      />
      {restoreVersion !== null ? (
        <ConfirmDialog
          title={`Restore Version ${restoreVersion}`}
          content={`${
            changes.length > 0
              ? "This replaces the draft's unpublished changes with this version's content."
              : "This copies this version's content into the draft."
          } Nothing changes for viewers until the draft is published.`}
          yesText="Restore to draft"
          onConfirm={async () => {
            await restore(restoreVersion);
            setRestoreVersion(null);
          }}
          onCancel={() => setRestoreVersion(null)}
        />
      ) : null}
      {comparing ? (
        <CompareRevisionsModal<DashboardInterface>
          liveEntity={dashboard}
          entityId={dashboard.id}
          diffConfig={REVISION_DASHBOARD_DIFF_CONFIG}
          currentRevisionId={selectedRevision?.id ?? null}
          allRevisions={allRevisions}
          onClose={() => setComparing(false)}
          requiresApproval={false}
        />
      ) : null}
      {draftError && canEdit ? (
        <Callout status="error" mb="3">
          Could not load the draft. Reload the page before editing.
        </Callout>
      ) : null}
      {viewingDraft && !isEditing && !preview && showChanges ? (
        // Marks what the draft changed: a colored left edge and a badge on each block, in the corner or beside the block's menu, with its buttons moved clear.
        <style>
          {(["block-added", "block-edited"] as const)
            .map((type) => {
              const blocks = selectorFor(type);
              if (!blocks) return "";
              const [color, label] =
                type === "block-added"
                  ? ["green", "New in draft"]
                  : ["blue", "Edited"];
              const each = (suffix: string) =>
                blocks
                  .split(",")
                  .map((b) => b + suffix)
                  .join(",");
              return `${each("::after")}{content:"";position:absolute;inset:0;z-index:1;border-left:3px solid var(--${color}-9);border-radius:var(--radius-3);pointer-events:none}${each("::before")}{content:"${label}";position:absolute;top:var(--space-3);right:var(--space-${aiEditsOnly ? 4 : 7});z-index:2;padding:0 var(--space-2);border-radius:var(--radius-1);background:var(--${color}-3);color:var(--${color}-11);font-size:var(--font-size-1);font-weight:500;line-height:var(--line-height-3);pointer-events:none}${each(" [data-block-actions]")}{margin-right:calc(${label.length / 2} * var(--font-size-1) + var(--space-${aiEditsOnly ? 5 : 6}))}`;
            })
            .join("")}
        </style>
      ) : null}
      {showUpgradeModal && (
        <UpgradeModal
          close={() => setShowUpgradeModal(false)}
          source="product-analytics-single-dashboard"
          commercialFeature="product-analytics-dashboards"
        />
      )}
      {actionError ? (
        <Callout status="error" mb="3">
          {actionError}
        </Callout>
      ) : null}
      <DashboardBlockActionsProvider
        annotations={builderOn ? (shown ?? dashboard).annotations : undefined}
        saveAnnotations={
          versioned && canEdit && !preview ? saveAnnotations : undefined
        }
        assistant={
          assistantAvailable
            ? {
                name: "the AI Assistant",
                open: globalAssistant.openPanel,
                // Plain text: the AI Assistant shows a message as written, and finds the block by its id.
                send: (block, text) =>
                  globalAssistant.sendFromPage(
                    `About the block "${block.title}" (${block.id}): ${text}`,
                  ),
              }
            : null
        }
      >
        <DashboardSnapshotProvider
          dashboard={shown ?? dashboard}
          mutateDefinitions={() => Promise.all([mutate(), mutateDraft()])}
          version={preview?.version}
        >
          {isEditing && dashboard ? (
            <DashboardWorkspace
              experiment={null}
              dashboard={shown ?? dashboard}
              publishedSavedQueryIds={publishedSavedQueryIds}
              submitDashboard={({ method, dashboardId, data }) =>
                submitDashboard({ method, dashboardId, data })
              }
              mutate={mutate}
              savedNote={
                builderOn || hasDraft
                  ? `Edits save to a draft · Viewers still see v${published}`
                  : undefined
              }
              close={() => {
                setIsEditing(false);
                setInitialEditBlockIndex(null);
              }}
              isTabActive={true}
              initialEditBlockIndex={initialEditBlockIndex}
              onConsumeInitialEditBlockIndex={() =>
                setInitialEditBlockIndex(null)
              }
            />
          ) : (
            <DashboardEditor
              isTabActive
              belowHeader={revisionTabs}
              body={
                review ? (
                  <ReviewAndPublishTab<DashboardInterface>
                    revision={selectedRevision ?? liveRevision}
                    allRevisions={allRevisions}
                    currentState={dashboard}
                    diffConfig={REVISION_DASHBOARD_DIFF_CONFIG}
                    entityName={dashboard.title}
                    entityNoun="dashboard"
                    requiresApproval={false}
                    schedulable={false}
                    canEditEntity={canEdit}
                    canCommentOnEntity={permissionsUtil.canAddComment(
                      dashboard.projects ?? [],
                    )}
                    canBypassApproval={canEdit}
                    selectRevision={selectFlow}
                    onPublish={handlePublish}
                    onDiscard={discardRevision}
                    onReopen={reopenRevision}
                    // Restoring copies a published revision into the viewer's draft.
                    onRevert={
                      canEdit
                        ? (r) => setRestoreVersion(r.version ?? null)
                        : undefined
                    }
                    onCompareRevisions={() => setComparing(true)}
                    mutate={async () => {
                      await Promise.all([
                        mutateRevisions(),
                        mutate(),
                        mutateDraft(),
                      ]);
                    }}
                  />
                ) : undefined
              }
              aiEditsOnly={aiEditsOnly}
              id={dashboard.id}
              initialEditLevel={dashboard.editLevel}
              ownerId={dashboard.userId}
              initialShareLevel={dashboard.shareLevel}
              dashboardOwnerId={dashboard.userId}
              isGeneralDashboard={true}
              isEditing={false}
              title={(shown ?? dashboard).title}
              blocks={withStagedBlock(
                blocks,
                blockPanelOpen ? staged : null,
                opened,
              )}
              // A filter change saves to the draft, so the bar reads the draft's blocks.
              globalControlBlocks={
                draft && !preview ? draft.content.blocks : undefined
              }
              globalControls={globalControls}
              enableAutoUpdates={dashboard.enableAutoUpdates}
              setBlock={canEdit && !preview ? memoizedSetBlock : undefined}
              projects={dashboard.projects ? dashboard.projects : []}
              mutate={mutate}
              updateSchedule={dashboard.updateSchedule || undefined}
              nextUpdate={dashboard.nextUpdate}
              dashboardLastUpdated={dashboard.lastUpdated}
              // Only where the blocks on screen are the ones a save would change, once the draft request has settled.
              arrange={
                builderOn &&
                canEdit &&
                !preview &&
                (draft
                  ? showDraft
                  : dashboard.isDraft || !!(draftData || draftError))
                  ? (layout) => {
                      const next = applyGridLayout(blocks, layout);
                      if (!next) return;
                      setBlocks(next);
                      // After any save still queued, onto the blocks it left, so settings saved meanwhile are kept.
                      saveQueue.current
                        .then(() => {
                          const latest = draftBlocks.current
                            ? applyGridLayout(draftBlocks.current, layout)
                            : next;
                          if (!latest) return;
                          return submitDashboard({
                            method: "PUT",
                            dashboardId: dashboard.id,
                            data: { blocks: latest },
                          });
                        })
                        .catch((e) => setActionError(e.message));
                    }
                  : undefined
              }
              setIsEditing={
                preview
                  ? undefined
                  : (editing) => {
                      // The full editor takes over: a block left open would save over its edits.
                      closeSettings();
                      setIsEditing(editing);
                    }
              }
              enterEditModeForBlock={
                preview ? undefined : enterEditModeForBlock
              }
              removeBlock={preview ? undefined : removeBlock}
              onGlobalControlsChange={
                preview
                  ? undefined
                  : async (globalControls, controlBlocks) => {
                      setGlobalControls(globalControls);
                      if (controlBlocks) {
                        setBlocks(controlBlocks);
                      }
                      await submitDashboard({
                        method: "PUT",
                        dashboardId: dashboard.id,
                        data: {
                          globalControls,
                          // The draft enrolls its own blocks; these are the published ones.
                          ...(controlBlocks && !builderOn && !hasDraft
                            ? { blocks: controlBlocks }
                            : {}),
                        },
                      });
                    }
              }
              controlsSaveRunsCharts={builderOn || hasDraft}
              onRename={
                builderOn || hasDraft
                  ? async (title) => {
                      await submitDashboard({
                        method: "PUT",
                        dashboardId: dashboard.id,
                        data: { title },
                      });
                    }
                  : undefined
              }
              dashboardComparison={dashboardComparison}
              onDashboardComparisonChange={
                preview
                  ? undefined
                  : async (comparison) => {
                      // Turning compare off has to persist `{ enabled: false }` rather
                      // than `undefined`: the PUT body drops undefined keys, which the
                      // model reads as "leave this field alone". `resolveBlockComparison`
                      // treats a disabled comparison and an absent one identically.
                      const next = comparison ?? { enabled: false };
                      setDashboardComparison(next);
                      await submitDashboard({
                        method: "PUT",
                        dashboardId: dashboard.id,
                        data: { comparison: next },
                      });
                    }
              }
            />
          )}
          {staged && blockPanelOpen ? (
            <DashboardBlockEditPanel
              key={"id" in staged ? staged.id : undefined}
              dashboardId={dashboard.id}
              projects={dashboard.projects ?? []}
              globalControls={globalControls}
              publishedSavedQueryIds={publishedSavedQueryIds}
              block={staged}
              setBlock={setStaged}
              close={closeSettings}
              refused={refused}
              save={async (block) => {
                // After any save still queued, so a move made meanwhile is kept.
                await saveQueue.current;
                await submitDashboard({
                  method: "PUT",
                  dashboardId: dashboard.id,
                  // Onto the draft's blocks: on screen may be the published ones or a preview.
                  data: {
                    blocks: withSavedBlock(
                      draftBlocks.current ?? dashboard.blocks,
                      block,
                      opened,
                    ),
                  },
                });
                closeSettings();
              }}
              docked={docked}
              beside={0}
            />
          ) : null}
        </DashboardSnapshotProvider>
        {viewingDraft &&
        !isEditing &&
        !review &&
        !preview &&
        showChanges &&
        removed.length ? (
          <Flex direction="column" gap="3" mt="3">
            {removed.map((block) => (
              <Flex
                key={block.id}
                align="center"
                gap="3"
                px="4"
                py="3"
                className={styles.removedRow}
              >
                <PiMinusSquare className={styles.removed} />
                <Flex flexGrow="1" minWidth="0" align="center" gap="2">
                  <Text color="text-low">
                    <s>{blockLabel(block)}</s>
                  </Text>
                  <Text size="sm" color="text-low">
                    · removed in draft
                  </Text>
                </Flex>
                {canEdit ? (
                  <Button
                    variant="outline"
                    size="sm"
                    icon={<PiArrowCounterClockwise />}
                    aria-label={`Restore block: ${blockLabel(block)}`}
                    setError={setActionError}
                    onClick={() => revert({ blockId: block.id })}
                  >
                    Restore block
                  </Button>
                ) : null}
              </Flex>
            ))}
          </Flex>
        ) : null}
      </DashboardBlockActionsProvider>
    </div>
  );
}

export default withErrorBoundary(SingleDashboardPage, {
  fallback: <Callout status="error">Failed to load dashboard</Callout>,
});

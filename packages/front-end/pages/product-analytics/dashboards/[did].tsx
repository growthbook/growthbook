import clsx from "clsx";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import { AppFeatures } from "shared/types/app-features";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Flex, IconButton } from "@radix-ui/themes";
import {
  PiArrowCounterClockwise,
  PiCaretDown,
  PiCheckCircle,
  PiMinusSquare,
  PiX,
  PiCloudArrowUp,
  PiSparkle,
  PiPencilSimpleLine,
  PiClockCounterClockwise,
  PiEye,
} from "react-icons/pi";
import { date } from "shared/dates";
import { useRouter } from "next/router";
import {
  DashboardInterface,
  DashboardBlockInterface,
  DashboardBlockInterfaceOrData,
  DashboardVersionInterface,
  blockLabel,
  diffDashboardContent,
} from "shared/enterprise";
import { withErrorBoundary } from "@sentry/nextjs";
import {
  useAgentPanel,
  usePageAssistant,
} from "@/components/Agent/AgentPanelContext";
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
import {
  ChangeIcon,
  DashboardPublishDialog,
  changeCount,
  changeSummary,
} from "@/enterprise/components/Dashboards/DashboardDraftChanges";
import ConfirmDialog from "@/ui/ConfirmDialog";
import Badge from "@/ui/Badge";
import Heading from "@/ui/Heading";
import Button from "@/ui/Button";
import Text from "@/ui/Text";
import Checkbox from "@/ui/Checkbox";
import styles from "@/enterprise/components/Dashboards/DashboardBuilder.module.scss";
import railStyles from "@/enterprise/components/AIChat/AssistantRail.module.scss";
import {
  DOCKED_PANEL_WIDTH,
  useDockedPanels,
} from "@/enterprise/components/AIChat/AssistantRail";
import { DashboardCommentsProvider } from "@/enterprise/components/Dashboards/DashboardComments";
import DashboardAssistantRail from "@/enterprise/components/Dashboards/DashboardAssistantRail";

import { useAISettings } from "@/hooks/useOrgSettings";
import DashboardBuilderView from "@/enterprise/components/Dashboards/DashboardBuilderView";
import DashboardBlockEditPanel, {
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
  // The block open in the edit panel, with its unsaved changes.
  const [staged, setStaged] =
    useState<DashboardBlockInterfaceOrData<DashboardBlockInterface> | null>(
      null,
    );
  const { hasCommercialFeature, userId, getUserDisplay } = useUser();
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
  // Editors change a shared draft; with the flag off, only a dashboard versioned while it was on can have one.
  const versioned = builderOn || !!dashboard?.publishedVersion;
  const {
    data: draftData,
    error: draftError,
    mutate: mutateDraft,
  } = useApi<{
    draft: DashboardVersionInterface | null;
  }>(`/dashboards/${dashboardId}/draft`, {
    shouldRun: () => versioned && !!dashboard && !dashboard.isDraft && canEdit,
  });
  const draft = draftData?.draft ?? null;
  const hasDraft = !!draft;
  const draftSeen = useRef<Date | undefined>(undefined);
  // Counts draft changes that did not come from this page's own block saves.
  const draftChanges = useRef(0);
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  // The draft's blocks as the last save or load left them, ahead of the render.
  const draftBlocks = useRef<DashboardBlockInterface[] | undefined>(undefined);
  useEffect(() => {
    if (String(draft?.dateUpdated) === String(draftSeen.current)) return;
    draftSeen.current = draft?.dateUpdated;
    draftBlocks.current = draft?.content.blocks;
    draftChanges.current++;
  }, [draft]);
  // Save to Dashboard lands on the draft, where the chart it just added is.
  const [draftChosen, setShowDraft] = useState<boolean | null>(null);
  const showDraft = draftChosen ?? router.query.view === "draft";
  const [actionError, setActionError] = useState<string | null>(null);
  const [draftModal, setDraftModal] = useState<"publish" | "discard" | null>(
    null,
  );
  const [note, setNote] = useState("");
  // The version awaiting confirmation: restoring replaces the draft's content.
  const [restoreVersion, setRestoreVersion] = useState<number | null>(null);
  const [showChanges, setShowChanges] = useState(true);
  // Restoring writes to the draft, which needs the builder unless one already exists.
  const canRestore = canEdit && (builderOn || hasDraft);
  const { aiEnabled } = useAISettings();
  // Ask AI opens from its button beside Edit.
  const [railOpen, setRailOpen] = useState(false);
  // A change approved in Ask AI while viewing, made in edit mode once its tab has loaded.
  const [aiConfirm, setAiConfirm] = useState<string | null>(null);
  const [aiStartedEdit, setAiStartedEdit] = useState(false);
  // Questions and comments handed to the assistant, sent in order, one reply at a time.
  const [aiMessages, setAiMessages] = useState<string[]>([]);
  const [historyChosen, setHistoryOpen] = useState(false);
  const globalAssistant = useAgentPanel();
  const canDock = globalAssistant.docked;
  const pillRef = useRef<HTMLButtonElement>(null);
  // An earlier version shown read-only.
  const [preview, setPreview] = useState<DashboardVersionInterface | null>(
    null,
  );
  const canUseAssistant =
    builderOn && canEdit && aiEnabled && hasCommercialFeature("ai-suggestions");
  // With the builder on and AI available, every edit goes through the assistant.
  const aiEditsOnly =
    builderOn && aiEnabled && hasCommercialFeature("ai-suggestions");
  const assistantAvailable =
    // A never-published dashboard has the builder's own assistant.
    canUseAssistant && !!dashboard && !dashboard.isDraft && !isEditing;
  // Without this dashboard's assistant, the docked site-wide one takes the same edge: History gives way.
  const historyOpen =
    historyChosen &&
    (assistantAvailable || !(globalAssistant.docked && globalAssistant.open));
  // Undocked, the side panels share one spot: History or a block being edited takes it.
  const assistantOpen =
    assistantAvailable && railOpen && (canDock || !(historyOpen || staged));
  // The header's AI Assistant button opens this dashboard's assistant.
  // Undocked, opening the assistant takes the spot from History.
  const setAssistantOpen = useCallback(
    (open: boolean) => {
      setRailOpen(open);
      if (open && !canDock) setHistoryOpen(false);
    },
    [canDock],
  );
  usePageAssistant(
    assistantAvailable,
    assistantOpen,
    setAssistantOpen,
    // Ask AI has its own button in the header, so the top bar shows none.
    null,
  );
  // Version History docks at the window's edge; the assistant, when open, sits to its left and makes room for both.
  const docked = useDockedPanels(
    assistantOpen ? 0 : DOCKED_PANEL_WIDTH * (+historyOpen + +!!staged),
  );
  // A message still queued when the assistant closes must not go out on a later open.
  if (!assistantOpen && aiMessages.length) setAiMessages([]);
  const {
    data: versionsData,
    error: versionsError,
    mutate: mutateVersions,
  } = useApi<{
    versions: DashboardVersionInterface[];
  }>(`/dashboards/${dashboardId}/versions`, {
    // Editing needs them too: which saved queries earlier versions still use.
    shouldRun: () =>
      versioned &&
      !!dashboard &&
      !dashboard.isDraft &&
      (historyOpen || isEditing || !!staged),
  });
  const shown = useMemo(() => {
    if (!dashboard) return dashboard;
    if (preview) {
      // A version from before a setting existed must not show today's value for it.
      return {
        ...dashboard,
        globalControls: undefined,
        comparison: undefined,
        grid: undefined,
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
        setShowDraft(true);
        setStaged(target);
        return;
      }
      setInitialEditBlockIndex(
        draft ? (inDraft === -1 ? null : inDraft) : blockIndex,
      );
      setIsEditing(true);
    },
    [blocks, draft, builderOn],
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
        if (has(content)) {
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
                  // Whole-block saves say which draft they started from; one edited since is refused.
                  // Follows this page's earlier block saves, but not a change these blocks never saw.
                  ...(content.blocks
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
            return res;
          });
          saveQueue.current = save.catch(() => undefined);
          const res = await save;
          await mutateDraft({ draft: res.draft }, { revalidate: false });
          setShowDraft(true);
        }
        if (has(access)) {
          const res = await apiCall<{ dashboard: DashboardInterface }>(
            `/dashboards/${dashboardId}`,
            { method: "PUT", body: JSON.stringify(access) },
          );
          await mutate({ dashboard: res.dashboard }, { revalidate: false });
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
    [apiCall, mutate, mutateDraft, builderOn, hasDraft, draftError, draftData],
  );

  const memoizedSetBlock = useCallback(
    (i: number, block: (typeof blocks)[number]) => {
      if (!dashboard) return;
      setActionError(null);
      // The block being edited keeps its changes in the panel until Save & Close.
      if (staged && "id" in block && "id" in staged && block.id === staged.id) {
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
  const draftCall = async (path: string, method: string, body?: unknown) => {
    await apiCall(`/dashboards/${dashboard.id}/draft${path}`, {
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    setShowDraft(false);
    setNote("");
    await Promise.all([mutate(), mutateDraft(), mutateVersions()]);
  };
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
    setShowDraft(true);
    await mutateDraft();
  };
  const published = dashboard.publishedVersion ?? 1;
  const draftSummary = changeSummary(changes.length, published);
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
    await Promise.all([mutateDraft(), mutateVersions()]);
    setRestoreVersion(null);
    setPreview(null);
    setShowDraft(true);
  };

  const publishedSavedQueryIds =
    builderOn || hasDraft
      ? [
          ...dashboard.blocks,
          // Until the versions load, any query could be an older version's, so all are copied.
          ...(versionsData
            ? versionsData.versions.flatMap((v) =>
                v.status === "published" ? v.content.blocks : [],
              )
            : (shown ?? dashboard).blocks),
        ].flatMap((b) =>
          "savedQueryId" in b && b.savedQueryId ? [b.savedQueryId] : [],
        )
      : undefined;
  const draftBar =
    draft && !preview ? (
      <Flex
        align="center"
        gap="3"
        wrap="wrap"
        px="3"
        py="2"
        mt="3"
        className={styles.draftBar}
      >
        <PiPencilSimpleLine className={styles.draftBarIcon} />
        <Flex flexGrow="1" minWidth="0" align="center" gap="1" wrap="wrap">
          <Text size="sm" weight="semibold">
            {showDraft ? "Viewing draft" : `Draft v${draft.version}`}
          </Text>
          <Text size="sm" color="text-low">
            · {draftSummary} ·{" "}
            {viewingDraft
              ? `Viewers still see v${published}`
              : `You are viewing published v${published}`}
          </Text>
        </Flex>
        {isEditing ? null : (
          <Flex align="center" gap="4">
            {showDraft && changes.length > 0 ? (
              <Checkbox
                label="Show changes"
                size="sm"
                labelSize="sm"
                weight="medium"
                align="center"
                value={showChanges}
                setValue={setShowChanges}
              />
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowDraft(!showDraft)}
            >
              {showDraft ? "View published" : "View draft"}
            </Button>
            <Button
              variant="ghost"
              color="gray"
              size="sm"
              onClick={() => setDraftModal("discard")}
            >
              Discard draft
            </Button>
          </Flex>
        )}
      </Flex>
    ) : null;

  return (
    <div
      className={`container-fluid pagecontents ${
        (historyOpen || assistantOpen || staged) && !docked
          ? styles.withHistory
          : ""
      }`}
    >
      {assistantOpen ? (
        <DashboardAssistantRail
          dashboardId={dashboard.id}
          message={aiMessages[0] ?? null}
          onMessageSent={() => setAiMessages((queue) => queue.slice(1))}
          onDraftChange={async () => {
            const before = draftSeen.current;
            const res = await mutateDraft();
            // Only an edit moves the view to the draft; an answer leaves a preview alone.
            if (String(res?.draft?.dateUpdated) !== String(before)) {
              setPreview(null);
              setShowDraft(true);
            }
          }}
          mode="ask"
          onApplyInEditMode={(actionId) => {
            // The editor opens on the draft, not on a version being previewed.
            setPreview(null);
            setStaged(null);
            setAiConfirm(actionId);
            setAiStartedEdit(true);
            setIsEditing(true);
          }}
          onClose={() => setRailOpen(false)}
          beside={historyOpen ? DOCKED_PANEL_WIDTH : 0}
          besideLeft={staged ? DOCKED_PANEL_WIDTH : 0}
        />
      ) : null}
      <PageHead
        breadcrumb={[
          {
            display: "Product Analytics",
            href: "/product-analytics/dashboards",
          },
          { display: (shown ?? dashboard).title },
        ]}
      />
      {draft && draftModal === "publish" ? (
        <DashboardPublishDialog
          dashboard={dashboard}
          draft={draft}
          note={note}
          setNote={setNote}
          onRevert={revert}
          close={() => setDraftModal(null)}
          submit={() =>
            draftCall("/publish", "POST", {
              ...(note.trim() ? { note } : {}),
              // The draft as shown here: one changed since is refused, not published unseen.
              dateUpdated: draft?.dateUpdated,
            }).catch(async (e) => {
              // Refused as changed: show the latest changes, so the next try publishes what is seen.
              await mutateDraft();
              throw e;
            })
          }
        />
      ) : null}
      {draft && draftModal === "discard" ? (
        <ConfirmDialog
          title="Discard Draft"
          content="This removes every unpublished change, for everyone editing this dashboard. The published version stays as it is."
          yesText="Discard"
          color="red"
          onConfirm={async () => {
            await draftCall("", "DELETE");
            setDraftModal(null);
          }}
          onCancel={() => setDraftModal(null)}
        />
      ) : null}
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
      {historyOpen ? (
        <Flex
          direction="column"
          role="complementary"
          aria-label="Version History"
          className={clsx(styles.historyPanel, docked && railStyles.docked)}
        >
          <Flex
            align="center"
            gap="2"
            px="4"
            py="3"
            className={railStyles.railHeader}
          >
            <PiClockCounterClockwise />
            <Flex flexGrow="1">
              <Heading as="h2" size="sm" mb="0">
                Version History
              </Heading>
            </Flex>
            <IconButton
              variant="ghost"
              color="gray"
              aria-label="Close Version History"
              title="Close Version History"
              onClick={() => {
                setHistoryOpen(false);
                pillRef.current?.focus();
              }}
            >
              <PiX />
            </IconButton>
          </Flex>
          <Flex direction="column" gap="3" p="4" flexGrow="1" overflowY="auto">
            {versionsData?.versions.length === 0 ? (
              <Flex p="4" className={styles.emptyHint}>
                <Text size="sm" color="text-low">
                  No earlier versions yet. Every publish adds a version you can
                  preview or restore.
                </Text>
              </Flex>
            ) : null}
            {versionsError ? (
              <Callout status="error">{versionsError.message}</Callout>
            ) : versionsData ? null : (
              <Text size="sm" color="text-low">
                Loading…
              </Text>
            )}
            {(versionsData?.versions ?? []).map((v) => {
              const current = v.version === published;
              const draftRow = v.status === "draft";
              return (
                <Flex
                  key={v.id}
                  direction="column"
                  gap="2"
                  p="3"
                  className={
                    draftRow
                      ? styles.draftCard
                      : preview?.id === v.id
                        ? styles.previewCard
                        : styles.card
                  }
                >
                  <Flex align="center" gap="2">
                    {draftRow ? (
                      <Badge color="violet" variant="solid" label="Draft" />
                    ) : (
                      <Text weight="semibold">v{v.version}</Text>
                    )}
                    {current ? (
                      <Badge color="green" variant="soft" label="Current" />
                    ) : null}
                    {preview?.id === v.id ? (
                      <Badge color="amber" variant="soft" label="Previewing" />
                    ) : null}
                    <Flex flexGrow="1" />
                    <Text size="sm" color="text-low">
                      {draftRow
                        ? `${draftSummary} · autosaved`
                        : date(v.datePublished ?? v.dateCreated)}
                    </Text>
                  </Flex>
                  {v.publishedBy ? (
                    <Text size="sm" color="text-low">
                      {getUserDisplay(v.publishedBy)}
                    </Text>
                  ) : null}
                  {v.note ? (
                    <Text
                      size="sm"
                      color="text-low"
                      whiteSpace="pre-wrap"
                      fontStyle="italic"
                    >
                      “{v.note}”
                    </Text>
                  ) : null}
                  {draftRow
                    ? changes.map((c) => (
                        <Flex
                          key={`${c.type}:${c.blockId ?? c.setting}`}
                          align="center"
                          gap="2"
                        >
                          <ChangeIcon type={c.type} />
                          <Text size="sm">{c.summary}</Text>
                        </Flex>
                      ))
                    : null}
                  {draftRow && canEdit ? (
                    <Flex gap="2" wrap="wrap">
                      {preview || !showDraft ? (
                        <Button
                          variant="outline"
                          size="sm"
                          icon={<PiEye />}
                          aria-label="View draft"
                          onClick={() => {
                            setPreview(null);
                            setShowDraft(true);
                          }}
                        >
                          View
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        onClick={() => {
                          setHistoryOpen(false);
                          setDraftModal("publish");
                        }}
                      >
                        Review and publish
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label="Discard draft"
                        onClick={() => {
                          setHistoryOpen(false);
                          setDraftModal("discard");
                        }}
                      >
                        Discard
                      </Button>
                    </Flex>
                  ) : null}
                  {current && (preview || showDraft) ? (
                    <Flex gap="2">
                      <Button
                        variant="outline"
                        size="sm"
                        icon={<PiEye />}
                        aria-label={`View v${v.version}`}
                        onClick={() => {
                          setPreview(null);
                          setShowDraft(false);
                        }}
                      >
                        View
                      </Button>
                    </Flex>
                  ) : null}
                  {!draftRow && !current ? (
                    <Flex gap="2">
                      <Button
                        variant="outline"
                        size="sm"
                        icon={<PiEye />}
                        aria-label={`Preview v${v.version}`}
                        onClick={() => setPreview(v)}
                      >
                        Preview
                      </Button>
                      {canRestore ? (
                        <Button
                          variant="outline"
                          size="sm"
                          icon={<PiArrowCounterClockwise />}
                          aria-label={`Restore v${v.version}`}
                          onClick={() => setRestoreVersion(v.version)}
                        >
                          Restore
                        </Button>
                      ) : null}
                    </Flex>
                  ) : null}
                </Flex>
              );
            })}
            <Text size="sm" color="text-low">
              Restoring copies a version into the draft. Nothing changes for
              viewers until the draft is published.
            </Text>
          </Flex>
        </Flex>
      ) : null}
      {preview ? (
        <Callout
          status="warning"
          size="sm"
          mb="3"
          contentAlign="center"
          icon={<PiClockCounterClockwise />}
          action={
            <Flex align="center" gap="2">
              {canRestore ? (
                <Button
                  variant="outline"
                  size="sm"
                  icon={<PiArrowCounterClockwise />}
                  onClick={() => setRestoreVersion(preview.version)}
                >
                  Restore this version
                </Button>
              ) : null}
              <Button size="sm" onClick={() => setPreview(null)}>
                Back to current
              </Button>
            </Flex>
          }
        >
          <Text weight="semibold">Viewing v{preview.version}</Text> ·{" "}
          {date(preview.datePublished ?? preview.dateCreated)}
          {preview.publishedBy
            ? ` by ${getUserDisplay(preview.publishedBy)}`
            : ""}{" "}
          · Read-only.
        </Callout>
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
      <DashboardCommentsProvider
        enabled={builderOn}
        // A version being previewed is read-only, comments included.
        canEdit={canEdit}
        canComment={
          !preview && permissionsUtil.canAddComment(dashboard.projects ?? [])
        }
        dashboardId={dashboard.id}
        version={
          preview?.version ??
          (viewingDraft && draft
            ? draft.version
            : (dashboard.publishedVersion ?? 1))
        }
        assistant={
          // Undocked, a block's settings hold the assistant's spot, so nothing can be sent to it.
          assistantAvailable && (canDock || !staged)
            ? {
                open: () => setAssistantOpen(true),
                send: (text) => {
                  setAssistantOpen(true);
                  setAiMessages((queue) => [...queue, text]);
                },
              }
            : undefined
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
                  ? `${aiStartedEdit ? "Ask AI started a draft" : "Edits save to a draft"} · Viewers still see v${published}`
                  : undefined
              }
              assistant={
                canUseAssistant ? (
                  <DashboardAssistantRail
                    embedded
                    mode="build"
                    dashboardId={dashboard.id}
                    onDraftChange={() => void mutateDraft()}
                    confirmActionId={aiConfirm}
                    onConfirmed={() => setAiConfirm(null)}
                  />
                ) : undefined
              }
              assistantFirst={aiStartedEdit}
              close={() => {
                setIsEditing(false);
                setInitialEditBlockIndex(null);
                setAiConfirm(null);
                setAiStartedEdit(false);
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
              belowHeader={draftBar}
              aiEditsOnly={aiEditsOnly}
              headerActions={
                <>
                  {assistantAvailable && !assistantOpen ? (
                    <Button
                      icon={<PiSparkle />}
                      onClick={() => setAssistantOpen(true)}
                    >
                      Ask AI
                    </Button>
                  ) : null}
                  {viewingDraft && canEdit && changes.length > 0 ? (
                    <Button
                      icon={<PiCloudArrowUp />}
                      onClick={() => setDraftModal("publish")}
                    >
                      Publish changes
                    </Button>
                  ) : null}
                </>
              }
              titleExtra={
                builderOn || dashboard.publishedVersion ? (
                  <button
                    type="button"
                    className={styles.pillButton}
                    title="Version History"
                    aria-expanded={historyOpen}
                    ref={pillRef}
                    onClick={() => {
                      if (
                        !historyOpen &&
                        !assistantAvailable &&
                        globalAssistant.docked
                      )
                        globalAssistant.closePanel();
                      setHistoryOpen(!historyOpen);
                    }}
                  >
                    <Badge
                      radius="full"
                      variant="soft"
                      color={
                        preview ? "amber" : viewingDraft ? "violet" : "green"
                      }
                      label={
                        <>
                          {preview ? (
                            <PiClockCounterClockwise />
                          ) : viewingDraft ? (
                            <PiPencilSimpleLine />
                          ) : (
                            <PiCheckCircle />
                          )}
                          {preview
                            ? `v${preview.version} · Previewing`
                            : viewingDraft
                              ? `v${published} · Draft · ${changeCount(changes.length)}`
                              : `v${published} · Current`}
                          <PiCaretDown />
                        </>
                      }
                    />
                  </button>
                ) : undefined
              }
              id={dashboard.id}
              initialEditLevel={dashboard.editLevel}
              ownerId={dashboard.userId}
              initialShareLevel={dashboard.shareLevel}
              dashboardOwnerId={dashboard.userId}
              isGeneralDashboard={true}
              isEditing={false}
              title={(shown ?? dashboard).title}
              blocks={withStagedBlock(blocks, staged)}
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
                      setStaged(null);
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
          {staged && !isEditing ? (
            <DashboardBlockEditPanel
              dashboardId={dashboard.id}
              projects={dashboard.projects ?? []}
              globalControls={globalControls}
              publishedSavedQueryIds={publishedSavedQueryIds}
              block={staged}
              setBlock={setStaged}
              close={() => setStaged(null)}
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
                    ),
                  },
                });
                setStaged(null);
              }}
              docked={docked}
              beside={DOCKED_PANEL_WIDTH * (+assistantOpen + +historyOpen)}
            />
          ) : null}
        </DashboardSnapshotProvider>
        {viewingDraft &&
        !isEditing &&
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
      </DashboardCommentsProvider>
    </div>
  );
}

export default withErrorBoundary(SingleDashboardPage, {
  fallback: <Callout status="error">Failed to load dashboard</Callout>,
});

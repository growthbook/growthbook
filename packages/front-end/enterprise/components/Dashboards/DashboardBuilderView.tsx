import { Box, Flex, IconButton } from "@radix-ui/themes";
import clsx from "clsx";
import { useRouter } from "next/router";
import pick from "lodash/pick";
import {
  KeyboardEvent,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  PiArrowCounterClockwise,
  PiCloudArrowUp,
  PiDatabase,
  PiPencilSimple,
  PiPencilSimpleFill,
  PiSparkle,
} from "react-icons/pi";
import {
  DashboardAnnotationInput,
  DashboardBlockType,
  DashboardDraftOpInput,
  DashboardInterface,
  DashboardVersionContent,
  diffDashboardContent,
  DashboardVersionInterface,
} from "shared/enterprise";
import { usePageAssistant } from "@/components/Agent/AgentPanelContext";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import PageHead from "@/components/Layout/PageHead";
import LoadingOverlay from "@/components/LoadingOverlay";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Heading from "@/ui/Heading";
import { TextField } from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import {
  DOCKED_PANEL_WIDTH,
  useDockedPanels,
} from "@/enterprise/components/AIChat/AssistantRail";
import DashboardEditor from "./DashboardEditor";
import DashboardWorkspace from "./DashboardWorkspace";
import { applyGridLayout } from "./DashboardEditor/DashboardCanvas";
import DashboardBlockEditPanel, {
  useStagedBlock,
  withSavedBlock,
  withStagedBlock,
} from "./DashboardBlockEditPanel";
import type { UpdateDashboardArgs } from "./DashboardsTab";
import DashboardModal from "./DashboardModal";
import DashboardDraftChanges from "./DashboardDraftChanges";
import {
  DashboardBlockActionsProvider,
  SaveDashboardAnnotations,
} from "./DashboardAnnotations";
import DashboardSnapshotProvider, {
  DashboardSnapshotContext,
} from "./DashboardSnapshotProvider";
import DashboardBuilderRail, {
  ASK_AI_NAME,
  blockRefMessage,
} from "./DashboardBuilderRail";
import {
  useDashboardBuilderChat,
  useDashboardBuilderEnabled,
} from "./useDashboardBuilderChat";
import { addingBlockTitle } from "./dashboardBuilderSteps";
import { BLOCK_TYPE_INFO } from "./DashboardEditor/dashboardBlockTypes";
import styles from "./DashboardBuilder.module.scss";

// Block results are fetched per dashboard; a draft write means there may be new ones.
function RefreshBlockData({ stamp }: { stamp: string }) {
  const { mutateSnapshotsMap } = useContext(DashboardSnapshotContext);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    void mutateSnapshotsMap();
  }, [stamp, mutateSnapshotsMap]);
  return null;
}

// Enough of a call's still-streaming arguments to tell which block it is adding.
function streamedCall(preview?: string): Record<string, unknown> | undefined {
  if (!preview) return undefined;
  const field = (name: string, from = preview) =>
    from
      .match(new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`))?.[1]
      ?.replace(/\\(.)/g, "$1") ?? "";
  const bodyAt = preview.indexOf('"body"');
  return {
    method: field("method"),
    path: field("path"),
    body: bodyAt === -1 ? {} : { title: field("title", preview.slice(bodyAt)) },
  };
}

function Title({
  title,
  onRename,
}: {
  title: string;
  onRename: (title: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);
  // Set by Escape, so the blur that follows cannot save the half-typed name.
  const cancelled = useRef(false);
  const commit = () => {
    setEditing(false);
    const next = value.trim();
    if (!cancelled.current && next && next !== title) onRename(next);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") e.currentTarget.blur();
    if (e.key === "Escape") {
      cancelled.current = true;
      setEditing(false);
    }
  };
  return editing ? (
    <TextField
      size="lg"
      aria-label="Dashboard name"
      value={value}
      autoFocus
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={onKeyDown}
    />
  ) : (
    <Flex
      align="start"
      gap="2"
      minWidth="0"
      className={clsx(styles.hoverReveal, styles.firstLine)}
    >
      <Box minWidth="0">
        <Heading as="h1" size="lg" weight="semibold">
          <TruncatedText text={title} weight="semibold" />
        </Heading>
      </Box>
      <Flex align="center" height="var(--space-6)" flexShrink="0">
        <IconButton
          variant="ghost"
          color="gray"
          size="1"
          aria-label="Rename dashboard"
          title="Rename dashboard"
          className={styles.revealOnHover}
          onClick={() => {
            cancelled.current = false;
            setValue(title);
            setEditing(true);
          }}
        >
          <PiPencilSimple />
        </IconButton>
      </Flex>
    </Flex>
  );
}

type DraftContent = UpdateDashboardArgs["data"] & {
  annotations?: DashboardAnnotationInput[];
};

export default function DashboardBuilderView({
  dashboard,
  mutate,
}: {
  dashboard: DashboardInterface;
  mutate: () => Promise<unknown> | void;
}) {
  const { apiCall } = useAuth();
  // Off when the flag or AI was turned off after this draft was started.
  const assistantOn = useDashboardBuilderEnabled();
  const router = useRouter();
  // A block picked on the new-dashboard page: the editor opens adding it, with Ask AI a tab away.
  const [addBlock, setAddBlock] = useState(() => {
    const type = router.query.add;
    return typeof type === "string" && type in BLOCK_TYPE_INFO
      ? (type as DashboardBlockType)
      : undefined;
  });
  const [railOpen, setRailOpen] = useState(!addBlock);
  // The manual editor, where blocks are added and changed by hand.
  const [manual, setManual] = useState(!!addBlock);
  // A reload must not add the block again.
  useEffect(() => {
    if (router.query.add === undefined) return;
    void router.replace(
      `/product-analytics/dashboards/${dashboard.id}`,
      undefined,
      {
        shallow: true,
      },
    );
  }, [router, dashboard.id]);
  // Ask AI has its own button in the header, so the top bar shows none.
  usePageAssistant(assistantOn, railOpen, setRailOpen, null);
  const [publishOpen, setPublishOpen] = useState(false);
  const published = useRef(false);
  const [note, setNote] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);

  const {
    data: draftData,
    isLoading: draftLoading,
    error: draftError,
    mutate: mutateDraft,
  } = useApi<{
    draft: DashboardVersionInterface | null;
  }>(`/dashboards/${dashboard.id}/draft`);
  const draft = draftData?.draft ?? null;
  // The draft a whole-content save starts from; a save moves it on before the next.
  const draftSeen = useRef(draft?.dateUpdated);
  // The draft's blocks as the last save or fetch left them, for a save that waited in the queue.
  const draftBlocks = useRef(draft?.content.blocks ?? dashboard.blocks);
  // A draft with none still replaces the dashboard's own.
  const draftAnnotations = useRef(
    (draft ? draft.content.annotations : dashboard.annotations) ?? [],
  );
  useEffect(() => {
    draftSeen.current = draft?.dateUpdated;
    draftBlocks.current = draft?.content.blocks ?? dashboard.blocks;
    draftAnnotations.current =
      (draft ? draft.content.annotations : dashboard.annotations) ?? [];
  }, [draft, dashboard.blocks, dashboard.annotations]);
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  // The block open in the edit panel, with its unsaved changes.
  const {
    staged,
    setStaged,
    opened,
    refused,
    open: openSettings,
    close: closeSettings,
  } = useStagedBlock();
  const railShown = assistantOn && railOpen;
  // The edit panel sits left of the assistant; without one it takes its own room.
  const docked = useDockedPanels(staged && !railShown ? DOCKED_PANEL_WIDTH : 0);
  const content = draft?.content ?? dashboard;
  // Stable while the note is typed: the publish form resets whenever this changes.
  const publishInitial = useMemo(
    () => ({
      title: content.title,
      editLevel: dashboard.editLevel,
      shareLevel: dashboard.shareLevel,
      enableAutoUpdates: dashboard.enableAutoUpdates,
      updateSchedule: dashboard.updateSchedule || undefined,
      projects: dashboard.projects ?? [],
      userId: dashboard.userId,
    }),
    [content.title, dashboard],
  );

  const { datasourceName, send, loading, activeTurnItems, rail } =
    useDashboardBuilderChat(dashboard.id, () => void mutateDraft());

  const buildingBlocks = activeTurnItems.flatMap((item) => {
    if (item.kind !== "tool-status" || item.status !== "running") return [];
    const title = addingBlockTitle({
      id: item.toolCallId,
      toolName: item.toolName,
      status: item.status,
      // Arguments stream in before they parse, so fall back to the raw text.
      args: item.toolInput ?? streamedCall(item.argsTextPreview),
    });
    return title === null
      ? []
      : [{ id: item.toolCallId, title: title || "New block" }];
  });
  const building = loading;

  // Follows the build to the blocks being built, until the person scrolls, clicks or types on the dashboard.
  const pageRef = useRef<HTMLDivElement>(null);
  const buildingRef = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  useEffect(() => {
    const el = pageRef.current;
    if (!loading || !el) return;
    setFollowing(true);
    const stop = () => setFollowing(false);
    const events = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
    events.forEach((e) => el.addEventListener(e, stop, { passive: true }));
    return () => events.forEach((e) => el.removeEventListener(e, stop));
  }, [loading]);
  const buildingIds = buildingBlocks.map((b) => b.id).join();
  useEffect(() => {
    if (following && buildingIds) {
      buildingRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    }
  }, [following, buildingIds]);
  const blockCount = content.blocks.length;

  const draftCall = async (path: string, body: unknown = {}) => {
    setActionError(null);
    try {
      await apiCall(`/dashboards/${dashboard.id}/draft${path}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      await mutateDraft();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    }
  };
  const editDraft = (op: DashboardDraftOpInput) => draftCall("/ops", op);
  // Empty until the draft request has answered, so neither loading it nor a failed try is an Undo step.
  const lastContent = useRef<DashboardVersionContent | null>(null);
  // Whole-content saves, one at a time, each from the draft the last one left.
  // A function builds the save from the blocks the saves ahead of it left.
  const saveContent = (
    next: DraftContent | ((blocks: typeof content.blocks) => DraftContent),
  ) => {
    const save = saveQueue.current.then(async () => {
      const data =
        typeof next === "function" ? next(draftBlocks.current) : next;
      const res = await apiCall<{ draft: DashboardVersionInterface }>(
        `/dashboards/${dashboard.id}/draft`,
        {
          method: "PUT",
          body: JSON.stringify({
            ...pick(data, ["title", "blocks", "globalControls", "annotations"]),
            // An absent comparison would be read as "leave it alone".
            ...("comparison" in data
              ? { comparison: data.comparison ?? { enabled: false } }
              : {}),
            // Whole lists say which draft they started from; one edited since is refused.
            ...(data.blocks || data.annotations
              ? { dateUpdated: draftSeen.current }
              : {}),
          }),
        },
      );
      draftSeen.current = res.draft.dateUpdated;
      draftBlocks.current = res.draft.content.blocks;
      draftAnnotations.current = res.draft.content.annotations ?? [];
      await mutateDraft({ draft: res.draft }, { revalidate: false });
    });
    // A refused save reloads the draft, so the next try starts from what it holds now.
    // What the reload brings in is someone else's change, so Undo starts over from it.
    saveQueue.current = save
      .catch(() =>
        mutateDraft(
          async () => {
            const fresh = await apiCall<{
              draft: DashboardVersionInterface | null;
            }>(`/dashboards/${dashboard.id}/draft`);
            lastContent.current = fresh.draft?.content ?? null;
            setUndoSteps([]);
            return fresh;
          },
          { revalidate: false },
        ),
      )
      .catch(() => undefined);
    return save;
  };

  // Earlier contents of the draft as this page saw them, newest last; Undo saves the last one back.
  // ponytail: gone on reload; keep steps on the revision if that matters.
  const [undoSteps, setUndoSteps] = useState<DashboardVersionContent[]>([]);
  const undoing = useRef(false);
  useEffect(() => {
    if (draftData === undefined) return;
    const before = lastContent.current;
    lastContent.current = content;
    // New results alone are no step, and neither is the undo's own save.
    if (!before || !diffDashboardContent(before, content).length) return;
    if (undoing.current) undoing.current = false;
    else setUndoSteps((steps) => [...steps.slice(-19), before]);
  }, [content, draftData]);
  const undo = async () => {
    const step = undoSteps[undoSteps.length - 1];
    if (!step) return;
    setActionError(null);
    undoing.current = true;
    setUndoSteps((steps) => steps.slice(0, -1));
    try {
      // A setting the step lacks is cleared: left out, the save would keep the current one.
      await saveContent({
        ...step,
        globalControls: step.globalControls ?? {},
        comparison: step.comparison ?? { enabled: false },
        annotations: step.annotations ?? [],
      });
    } catch (e) {
      undoing.current = false;
      setUndoSteps((steps) => [...steps, step]);
      setActionError(e instanceof Error ? e.message : String(e));
    }
  };

  // Onto the annotations the saves ahead left.
  const saveAnnotations: SaveDashboardAnnotations = (edit) =>
    saveContent(() => ({ annotations: edit(draftAnnotations.current) }));

  // Stable between saves: the editor resets its blocks whenever this changes.
  const manualDashboard = useMemo(
    () => ({ ...dashboard, ...content }),
    [dashboard, content],
  );

  if (draftLoading) return <LoadingOverlay />;
  // Without this a failed read would show an empty dashboard.
  if (draftError) {
    return (
      <Callout status="error">
        Failed to load this dashboard&apos;s draft: {draftError.message}
      </Callout>
    );
  }

  if (manual) {
    return (
      <>
        <PageHead
          breadcrumb={[
            {
              display: "Product Analytics",
              href: "/product-analytics/explore",
            },
            { display: "Dashboards", href: "/product-analytics/dashboards" },
            { display: content.title },
          ]}
        />
        <DashboardBlockActionsProvider
          annotations={content.annotations}
          saveAnnotations={saveAnnotations}
        >
          <DashboardSnapshotProvider
            dashboard={manualDashboard}
            mutateDefinitions={mutateDraft}
          >
            <DashboardWorkspace
              isTabActive
              experiment={null}
              dashboard={manualDashboard}
              submitDashboard={async ({ data }) => {
                await saveContent(data);
                return { dashboardId: dashboard.id };
              }}
              mutate={() => void mutateDraft()}
              savedNote="Edits save to the draft"
              close={() => {
                setManual(false);
                setAddBlock(undefined);
              }}
              initialBlockType={addBlock}
              assistant={
                assistantOn ? (
                  <DashboardBuilderRail {...rail} embedded />
                ) : undefined
              }
              // Opens on the assistant when it was open before editing.
              assistantFirst={railOpen}
            />
          </DashboardSnapshotProvider>
        </DashboardBlockActionsProvider>
      </>
    );
  }

  return (
    <Flex
      // To the page's right edge too, so the rail sits flush.
      className={clsx(styles.shell, styles.shellFlush)}
    >
      <PageHead
        breadcrumb={[
          { display: "Product Analytics", href: "/product-analytics/explore" },
          { display: "Dashboards", href: "/product-analytics/dashboards" },
          { display: content.title },
        ]}
      />
      {publishOpen ? (
        <DashboardModal
          mode="edit"
          type="general"
          dashboardFirstSave
          publish
          initial={publishInitial}
          close={() => {
            setPublishOpen(false);
            // Published but the settings failed: leave the builder all the same.
            if (published.current) mutate();
          }}
          submit={async (data) => {
            const post = (path: string, method: string, body: unknown) =>
              apiCall<{ draft?: DashboardVersionInterface }>(
                `/dashboards/${dashboard.id}${path}`,
                { method, body: JSON.stringify(body) },
              );
            // A retry after the settings failed must not publish again.
            if (!published.current) {
              // The draft as it is on screen: one changed since is refused, not published unseen.
              let seen = draft?.dateUpdated;
              if (data.title !== content.title) {
                const renamed = await post("/draft/ops", "POST", {
                  op: "set-settings",
                  settings: { title: data.title },
                });
                seen = renamed.draft?.dateUpdated ?? seen;
              }
              await post("/draft/publish", "POST", {
                ...(note.trim() ? { note } : {}),
                dateUpdated: seen,
              });
              published.current = true;
            }
            // After publishing: a draft is only readable by its owner, so a new owner would lock this out.
            try {
              await post(
                "",
                "PUT",
                pick(data, [
                  "editLevel",
                  "shareLevel",
                  "enableAutoUpdates",
                  "updateSchedule",
                  "projects",
                  "userId",
                ]),
              );
            } catch (e) {
              throw new Error(
                `Published, but the settings were not saved: ${(e instanceof Error ? e.message : String(e)).replace(/\.$/, "")}. Select Publish to save them again, or Cancel to open the dashboard.`,
              );
            }
            await mutate();
          }}
        >
          {draft ? (
            <DashboardDraftChanges
              dashboard={dashboard}
              draft={draft}
              note={note}
              setNote={setNote}
            />
          ) : null}
        </DashboardModal>
      ) : null}
      <Box
        ref={pageRef}
        flexGrow="1"
        minWidth="0"
        pr="5"
        pb="6"
        style={{
          overflowY: "auto",
          paddingTop: "var(--page-top-padding)",
          // Undocked, the edit panel floats over this side.
          marginRight: staged && !railShown && !docked ? DOCKED_PANEL_WIDTH : 0,
        }}
      >
        <Flex align="start" gap="3" mb="3" wrap="wrap">
          <Flex
            direction="column"
            gap="1"
            flexGrow="1"
            flexBasis="320px"
            minWidth="0"
          >
            <Flex align="start" gap="2" minWidth="0">
              <Box minWidth="0">
                <Title
                  title={content.title}
                  onRename={(title) =>
                    editDraft({ op: "set-settings", settings: { title } })
                  }
                />
              </Box>
              <Tooltip content="Not published. Only you can see this dashboard.">
                {/* Focusable, so keyboard users can open the tooltip too. */}
                <Flex
                  flexShrink="0"
                  align="center"
                  height="var(--space-6)"
                  tabIndex={0}
                >
                  <Badge
                    variant="soft"
                    color="violet"
                    radius="full"
                    label="Draft"
                  />
                </Flex>
              </Tooltip>
            </Flex>
            <Flex align="center" gap="3" wrap="wrap">
              {datasourceName ? (
                <Flex align="center" gap="1">
                  <PiDatabase color="var(--slate-10)" />
                  <Text size="sm" color="text-low">
                    {datasourceName}
                  </Text>
                </Flex>
              ) : null}
              <Text size="sm" color="text-low">
                {blockCount} {blockCount === 1 ? "block" : "blocks"}
              </Text>
              <Text size="sm" color="text-low">
                {building ? "Ask AI is working…" : "Draft autosaved"}
              </Text>
            </Flex>
          </Flex>
          <Button
            variant="outline"
            icon={<PiArrowCounterClockwise />}
            onClick={undo}
            disabled={loading || !undoSteps.length}
          >
            Undo
          </Button>
          <Button
            variant="outline"
            icon={<PiPencilSimpleFill />}
            onClick={() => {
              closeSettings();
              setManual(true);
            }}
            disabled={loading}
          >
            Edit
          </Button>
          {assistantOn && !railOpen ? (
            <Button icon={<PiSparkle />} onClick={() => setRailOpen(true)}>
              Ask AI
            </Button>
          ) : null}
          <Tooltip
            enabled={loading || blockCount === 0}
            content={
              loading
                ? "Wait for Ask AI to finish."
                : "Add at least one block to publish."
            }
          >
            {/* A disabled button fires no pointer events, so the tooltip hangs on this box. */}
            <Box>
              <Button
                icon={<PiCloudArrowUp />}
                onClick={() => setPublishOpen(true)}
                disabled={loading || blockCount === 0}
              >
                Publish v1
              </Button>
            </Box>
          </Tooltip>
        </Flex>

        {actionError ? (
          <Callout status="error" mb="3">
            {actionError}
          </Callout>
        ) : null}

        {blockCount > 0 ? (
          <DashboardBlockActionsProvider
            annotations={content.annotations}
            // Not while the assistant is writing to the same draft.
            saveAnnotations={loading ? undefined : saveAnnotations}
            assistant={
              assistantOn
                ? {
                    name: ASK_AI_NAME,
                    open: () => setRailOpen(true),
                    // Not offered mid-reply: a message sent then would be dropped.
                    send: loading
                      ? undefined
                      : (...message) => {
                          setRailOpen(true);
                          send(blockRefMessage(...message));
                        },
                  }
                : null
            }
          >
            <DashboardSnapshotProvider
              dashboard={{ ...dashboard, ...content }}
              mutateDefinitions={mutateDraft}
            >
              <RefreshBlockData stamp={String(draft?.dateUpdated ?? "")} />
              <DashboardEditor
                hideHeader
                isTabActive
                id={dashboard.id}
                initialEditLevel={dashboard.editLevel}
                ownerId={dashboard.userId}
                initialShareLevel={dashboard.shareLevel}
                dashboardOwnerId={dashboard.userId}
                isGeneralDashboard={true}
                isEditing={false}
                title={content.title}
                blocks={withStagedBlock(content.blocks, staged, opened)}
                globalControls={content.globalControls}
                enableAutoUpdates={dashboard.enableAutoUpdates}
                // Not while the assistant is writing to the same draft.
                setBlock={
                  loading
                    ? undefined
                    : (i, block) => {
                        if (!("id" in block)) return;
                        // The block being edited keeps its changes in the panel until Save & Close.
                        if (
                          staged &&
                          "id" in staged &&
                          block.id === staged.id
                        ) {
                          setStaged(block);
                          return;
                        }
                        editDraft({ op: "update-block", block });
                      }
                }
                // Not while the assistant is writing to the same draft.
                arrange={
                  loading
                    ? undefined
                    : (layout) => {
                        if (!applyGridLayout(content.blocks, layout)) return;
                        // Onto the blocks the saves ahead left, so settings saved meanwhile are kept.
                        saveContent((blocks) => ({
                          blocks: applyGridLayout(blocks, layout) ?? blocks,
                        })).catch((e) => setActionError(e.message));
                      }
                }
                enterEditModeForBlock={
                  loading ? undefined : (i) => openSettings(content.blocks[i])
                }
                removeBlock={
                  loading
                    ? undefined
                    : async (i) => {
                        // A failure shows on the Delete item, not in draftCall's page callout.
                        await apiCall(`/dashboards/${dashboard.id}/draft/ops`, {
                          method: "POST",
                          body: JSON.stringify({
                            op: "remove-block",
                            blockId: content.blocks[i].id,
                          }),
                        });
                        await mutateDraft();
                      }
                }
                projects={dashboard.projects ?? []}
                mutate={() => void mutateDraft()}
                updateSchedule={dashboard.updateSchedule || undefined}
                nextUpdate={dashboard.nextUpdate}
                dashboardLastUpdated={dashboard.lastUpdated}
                dashboardComparison={content.comparison}
                onGlobalControlsChange={(globalControls) =>
                  editDraft({
                    op: "set-settings",
                    settings: { globalControls },
                  })
                }
                onDashboardComparisonChange={(comparison) =>
                  editDraft({
                    op: "set-settings",
                    // An absent comparison would be read as "leave it alone".
                    settings: { comparison: comparison ?? { enabled: false } },
                  })
                }
              />
              {staged ? (
                <DashboardBlockEditPanel
                  key={"id" in staged ? staged.id : undefined}
                  dashboardId={dashboard.id}
                  projects={dashboard.projects ?? []}
                  globalControls={content.globalControls}
                  block={staged}
                  setBlock={setStaged}
                  close={closeSettings}
                  refused={refused}
                  save={async (block) => {
                    await saveContent((blocks) => ({
                      blocks: withSavedBlock(blocks, block, opened),
                    }));
                    closeSettings();
                  }}
                  docked={docked}
                  beside={railShown ? DOCKED_PANEL_WIDTH : 0}
                />
              ) : null}
            </DashboardSnapshotProvider>
          </DashboardBlockActionsProvider>
        ) : buildingBlocks.length === 0 ? (
          <Flex
            direction="column"
            align="center"
            gap="2"
            p="8"
            className={styles.placeholder}
          >
            <Text weight="semibold">
              {building ? "Planning your dashboard…" : "No blocks yet"}
            </Text>
            <Text color="text-low" size="sm">
              {building
                ? "Blocks appear here as Ask AI builds them."
                : assistantOn
                  ? "Describe what you want in Ask AI to start building."
                  : "Select Edit to add blocks."}
            </Text>
          </Flex>
        ) : null}

        <Flex ref={buildingRef} direction="column" gap="3" mt="3">
          {buildingBlocks.map((block) => (
            <Flex
              key={block.id}
              direction="column"
              gap="2"
              p="4"
              className={styles.placeholder}
            >
              <Text weight="semibold">{block.title}</Text>
              <Flex align="center" gap="2">
                <PiSparkle className={styles.pulse} color="var(--violet-11)" />
                <Text color="text-low" size="sm">
                  Ask AI is building this block…
                </Text>
              </Flex>
              <div className={styles.shimmer} />
            </Flex>
          ))}
        </Flex>
      </Box>

      {assistantOn && railOpen ? (
        <DashboardBuilderRail
          {...rail}
          onClose={() => setRailOpen(false)}
          besideLeft={staged ? DOCKED_PANEL_WIDTH : 0}
        />
      ) : null}
    </Flex>
  );
}

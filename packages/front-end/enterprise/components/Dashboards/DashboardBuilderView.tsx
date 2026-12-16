import { Box, Flex, IconButton } from "@radix-ui/themes";
import clsx from "clsx";
import pick from "lodash/pick";
import {
  KeyboardEvent,
  MouseEvent,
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
  PiSparkle,
} from "react-icons/pi";
import {
  DashboardDraftOpInput,
  DashboardInterface,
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
import LinkButton from "@/ui/LinkButton";
import { TextField } from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import Text from "@/ui/Text";
import DashboardEditor from "./DashboardEditor";
import DashboardModal from "./DashboardModal";
import DashboardDraftChanges from "./DashboardDraftChanges";
import DashboardSnapshotProvider, {
  DashboardSnapshotContext,
} from "./DashboardSnapshotProvider";
import DashboardBuilderRail, { BUILDER_NAME } from "./DashboardBuilderRail";
import {
  useDashboardBuilderChat,
  useDashboardBuilderEnabled,
} from "./useDashboardBuilderChat";
import { addingBlockTitle } from "./dashboardBuilderSteps";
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
      <Heading as="h1" size="lg" weight="semibold" overflowWrap="anywhere">
        {title}
      </Heading>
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
  const [railOpen, setRailOpen] = useState(true);
  usePageAssistant(assistantOn, railOpen, setRailOpen, BUILDER_NAME);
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
    draft: (DashboardVersionInterface & { undoSteps?: number }) | null;
  }>(`/dashboards/${dashboard.id}/draft`);
  const draft = draftData?.draft ?? null;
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

  const { datasourceName, loading, activeTurnItems, rail } =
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

  // Replies link to a block as #block-<id>; scroll to it and flash it.
  const showBlock = (e: MouseEvent<HTMLElement>) => {
    const id = (e.target as HTMLElement)
      .closest("a")
      ?.getAttribute("href")
      ?.match(/^#block-(.+)$/)?.[1];
    if (!id) return;
    e.preventDefault();
    const el = document.querySelector(`[data-block-id="${CSS.escape(id)}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add(styles.highlight);
    setTimeout(() => el.classList.remove(styles.highlight), 1500);
  };

  if (draftLoading) return <LoadingOverlay />;
  // Without this a failed read would show an empty dashboard.
  if (draftError) {
    return (
      <Callout status="error">
        Failed to load this dashboard&apos;s draft: {draftError.message}
      </Callout>
    );
  }

  return (
    <Flex
      onClick={showBlock}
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
        flexGrow="1"
        minWidth="0"
        pr="5"
        pb="6"
        style={{ overflowY: "auto", paddingTop: "var(--page-top-padding)" }}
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
                {building
                  ? "AI Dashboard Builder is working…"
                  : "Draft autosaved"}
              </Text>
            </Flex>
          </Flex>
          <Button
            variant="outline"
            icon={<PiArrowCounterClockwise />}
            onClick={() => draftCall("/undo")}
            disabled={loading || !draft?.undoSteps}
          >
            Undo
          </Button>
          <Tooltip
            enabled={loading || blockCount === 0}
            content={
              loading
                ? "Wait for the AI Dashboard Builder to finish."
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

        {!assistantOn && blockCount > 0 ? (
          <Callout status="info" mb="3">
            The AI Dashboard Builder is not available, so this draft cannot be
            changed here. Publish it to keep editing it as a regular dashboard.
          </Callout>
        ) : null}
        {actionError ? (
          <Callout status="error" mb="3">
            {actionError}
          </Callout>
        ) : null}

        {blockCount > 0 ? (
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
              blocks={content.blocks}
              globalControls={content.globalControls}
              enableAutoUpdates={dashboard.enableAutoUpdates}
              setBlock={undefined}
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
          </DashboardSnapshotProvider>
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
                ? "Blocks appear here one at a time as the AI Dashboard Builder builds them."
                : assistantOn
                  ? "Describe what you want in the AI Dashboard Builder panel to start building."
                  : "The AI Dashboard Builder is not available, so this draft cannot be built here."}
            </Text>
            {!assistantOn ? (
              <LinkButton
                href="/product-analytics/dashboards/new?blank=1"
                variant="outline"
              >
                Start with a blank dashboard
              </LinkButton>
            ) : null}
          </Flex>
        ) : null}

        <Flex direction="column" gap="3" mt="3">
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
                  AI Dashboard Builder is building this block…
                </Text>
              </Flex>
              <div className={styles.shimmer} />
            </Flex>
          ))}
        </Flex>
      </Box>

      {assistantOn && railOpen ? (
        <DashboardBuilderRail {...rail} onClose={() => setRailOpen(false)} />
      ) : null}
    </Flex>
  );
}

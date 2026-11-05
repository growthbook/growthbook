import { useEffect, useState } from "react";
import { useRouter } from "next/router";
import omit from "lodash/omit";
import { Box, Flex, IconButton, Separator } from "@radix-ui/themes";
import {
  PiCaretDown,
  PiCaretLeft,
  PiCaretRight,
  PiPencilSimple,
} from "react-icons/pi";
import { date, formatShortAgo } from "shared/dates";
import { encodeAnchor, parseAnchor } from "shared/enterprise";
import type { ReviewAnchor } from "shared/validators";
import useApi from "@/hooks/useApi";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import useMediaQuery from "@/hooks/useMediaQuery";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import PageHead from "@/components/Layout/PageHead";
import {
  NARROW_LAYOUT_BREAKPOINT_PX,
  TABS_HEADER_HEIGHT_PX,
} from "@/components/Layout/constants";
import CollapsiblePanelLayout, {
  DetailsPanelToggle,
  PANEL_WIDTH_PX,
} from "@/components/CollapsiblePanelLayout";
import LoadingSpinner from "@/components/LoadingSpinner";
import Markdown from "@/components/Markdown/Markdown";
import ReviewCommentPopover from "@/components/Reviews/ReviewCommentPopover";
import EditRevisionDescriptionModal from "@/components/Reviews/EditRevisionDescriptionModal";
import { useNotificationCenter } from "@/components/Notifications/useNotificationCenter";
import { useRefreshNotifications } from "@/components/Notifications/useRefreshNotifications";
import type {
  InboxResponse,
  ReviewEngine,
  ReviewRequestView,
} from "@/components/Notifications/types";
import ReviewChanges, {
  ReviewChangesCopyAs,
} from "@/components/ReviewRequests/ReviewChanges";
import ReviewRail, {
  type CommentFocus,
  type RailTab,
} from "@/components/ReviewRequests/ReviewRail";
import ReviewsTable, {
  ReviewSummary,
} from "@/components/ReviewRequests/ReviewsSection";
import { useReviewRequests } from "@/components/ReviewRequests/useReviewActivity";
import {
  reviewEndpoints,
  type ReviewEndpoints,
} from "@/components/ReviewRequests/useReviewTarget";
import {
  entityNoun,
  entityRoute,
  reviewApiPath,
  reviewRows,
  reviewPath,
  statusColor,
  statusLabel,
} from "@/components/ReviewRequests/utils";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import { TextField } from "@/ui/TextField";
import {
  DropdownMenu,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import Table, { TableBody, TableCell, TableRow } from "@/ui/Table";

const ACTIVE = ["draft", "pending-review", "approved", "changes-requested"];
const IN_REVIEW = ["pending-review", "approved", "changes-requested"];

function parseRoute(
  engine: string | string[] | undefined,
  ref: string | string[] | undefined,
): { engine: ReviewEngine; ref: string } | null {
  const parts = (Array.isArray(ref) ? ref : ref ? [ref] : []).map((p) =>
    decodeURIComponent(p),
  );
  if (engine === "feature" && parts.length >= 2) {
    return { engine, ref: `${parts[0]}:${parts[1]}` };
  }
  if ((engine === "feature" || engine === "generic") && parts.length === 1) {
    return { engine, ref: parts[0] };
  }
  return null;
}

// Beside the title, centred on its line.
const titleInline = {
  verticalAlign: "top",
  height: "var(--heading-line-height-7)",
  lineHeight: 0,
} as const;

function Section({
  title,
  aside,
  action,
  target,
  children,
}: {
  title: string;
  aside?: string;
  action?: React.ReactNode;
  target?: string;
  children: React.ReactNode;
}) {
  return (
    <Box mb="6" data-review-target={target}>
      <Flex align="center" gap="2" mb="3" style={{ minHeight: 28 }}>
        <Heading as="h3" size="md" weight="semibold">
          {title}
        </Heading>
        {aside && (
          <Text size="md" color="text-low">
            {aside}
          </Text>
        )}
        {action && <Box ml="auto">{action}</Box>}
      </Flex>
      {children}
    </Box>
  );
}

function publishedLine(live: ReviewRequestView["liveNow"]) {
  const when = live.datePublished ?? live.dateUpdated;
  return (
    <>
      Published
      {live.version !== null && (
        <>
          {" "}
          <Text weight="semibold" color="text-high">
            v{live.version}
          </Text>
        </>
      )}
      {[
        live.publishedBy?.name ? `by ${live.publishedBy.name}` : null,
        when ? formatShortAgo(new Date(when)) : null,
      ]
        .filter(Boolean)
        .map((part) => ` · ${part}`)
        .join("")}
    </>
  );
}

// What's live, as a compact reference card under the changes.
function LiveNow({ view }: { view: ReviewRequestView }) {
  const live = view.liveNow;
  if (live.version === null && !live.summary && !live.dateUpdated) {
    return (
      <Text size="sm" color="text-low">
        Not published yet
      </Text>
    );
  }
  return (
    <Table variant="surface" size="sm">
      <TableBody>
        <TableRow style={{ background: "var(--gray-a2)" }}>
          <TableCell colSpan={3}>
            <Flex align="center" gap="4" wrap="wrap">
              <Text size="sm" color="text-mid">
                {publishedLine(live)}
              </Text>
              {live.defaultValue !== null && (
                <Flex align="center" gap="2">
                  <Text size="sm" color="text-mid">
                    Default value
                  </Text>
                  <Text size="sm" mono>
                    {live.defaultValue}
                  </Text>
                </Flex>
              )}
              {live.summary && (
                <Text size="sm" color="text-mid">
                  {live.summary}
                </Text>
              )}
            </Flex>
          </TableCell>
        </TableRow>
        {live.environments.map((env) => (
          <TableRow key={env.id}>
            <TableCell style={{ width: 160 }}>
              <Text size="sm" weight="medium">
                {env.id}
              </Text>
            </TableCell>
            <TableCell style={{ width: 70 }}>
              <Badge
                label={env.enabled ? "On" : "Off"}
                color={env.enabled ? "green" : "gray"}
                size="xs"
              />
            </TableCell>
            <TableCell>
              <Text size="sm" color="text-mid">
                {env.rules}
              </Text>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

// "draft v23 based on v22", or "draft v4 · live is v5" once live has moved on.
function draftLine(view: ReviewRequestView): string {
  const { draft, base } = view.versions;
  const live = view.versions.live ?? view.liveNow.version;
  const name = `draft v${draft ?? "?"}`;
  if (base !== null && (live === null || base === live)) {
    return `${name} based on v${base}`;
  }
  return live !== null ? `${name} · live is v${live}` : name;
}

function ReviewPage({
  engine,
  refKey,
}: {
  engine: ReviewEngine;
  refKey: string;
}) {
  const { data, error, mutate } = useApi<{ review: ReviewRequestView }>(
    reviewApiPath(engine, refKey),
  );
  const refreshNotifications = useRefreshNotifications();
  const refresh = async () => {
    await Promise.all([mutate(), refreshNotifications()]);
  };
  if (error) {
    return (
      <Box p="5">
        <Callout status="error">{error.message}</Callout>
      </Box>
    );
  }
  if (!data) return <LoadingSpinner />;
  return (
    <ReviewContent
      view={data.review}
      engine={engine}
      refKey={refKey}
      endpoints={reviewEndpoints(engine, refKey)}
      refresh={refresh}
    />
  );
}

function ReviewContent({
  view,
  engine,
  refKey,
  endpoints,
  refresh,
}: {
  view: ReviewRequestView;
  engine: ReviewEngine;
  refKey: string;
  endpoints: ReviewEndpoints;
  refresh: () => Promise<void>;
}) {
  const router = useRouter();
  const { apiCall } = useAuth();
  const { userId } = useUser();
  const { data: inbox } = useApi<InboxResponse>("/reviews/inbox");
  const requests = useReviewRequests(view);

  const [editingTitle, setEditingTitle] = useState<string | null>(null);
  const [editDescription, setEditDescription] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const anchor = parseAnchor(
    typeof router.query.anchor === "string" ? router.query.anchor : null,
  );
  // A comment deep link: ?comment=<id>, ?anchor=comment:<id> or #comment-<id>.
  const [focus, setFocus] = useState<CommentFocus | null>(() => {
    const id =
      typeof router.query.comment === "string"
        ? router.query.comment
        : anchor?.type === "comment"
          ? anchor.id
          : null;
    return id ? { id, nonce: 1 } : null;
  });
  const [railTab, setRailTab] = useState<RailTab>(
    anchor || focus ? "comments" : "request",
  );
  const setAnchor = (next: ReviewAnchor | null) => {
    const query = omit(router.query, "anchor");
    void router.replace(
      {
        pathname: router.pathname,
        query: next ? { ...query, anchor: encodeAnchor(next) } : query,
      },
      undefined,
      { shallow: true, scroll: false },
    );
  };

  // As on the experiment page: the open state is remembered; narrow, the
  // panel opens only on request, over the content.
  const [panelOpen, setPanelOpen] = useLocalStorage(
    "review-details-panel-open",
    true,
  );
  const [panelWidth, setPanelWidth] = useLocalStorage(
    "review-details-panel-width",
    PANEL_WIDTH_PX,
  );
  const narrow = useMediaQuery(`(max-width: ${NARROW_LAYOUT_BREAKPOINT_PX}px)`);
  const [openWhileNarrow, setOpenWhileNarrow] = useState(false);
  useEffect(() => setOpenWhileNarrow(false), [narrow]);
  const [panelShown, setPanelShown]: [boolean, (open: boolean) => void] = narrow
    ? [openWhileNarrow, setOpenWhileNarrow]
    : [panelOpen, setPanelOpen];
  // The toggle is a fresh start: a width dragged out earlier is forgotten.
  const togglePanel = (open: boolean) => {
    setPanelWidth(PANEL_WIDTH_PX);
    setPanelShown(open);
  };
  const showComments = () => {
    setPanelShown(true);
    setRailTab("comments");
  };
  const openComment = (id: string) => {
    showComments();
    setFocus((prev) => ({ id, nonce: (prev?.nonce ?? 0) + 1 }));
  };
  useEffect(() => {
    const hash = window.location.hash.match(/^#comment-(.+)$/);
    if (hash) openComment(decodeURIComponent(hash[1]));
    else if (focus) showComments();
    // On arrival only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const noun = entityNoun(
    view.parent?.type ?? (engine === "feature" ? "feature" : undefined),
  );
  const parentHref = entityRoute(view.parent);
  const title = view.title || view.name;
  const active = ACTIVE.includes(view.status);

  const items = inbox?.items ?? [];
  const index = items.findIndex((i) => i.engine === engine && i.ref === refKey);
  const go = (delta: number) => {
    const next = items[index + delta];
    if (next) router.push(reviewPath(next.engine, next.ref));
  };

  const myVerdict = view.verdicts.some((v) => v.userId === userId && !v.stale);
  const canRecall =
    view.permissions.canManageAsks && IN_REVIEW.includes(view.status);
  const canDiscard = view.permissions.canManageAsks && active;
  // Review leads for whoever it's asked of; for everyone else it's secondary.
  const lane = index >= 0 ? items[index].lane : null;
  const reviewAskedOfMe =
    lane === "need" ||
    lane === "again" ||
    view.reviewers.some(
      (r) => r.type === "user" && r.userId === userId && r.state === "awaiting",
    );
  const rows = reviewRows(view);
  const lastActivity = [
    index >= 0 ? items[index].lastActivityAt : null,
    view.opened,
    ...view.comments.map((c) => c.dateCreated),
    ...requests.map((r) => r.date),
  ]
    .filter((d): d is string => !!d)
    .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())
    .at(0);

  const post = (url: string, body?: string) => async () => {
    setActionError(null);
    try {
      await apiCall(url, { method: "POST", ...(body ? { body } : {}) });
      await refresh();
    } catch (e) {
      setActionError((e as Error).message);
    }
  };

  const saveTitle = async () => {
    const next = (editingTitle ?? "").trim();
    setEditingTitle(null);
    if (!next || next === title) return;
    await apiCall(endpoints.title.url, {
      method: endpoints.title.method,
      body: endpoints.title.body(next),
    });
    await refresh();
  };

  return (
    <Box
      mx="auto"
      width="100%"
      style={{ maxWidth: "var(--page-content-max-width)" }}
    >
      <PageHead
        breadcrumb={[
          { display: "Reviews", href: "/reviews" },
          {
            display: view.parent?.name || view.name,
            href: parentHref ?? undefined,
          },
          { display: `Revision ${view.versions.draft ?? ""}`.trim() },
        ]}
      />
      <Box px="5" pt="4">
        <Flex align="start" justify="between" gap="5">
          {editingTitle !== null ? (
            <Box style={{ minWidth: 320 }}>
              <TextField
                autoFocus
                size="lg"
                value={editingTitle}
                onChange={(e) => setEditingTitle(e.target.value)}
                onBlur={saveTitle}
                onKeyDown={(e) => {
                  if (e.key === "Enter") saveTitle();
                  if (e.key === "Escape") setEditingTitle(null);
                }}
              />
            </Box>
          ) : (
            // Raised so the title's x-height centres on the buttons' text.
            <Box mt="-3px" minWidth="0">
              <Heading
                as="h1"
                size="2xl"
                weight="medium"
                color="text-high"
                overflowWrap="anywhere"
              >
                {title}
                {view.permissions.canManageAsks && active && (
                  <>
                    {/* Keeps the pencil on the title's last line. */}
                    {"\u2060"}
                    <Flex
                      as="span"
                      display="inline-flex"
                      align="center"
                      style={titleInline}
                    >
                      <IconButton
                        variant="ghost"
                        color="violet"
                        radius="full"
                        size="1"
                        ml="2"
                        aria-label="Edit title"
                        onClick={() => setEditingTitle(title)}
                      >
                        <PiPencilSimple size={16} />
                      </IconButton>
                    </Flex>
                  </>
                )}
                <Flex
                  as="span"
                  display="inline-flex"
                  align="center"
                  style={titleInline}
                >
                  <Box as="span" ml="3" position="relative" top="2px">
                    <Badge
                      label={statusLabel(view.status)}
                      color={statusColor(view.status)}
                      variant="solid"
                      radius="full"
                    />
                  </Box>
                </Flex>
              </Heading>
            </Box>
          )}
          <Flex
            align="center"
            gap="4"
            flexShrink="0"
            minHeight="var(--space-6)"
          >
            {index >= 0 && (
              <Flex align="center" gap="2">
                <IconButton
                  variant="ghost"
                  color="gray"
                  size="1"
                  aria-label="Previous review"
                  disabled={index === 0}
                  onClick={() => go(-1)}
                >
                  <PiCaretLeft />
                </IconButton>
                <Text size="sm" color="text-mid">
                  {index + 1} of {items.length}
                </Text>
                <IconButton
                  variant="ghost"
                  color="gray"
                  size="1"
                  aria-label="Next review"
                  disabled={index === items.length - 1}
                  onClick={() => go(1)}
                >
                  <PiCaretRight />
                </IconButton>
              </Flex>
            )}
            {IN_REVIEW.includes(view.status) &&
              (view.permissions.canReview || view.permissions.canComment) && (
                <ReviewCommentPopover
                  submitUrl={endpoints.submitUrl}
                  onSubmit={
                    engine === "generic"
                      ? async (decision, comment) => {
                          await apiCall(`${endpoints.base}/review`, {
                            method: "POST",
                            body: JSON.stringify({ decision, comment }),
                          });
                        }
                      : undefined
                  }
                  isBlockedContributor={!view.permissions.canReview}
                  storageKey={`review-draft:${engine}:${refKey}`}
                  onSuccess={() => refresh()}
                  trigger={
                    <Button
                      variant={reviewAskedOfMe ? "solid" : "outline"}
                      icon={<PiCaretDown />}
                      iconPosition="right"
                    >
                      Review
                    </Button>
                  }
                />
              )}
            {(canRecall || myVerdict || canDiscard) && (
              <DropdownMenu
                menuPlacement="end"
                trigger={<MoreMenuTrigger label="More actions" size="lg" />}
              >
                {canRecall && (
                  <DropdownMenuItem
                    onClick={post(`${endpoints.base}/recall-review`)}
                  >
                    Return to draft state
                  </DropdownMenuItem>
                )}
                {myVerdict && (
                  <DropdownMenuItem
                    onClick={post(`${endpoints.base}/undo-review`)}
                  >
                    Retract review
                  </DropdownMenuItem>
                )}
                {canDiscard && (
                  <DropdownMenuItem
                    color="red"
                    confirmation={{
                      confirmationTitle: "Discard draft?",
                      cta: "Discard",
                      ctaColor: "red",
                      submit: post(
                        endpoints.discard,
                        engine === "generic" ? "{}" : undefined,
                      ),
                    }}
                  >
                    Discard draft
                  </DropdownMenuItem>
                )}
              </DropdownMenu>
            )}
          </Flex>
        </Flex>
        <Flex align="center" justify="between" gap="4" wrap="wrap" py="3">
          <Text color="text-mid">
            {noun}{" "}
            <Text weight="semibold" color="text-high">
              {view.parent?.name || view.name}
            </Text>{" "}
            · {draftLine(view)}
          </Text>
          <Flex align="center">
            <Text color="text-mid">
              {[
                view.opened ? `Opened ${date(view.opened)}` : null,
                lastActivity
                  ? `Updated ${formatShortAgo(new Date(lastActivity))}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            <DetailsPanelToggle open={panelShown} setOpen={togglePanel} />
          </Flex>
        </Flex>
        {actionError && (
          <HelperText status="error" mb="3">
            {actionError}
          </HelperText>
        )}
      </Box>
      <Separator size="4" />

      <CollapsiblePanelLayout
        open={panelShown}
        top={TABS_HEADER_HEIGHT_PX}
        width={panelWidth}
        onWidthChange={setPanelWidth}
        onCollapse={() => setPanelShown(false)}
        panel={
          <ReviewRail
            view={view}
            endpoints={endpoints}
            mutate={refresh}
            tab={railTab}
            setTab={setRailTab}
            anchor={anchor}
            clearAnchor={() => setAnchor(null)}
            requests={requests}
            focus={focus}
          />
        }
      >
        <Box px="5" pt="5" pb="6">
          {rows.length > 0 && (
            <Section title="Reviews" action={<ReviewSummary rows={rows} />}>
              <ReviewsTable rows={rows} onOpenComment={openComment} />
            </Section>
          )}
          <Section
            title="Description"
            action={
              view.permissions.canManageAsks && active ? (
                <IconButton
                  variant="ghost"
                  color="gray"
                  size="1"
                  radius="full"
                  aria-label="Edit description"
                  onClick={() => setEditDescription(true)}
                >
                  <PiPencilSimple />
                </IconButton>
              ) : undefined
            }
          >
            {view.description ? (
              <Markdown>{view.description}</Markdown>
            ) : (
              <Text color="text-low">No description</Text>
            )}
          </Section>
          <Section
            title="Changes"
            target="changes"
            aside={
              view.versions.base !== null && view.versions.draft !== null
                ? `v${view.versions.base} → v${view.versions.draft}`
                : undefined
            }
            action={
              <ReviewChangesCopyAs
                view={view}
                entityName={view.parent?.name || view.name}
                entityNoun={noun}
              />
            }
          >
            <ReviewChanges
              view={view}
              entityName={view.parent?.name || view.name}
              entityNoun={noun}
              anchor={anchor}
              onComment={(next) => {
                setAnchor(next);
                showComments();
              }}
            />
          </Section>
          <Section title="Live now">
            {view.divergence && (
              <Callout status="warning" size="sm" mb="3">
                Live changed after this draft was created.
              </Callout>
            )}
            <LiveNow view={view} />
          </Section>
        </Box>
      </CollapsiblePanelLayout>

      {editDescription && (
        <EditRevisionDescriptionModal
          initialValue={view.description}
          close={() => setEditDescription(false)}
          onSubmit={async (value) => {
            await apiCall(endpoints.description.url, {
              method: endpoints.description.method,
              body: endpoints.description.body(value),
            });
            await refresh();
          }}
        />
      )}
    </Box>
  );
}

export default function ReviewRequestPage() {
  const router = useRouter();
  const enabled = useNotificationCenter();
  const parsed = parseRoute(router.query.engine, router.query.ref);
  if (!enabled) {
    return (
      <Box p="4" style={{ maxWidth: 800, margin: "0 auto" }}>
        <Callout status="info">Reviews are not available.</Callout>
      </Box>
    );
  }
  if (!router.isReady) return <LoadingSpinner />;
  if (!parsed) {
    return (
      <Box p="5">
        <Callout status="error">Unknown review.</Callout>
      </Box>
    );
  }
  return (
    <ReviewPage
      key={`${parsed.engine}:${parsed.ref}`}
      engine={parsed.engine}
      refKey={parsed.ref}
    />
  );
}

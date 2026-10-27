import { useState } from "react";
import { useRouter } from "next/router";
import omit from "lodash/omit";
import { Box, Flex, Grid, IconButton } from "@radix-ui/themes";
import {
  PiCaretDown,
  PiCaretLeft,
  PiCaretRight,
  PiDotsThreeVertical,
  PiPencilSimple,
} from "react-icons/pi";
import { formatShortAgo } from "shared/dates";
import { encodeAnchor, parseAnchor } from "shared/enterprise";
import type { ReviewAnchor } from "shared/validators";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import PageHead from "@/components/Layout/PageHead";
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
import ReviewChanges from "@/components/ReviewRequests/ReviewChanges";
import ReviewRail, {
  type RailTab,
} from "@/components/ReviewRequests/ReviewRail";
import { reviewEndpoints } from "@/components/ReviewRequests/useReviewTarget";
import {
  entityNoun,
  entityRoute,
  reviewApiPath,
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
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";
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

function Section({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: string;
  children: React.ReactNode;
}) {
  return (
    <Box mb="5" pb="5" style={{ borderBottom: "1px solid var(--gray-a4)" }}>
      <Flex align="baseline" gap="2" mb="2">
        <Heading as="h3" size="xs" weight="semibold">
          {title}
        </Heading>
        {aside && (
          <Text size="sm" color="text-mid">
            {aside}
          </Text>
        )}
      </Flex>
      {children}
    </Box>
  );
}

function publishedLine(live: ReviewRequestView["liveNow"]): string {
  const when = live.datePublished ?? live.dateUpdated;
  return [
    live.version !== null ? `Published v${live.version}` : "Published",
    live.publishedBy?.name ? `by ${live.publishedBy.name}` : null,
    when ? formatShortAgo(new Date(when)) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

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
    <Flex direction="column" gap="2">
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
      {live.summary && <Text size="sm">{live.summary}</Text>}
      {live.environments.length > 0 && (
        <Table variant="surface" size="sm">
          <TableBody>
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
      )}
    </Flex>
  );
}

function ReviewPage({
  engine,
  refKey,
}: {
  engine: ReviewEngine;
  refKey: string;
}) {
  const router = useRouter();
  const { apiCall } = useAuth();
  const { userId } = useUser();
  const { data, error, mutate } = useApi<{ review: ReviewRequestView }>(
    reviewApiPath(engine, refKey),
  );
  const { data: inbox } = useApi<InboxResponse>("/reviews/inbox");
  const endpoints = reviewEndpoints(engine, refKey);
  const refreshNotifications = useRefreshNotifications();

  const [editingTitle, setEditingTitle] = useState<string | null>(null);
  const [editDescription, setEditDescription] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const anchor = parseAnchor(
    typeof router.query.anchor === "string" ? router.query.anchor : null,
  );
  const [railTab, setRailTab] = useState<RailTab>(
    anchor ? "comments" : "request",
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
  const view = data.review;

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
    <Box className="pagecontents" px="5" pt="4" pb="6">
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
      <Flex align="center" gap="2" mb="4" wrap="wrap">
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
          <Flex align="center" gap="1" minWidth="0">
            <Heading as="h1" size="xl">
              {title}
            </Heading>
            {view.permissions.canManageAsks && active && (
              <IconButton
                variant="ghost"
                color="gray"
                size="1"
                aria-label="Edit title"
                onClick={() => setEditingTitle(title)}
              >
                <PiPencilSimple />
              </IconButton>
            )}
          </Flex>
        )}
        <Badge
          label={statusLabel(view.status)}
          color={statusColor(view.status)}
        />
        <Flex align="center" gap="2" ml="auto">
          {index >= 0 && (
            <Flex align="center" gap="1">
              <IconButton
                variant="ghost"
                color="gray"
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
                  <Button icon={<PiCaretDown />} iconPosition="right">
                    Review
                  </Button>
                }
              />
            )}
          {(canRecall || myVerdict || canDiscard) && (
            <DropdownMenu
              menuPlacement="end"
              trigger={
                <IconButton variant="ghost" color="gray" aria-label="More">
                  <PiDotsThreeVertical />
                </IconButton>
              }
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
      {actionError && (
        <HelperText status="error" mb="3">
          {actionError}
        </HelperText>
      )}

      <Grid columns={{ initial: "1", md: "minmax(0, 1fr) 340px" }} gap="6">
        <Box minWidth="0">
          <Section title="Description">
            <Flex align="start" gap="1">
              <Box flexGrow="1" minWidth="0">
                {view.description ? (
                  <Markdown>{view.description}</Markdown>
                ) : (
                  <Text color="text-low">No description</Text>
                )}
              </Box>
              {view.permissions.canManageAsks && active && (
                <IconButton
                  variant="ghost"
                  color="gray"
                  size="1"
                  aria-label="Edit description"
                  onClick={() => setEditDescription(true)}
                >
                  <PiPencilSimple />
                </IconButton>
              )}
            </Flex>
          </Section>
          <Section title="Live now">
            <LiveNow view={view} />
            {view.divergence && (
              <Callout status="warning" size="sm" mt="2">
                Live changed after this draft was created.
              </Callout>
            )}
          </Section>
          <Section
            title="Changes"
            aside={
              view.versions.base !== null && view.versions.draft !== null
                ? `v${view.versions.base} → v${view.versions.draft}`
                : undefined
            }
          >
            <ReviewChanges
              view={view}
              entityName={view.parent?.name || view.name}
              entityNoun={noun}
              anchor={anchor}
              onComment={(next) => {
                setAnchor(next);
                setRailTab("comments");
              }}
            />
          </Section>
        </Box>
        <Box
          pl={{ initial: "0", md: "5" }}
          style={{ borderLeft: "1px solid var(--gray-a5)" }}
        >
          <ReviewRail
            view={view}
            endpoints={endpoints}
            mutate={refresh}
            tab={railTab}
            setTab={setRailTab}
            anchor={anchor}
            clearAnchor={() => setAnchor(null)}
          />
        </Box>
      </Grid>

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

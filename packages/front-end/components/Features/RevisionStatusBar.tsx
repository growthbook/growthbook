import { ReactNode, useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import {
  PiArrowRight,
  PiCaretDown,
  PiClockFill,
  PiLockSimple,
  PiPencil,
  PiProhibit,
} from "react-icons/pi";
import { datetime } from "shared/dates";
import {
  isOpenUserDraft,
  isRevisionEditLockedBySchedule,
  isScheduledPublishLockActive,
} from "shared/enterprise";
import { FeatureInterface } from "shared/types/feature";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import { MinimalFeatureRevisionInterface } from "shared/validators";
import { canDiscardFeatureDraftControl } from "shared/permissions";
import {
  autoMerge,
  fillRevisionFromFeature,
  filterEnvironmentsByFeature,
  liveRevisionFromFeature,
} from "shared/util";
import {
  featureToFeatureRevisionDiffInput,
  mergeResultToDiffInput,
  revisionToFeatureRevisionDiffInput,
  useFeatureRevisionDiff,
} from "@/hooks/useFeatureRevisionDiff";
import { useFeatureRevisions } from "@/hooks/useFeatureRevisions";
import { useEnvironments } from "@/services/features";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import DiscardDraftModal from "@/components/Reviews/DiscardDraftModal";
import RevisionStatusBadge from "@/components/Reviews/RevisionStatusBadge";
import Button from "@/ui/Button";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Heading from "@/ui/Heading";
import { getRevisionStatus } from "@/services/revisionStatus";
import RevisionStatusBarView from "@/components/Reviews/RevisionStatusBarView";
import useApi from "@/hooks/useApi";
import { Popover } from "@/ui/Popover";
import BottomSheet from "@/ui/BottomSheet";
import useMediaQuery from "@/hooks/useMediaQuery";
import { SMALL_PHONE_QUERY } from "@/components/Layout/constants";
import type { ReviewRequestView } from "@/components/Notifications/types";
import {
  reviewApiPath,
  reviewTodoSummary,
} from "@/components/ReviewRequests/utils";
import { useRefetchOnChange } from "@/components/ReviewRequests/useRefetchOnChange";
import ReviewPublishPanel from "@/components/ReviewRequests/ReviewPublishPanel";
import { FeatureChangeSummary } from "@/components/ReviewRequests/ChangeCards";
import scrollStyles from "@/components/ReviewRequests/ReviewScroll.module.scss";

/**
 * The viewed revision's state, fixed under the page's tabs: what it is, what
 * SDKs serve meanwhile, and what to do next.
 */
export default function RevisionStatusBar({
  baseFeature,
  revision,
  revisionList,
  setTab,
  setVersion,
  mutate,
}: {
  // The live feature.
  baseFeature: FeatureInterface;
  // The one being viewed.
  revision: FeatureRevisionInterface;
  revisionList: MinimalFeatureRevisionInterface[];
  setTab: (tab: "review") => void;
  setVersion: (version: number) => void;
  mutate: () => Promise<unknown>;
}) {
  const { apiCall } = useAuth();
  const { userId } = useUser();
  const permissionsUtil = usePermissionsUtil();
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const liveVersion = baseFeature.version;
  const status = getRevisionStatus({ revision, liveVersion, revisionList });

  // What publishing would change, counted as the review tab lists it: the
  // draft merged onto live, so live's edits since the draft's base don't count
  // as the draft's. The raw draft stands in until both revisions load.
  const isDraft = status === "draft" || status === "scheduled";
  const allEnvironments = useEnvironments();
  const { get: getRevision } = useFeatureRevisions(
    baseFeature.id,
    isDraft ? [revision.baseVersion, liveVersion] : [],
  );
  const baseRevision = getRevision(revision.baseVersion);
  const liveRevision = getRevision(liveVersion);
  const liveInput = useMemo(
    () => featureToFeatureRevisionDiffInput(baseFeature),
    [baseFeature],
  );
  const draftInput = useMemo(() => {
    if (!isDraft) return liveInput;
    if (baseRevision && liveRevision) {
      const merged = autoMerge(
        liveRevisionFromFeature(liveRevision, baseFeature),
        fillRevisionFromFeature(baseRevision, baseFeature),
        revision,
        filterEnvironmentsByFeature(allEnvironments, baseFeature).map(
          (e) => e.id,
        ),
        {},
      );
      if (merged.success)
        return mergeResultToDiffInput(merged.result, liveInput);
    }
    return revisionToFeatureRevisionDiffInput(revision, liveInput);
  }, [
    isDraft,
    baseRevision,
    liveRevision,
    revision,
    baseFeature,
    allEnvironments,
    liveInput,
  ]);
  const changeCount = useFeatureRevisionDiff({
    current: liveInput,
    draft: draftInput,
  }).length;

  // With no review needed, the draft publishes from here. Refetched on every
  // edit, since an edit can change whether review is needed.
  const { data: reviewData, mutate: mutateReview } = useApi<{
    review: ReviewRequestView;
  }>(reviewApiPath("feature", `${baseFeature.id}:${revision.version}`), {
    shouldRun: () => isDraft,
  });
  useRefetchOnChange(String(revision.dateUpdated), mutateReview);
  const view = reviewData?.review;
  const quickPublish =
    !!view && !view.publish.requiresReview && view.permissions.canPublish;
  const [publishOpen, setPublishOpen] = useState(false);
  // Closed once review is needed, so it doesn't reopen by itself later.
  if (publishOpen && !quickPublish) setPublishOpen(false);
  const phone = useMediaQuery(SMALL_PHONE_QUERY);
  const publishTrigger = (
    <Button icon={<PiCaretDown />} iconPosition="right">
      Publish
    </Button>
  );
  // A sheet pads its edges; its Changes half reaches them as the popover's does.
  const publishContent = (sheet: boolean) =>
    view ? (
      <Box>
        <Box
          p="4"
          mx={sheet ? "-4" : undefined}
          mt={sheet ? "-4" : undefined}
          style={{
            background: "var(--violet-a2)",
            borderBottom: "1px solid var(--gray-a5)",
          }}
        >
          <Flex align="center" justify="between" gap="3">
            <Heading as="h4" size="sm" mb="0">
              Changes
            </Heading>
            {sheet && (
              <Button variant="ghost" onClick={() => setPublishOpen(false)}>
                Done
              </Button>
            )}
          </Flex>
          <FeatureChangeSummary view={view} />
          <Button
            variant="outline"
            mt="4"
            style={{ width: "100%" }}
            onClick={() => setTab("review")}
          >
            Review full changes
          </Button>
        </Box>
        <Box p={sheet ? undefined : "4"} pt="4">
          <Heading as="h4" size="sm" mb="3">
            Publish
          </Heading>
          <ReviewPublishPanel
            view={view}
            refreshView={async () => {
              await Promise.all([mutateReview(), mutate()]);
            }}
            reviewTodo={reviewTodoSummary(view)}
            dateOnly
          />
        </Box>
      </Box>
    ) : null;

  if (!status) return null;

  const inReview =
    revision.status === "pending-review" ||
    revision.status === "changes-requested";
  const canDiscard =
    isDraft &&
    canDiscardFeatureDraftControl({
      permissions: permissionsUtil,
      feature: baseFeature,
      draft: revision,
      userId,
    });

  const drafts = revisionList.filter(isOpenUserDraft);
  const switchToLive = (
    <Link onClick={() => setVersion(liveVersion)}>Switch to live</Link>
  );
  // The live revision, named in the message and opened from it.
  const liveRevisionLink = (
    <Link
      underline="always"
      color="inherit"
      onClick={() => setVersion(liveVersion)}
    >
      Revision {liveVersion}
    </Link>
  );

  let icon: ReactNode;
  // Live needs no label: the message says what's pending.
  let label: string | null = null;
  let message: ReactNode;
  let actions: ReactNode = null;
  if (isDraft) {
    actions = (
      <>
        {canDiscard ? (
          <Button
            variant="outline"
            color="red"
            onClick={() => setConfirmDiscard(true)}
          >
            Discard draft
          </Button>
        ) : null}
        {quickPublish ? (
          phone ? (
            <BottomSheet
              open={publishOpen}
              onOpenChange={setPublishOpen}
              title="Publish"
              trigger={publishTrigger}
            >
              {publishContent(true)}
            </BottomSheet>
          ) : (
            <Popover
              open={publishOpen}
              onOpenChange={setPublishOpen}
              side="bottom"
              align="end"
              showArrow={false}
              maxHeight="70vh"
              contentClassName={scrollStyles.publishPopover}
              contentStyle={{ padding: 0, width: 350 }}
              trigger={publishTrigger}
              content={publishContent(false)}
            />
          )
        ) : (
          <Button
            icon={<PiArrowRight />}
            iconPosition="right"
            onClick={() => setTab("review")}
          >
            Review &amp; publish
          </Button>
        )}
      </>
    );
    if (status === "scheduled" && revision.scheduledPublishAt) {
      const editsLocked = isRevisionEditLockedBySchedule(revision);
      const lockClauses = [
        editsLocked ? "edits are locked" : null,
        isScheduledPublishLockActive(revision) &&
        revision.scheduledPublishLockOthers
          ? "publishing other drafts is locked"
          : null,
      ].filter((c): c is string => c !== null);
      icon = lockClauses.length ? <PiLockSimple /> : <PiClockFill />;
      label = editsLocked ? "Draft · locked" : "Draft · scheduled";
      message = (
        <>
          Publishes {datetime(revision.scheduledPublishAt)}
          {inReview ? " once approved" : ""}
          {lockClauses.length ? `; ${lockClauses.join(" and ")}` : ""}.
        </>
      );
    } else {
      icon = <PiPencil />;
      label = "Draft · not live";
      message = (
        <>
          {changeCount
            ? `${changeCount} unpublished change${changeCount === 1 ? "" : "s"}.`
            : "No changes yet."}{" "}
          SDKs keep serving {liveRevisionLink} until you publish.
        </>
      );
    }
  } else if (status === "discarded") {
    icon = <PiProhibit />;
    label = "Discarded";
    message = "This revision was never published.";
    actions = switchToLive;
  } else if (status === "held") {
    icon = <PiClockFill />;
    label = "Held · not live";
    message = (
      <>Its ramp schedule will publish it. SDKs serve {liveRevisionLink}.</>
    );
    actions = switchToLive;
  } else if (status === "superseded") {
    icon = <PiLockSimple />;
    label = "Published · not live";
    message = <>SDKs serve {liveRevisionLink}.</>;
    actions = switchToLive;
  } else {
    icon = <PiPencil />;
    message =
      drafts.length === 1
        ? "This Feature Flag has a draft."
        : `This Feature Flag has ${drafts.length} drafts.`;
    actions =
      drafts.length === 1 ? (
        <Link onClick={() => setVersion(drafts[0].version)}>
          Switch to draft
        </Link>
      ) : (
        <DropdownMenu
          variant="soft"
          menuPlacement="end"
          trigger={
            <Link>
              <Flex align="center" gap="1">
                Switch to draft
                <PiCaretDown />
              </Flex>
            </Link>
          }
        >
          {drafts.map((d) => (
            <DropdownMenuItem
              key={d.version}
              onClick={() => setVersion(d.version)}
            >
              <Flex align="center" justify="between" gap="4" width="100%">
                <Text truncate>
                  Revision {d.version}
                  {d.title ? ` · ${d.title}` : ""}
                </Text>
                <RevisionStatusBadge revision={d} liveVersion={liveVersion} />
              </Flex>
            </DropdownMenuItem>
          ))}
        </DropdownMenu>
      );
  }

  return (
    <>
      <RevisionStatusBarView
        draft={isDraft}
        icon={icon}
        label={label}
        badge={
          isDraft && revision.status !== "draft" ? (
            <RevisionStatusBadge
              revision={revision}
              liveVersion={liveVersion}
            />
          ) : null
        }
        message={message}
        actions={actions}
      />
      {confirmDiscard ? (
        <DiscardDraftModal
          trackingEventModalType="discard-feature-revision"
          close={() => setConfirmDiscard(false)}
          discard={async () => {
            try {
              await apiCall(
                `/feature/${baseFeature.id}/${revision.version}/discard`,
                { method: "POST" },
              );
              setVersion(liveVersion);
            } finally {
              await mutate();
            }
          }}
        />
      ) : null}
    </>
  );
}

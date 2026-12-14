import { ComponentProps, ReactNode } from "react";
import clsx from "clsx";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { PiClockCounterClockwise } from "react-icons/pi";
import { REVIEW_REQUESTED_STATUSES } from "shared/validators";
import useStackedTitleBar from "@/hooks/useStackedTitleBar";
import useMediaQuery from "@/hooks/useMediaQuery";
import Badge from "@/ui/Badge";
import Tooltip from "@/ui/Tooltip";
import { DropdownMenu, MoreMenuTrigger } from "@/ui/DropdownMenu";
import { Tabs, TabsList } from "@/ui/Tabs";
import { PageBleed } from "@/components/Layout/PageFrame";
import {
  DETAILS_TOGGLE_OVERHANG_PX,
  DetailsPanelToggle,
  PANEL_WIDTH_PX,
} from "@/components/CollapsiblePanelLayout";
import { revisionStatusLabel } from "@/components/Reviews/RevisionStatusBadge";
import { useTabsRow } from "@/components/Layout/pageTopOffset";
import { revealsQuickEdit } from "@/components/Experiment/TabbedPage/QuickEditButton";
import EditableTitle, { TitleBadges } from "@/components/Layout/EditableTitle";
import { SMALL_PHONE_QUERY } from "@/components/Layout/constants";
import styles from "./DetailsPageHeader.module.scss";

// The header and tab row of a page built on the details panel.

// The details toggle's room at the row's end: its gap, and the part of its
// 34px box short of the overhang.
const DETAILS_TOGGLE_ROOM = `(var(--space-2) + ${34 - DETAILS_TOGGLE_OVERHANG_PX}px)`;

// The revision picker starts at the details panel's default edge.
function revisionPickerWidth(detailsToggle: boolean) {
  const toggle = detailsToggle ? ` - ${DETAILS_TOGGLE_ROOM}` : "";
  return `max(240px, calc(${PANEL_WIDTH_PX}px - var(--page-padding)${toggle}))`;
}

// White over the page's violet, which only the content column below shows,
// from the side nav to the window, its content on the page's edges.
export function DetailsPageTitleBar({
  title,
  name = "",
  renameTarget = "",
  onRename = null,
  renameBlockedReason = null,
  stagesRename = false,
  nameChanged = false,
  onRenamingChange,
  badges,
  actions,
  aside,
  menu,
  children,
}: {
  title: ReactNode;
  // What renaming starts from.
  name?: string;
  // What a rename writes to, e.g. the record and revision in view; an open
  // rename closes when it changes.
  renameTarget?: string;
  // The title's hover pencil, as the experiment page's; none without one.
  onRename?: ((name: string) => Promise<void>) | null;
  renameBlockedReason?: string | null;
  // While the page is being edited, so the save bar saves the name.
  stagesRename?: boolean;
  nameChanged?: boolean;
  onRenamingChange?: (renaming: boolean) => void;
  // Beside the title; on a phone, on a line of their own above the actions.
  badges?: ReactNode;
  // The page's buttons, e.g. New draft: after the title, or under it when
  // they don't fit side by side or on a phone.
  actions?: ReactNode;
  // Before the actions, or short of room, on a row of its own above them
  // and the menu, e.g. the experiment page's dates.
  aside?: ReactNode;
  // After the actions, or at the top right once they wrap under the title.
  menu?: ReactNode;
  // Under the title row, e.g. an archived notice.
  children?: ReactNode;
}) {
  const titleBarRef = useStackedTitleBar();
  // A phone's own layout; wider, even narrow, the title lays out as on desktop.
  const phone = useMediaQuery(SMALL_PHONE_QUERY);
  const lineBadges = phone && badges ? badges : null;
  return (
    <PageBleed
      // Its background, which the app header over it takes too (global.scss).
      data-header-bg="panel"
      style={{
        position: "relative",
        // From the app header down: it holds the page's top padding itself.
        marginTop: "calc(-1 * var(--page-top-padding))",
        paddingTop: "var(--page-top-padding)",
        paddingBottom: "var(--space-2)",
      }}
    >
      <Flex
        align="start"
        gap="4"
        mt={{ initial: "-2", sm: "0" }}
        className="details-title-bar"
        ref={titleBarRef}
      >
        {/* Narrow, the actions take a row of their own: the title sits
            nearer the header, and further from them. */}
        <Flex
          direction="row"
          align="start"
          justify="between"
          gapX="5"
          gapY={{ initial: "3", sm: "2" }}
          flexGrow="1"
          minWidth="0"
          className="details-title-row"
        >
          {/* Raised so the name's x-height centres on the buttons' text. */}
          <Flex
            align="center"
            mt="-3px"
            flexGrow={aside ? "0" : "1"}
            minWidth="0"
            className={clsx("details-title", onRename && revealsQuickEdit)}
          >
            <EditableTitle
              key={renameTarget}
              title={title}
              name={name}
              onRename={onRename}
              renameBlockedReason={renameBlockedReason}
              stagesRename={stagesRename}
              changed={nameChanged}
              onRenamingChange={onRenamingChange}
            >
              {badges && !phone ? <TitleBadges>{badges}</TitleBadges> : null}
            </EditableTitle>
          </Flex>
          {actions || aside || lineBadges ? (
            <Flex
              direction="row-reverse"
              wrap="wrap-reverse"
              align="center"
              gapX="4"
              gapY={lineBadges ? "3" : "2"}
              className="details-title-side"
              minHeight={lineBadges ? undefined : "var(--space-6)"}
              {...(lineBadges || (phone && actions)
                ? // Always under the title on a phone, the badges' line above
                  // the buttons, which span it.
                  { flexBasis: "100%", minWidth: "0" }
                : aside
                  ? // Takes what the title leaves; narrow, as much as it'd like,
                    // so it takes a row of its own rather than wrap beside it.
                    {
                      flexGrow: "1",
                      flexBasis: { initial: "auto", sm: "0" },
                      minWidth: "0",
                    }
                  : { flexShrink: "0" })}
            >
              {actions ? (
                // Ends over the revision picker: into the menu button's gap,
                // then back by a border as wide as a card's, which zoom rounds
                // the same way.
                <Flex
                  align="center"
                  className="details-title-buttons phone-full-width-buttons"
                  style={{
                    marginRight: -9,
                    borderRight: "1px solid transparent",
                  }}
                >
                  {actions}
                </Flex>
              ) : null}
              {lineBadges ? (
                // Close under the title; any aside at its other end.
                <Flex
                  align="center"
                  justify="between"
                  wrap="wrap"
                  gapX="3"
                  gapY="2"
                  flexBasis="100%"
                  minWidth="0"
                  mt="-1"
                  className="details-badge-line"
                >
                  <Flex
                    align="center"
                    gap="2"
                    wrap="wrap"
                    className="details-badges"
                  >
                    {lineBadges}
                  </Flex>
                  {aside ? (
                    <Flex
                      align="center"
                      minWidth="0"
                      ml="auto"
                      className="details-aside"
                    >
                      {aside}
                    </Flex>
                  ) : null}
                </Flex>
              ) : aside ? (
                <Flex align="center" minWidth="0" className="details-aside">
                  {aside}
                </Flex>
              ) : null}
            </Flex>
          ) : null}
        </Flex>
        {menu ? (
          <Flex
            align="center"
            height="var(--space-6)"
            flexShrink="0"
            className="details-title-menu"
          >
            {menu}
          </Flex>
        ) : null}
      </Flex>
      {children}
    </PageBleed>
  );
}

export function DetailsPageMenu({
  open,
  onOpenChange,
  disabledReason = null,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Why the menu is unavailable, shown on its disabled button.
  disabledReason?: string | null;
  children: ReactNode;
}) {
  const disabled = !!disabledReason;
  const menu = (
    <DropdownMenu
      trigger={
        <MoreMenuTrigger
          label="More actions"
          size="lg"
          disabled={disabled}
          className="details-page-menu"
          // Above the details toggle, past the row's end. Inline, not
          // margin props: a ghost button adds its own offset to those.
          style={{ marginLeft: 0, marginRight: -DETAILS_TOGGLE_OVERHANG_PX }}
        />
      }
      open={open && !disabled}
      onOpenChange={onOpenChange}
      menuPlacement="end"
      disabled={disabled}
    >
      {children}
    </DropdownMenu>
  );
  return disabled ? (
    <Tooltip content={disabledReason}>
      <span>{menu}</span>
    </Tooltip>
  ) : (
    menu
  );
}

// A tab's count, as a gray circle beside its name.
export function TabCount({ count }: { count: number }) {
  if (!count) return null;
  return (
    <Badge
      label={String(count)}
      color="gray"
      variant="soft"
      radius="full"
      ml="2"
      style={{ minWidth: 18, height: 18 }}
    />
  );
}

// A dot on the Review tab's name while the selected revision waits on
// reviewers or publishers; a draft still being edited doesn't need them.
export function ReviewTabDot({
  status,
}: {
  status: Parameters<typeof revisionStatusLabel>[0] | null;
}) {
  if (
    status === null ||
    !(REVIEW_REQUESTED_STATUSES as readonly string[]).includes(status)
  ) {
    return null;
  }
  return (
    <span className={styles.dotAnchor}>
      <Tooltip content={revisionStatusLabel(status)}>
        <span
          className={styles.reviewDot}
          role="img"
          aria-label="Waiting on review"
        />
      </Tooltip>
    </span>
  );
}

export function DetailsPageTabs({
  value,
  onValueChange,
  triggers,
  revisionPicker,
  onCompareRevisions = null,
  detailsOpen = false,
  setDetailsOpen = null,
  panelName,
  detailsToggle = true,
  leftPanel = null,
  statusBar,
}: {
  value: string;
  onValueChange: (value: string) => void;
  triggers: ReactNode;
  revisionPicker?: ReactNode;
  onCompareRevisions?: (() => void) | null;
  // The details panel's toggle; none without a panel.
  detailsOpen?: boolean;
  setDetailsOpen?: ((open: boolean) => void) | null;
  // What the panel holds, for its toggle's label; details unless given.
  panelName?: string;
  // Off where the page's details can't be shown, e.g. while it hosts a review.
  detailsToggle?: boolean;
  // A left panel's name and toggle, before the tabs.
  leftPanel?: Pick<
    ComponentProps<typeof DetailsPanelToggle>,
    "name" | "open" | "setOpen"
  > | null;
  // The viewed revision's state, fixed under the tabs.
  statusBar?: ReactNode;
}) {
  const tabsRowRef = useTabsRow<HTMLDivElement>();
  const showsToggle = detailsToggle && setDetailsOpen !== null;
  return (
    <>
      <PageBleed className="details-tabs d-print-none">
        <Box position="relative">
          <Flex
            align="center"
            className={clsx("header-tabs", {
              "no-details-toggle": !showsToggle,
            })}
            ref={tabsRowRef}
          >
            {leftPanel ? (
              <DetailsPanelToggle
                side="left"
                className="header-tabs-toggle-left"
                {...leftPanel}
              />
            ) : null}
            <Tabs
              value={value}
              onValueChange={onValueChange}
              style={{ flex: 1, minWidth: 0 }}
            >
              <TabsList size="lg" style={{ width: "100%" }}>
                {triggers}
              </TabsList>
            </Tabs>
            {/* Beside the tab list, not in it: the list folds tabs that
                don't fit into its More menu. */}
            {onCompareRevisions ? (
              <Tooltip content="Compare revisions">
                <IconButton
                  type="button"
                  size="1"
                  variant="ghost"
                  color="gray"
                  aria-label="Compare revisions"
                  className="header-tabs-compare"
                  onClick={onCompareRevisions}
                  style={{
                    flexShrink: 0,
                    margin: "0 0 0 var(--space-4)",
                    width: "var(--space-5)",
                    height: "var(--space-5)",
                  }}
                >
                  <PiClockCounterClockwise size={18} />
                </IconButton>
              </Tooltip>
            ) : null}
            {revisionPicker ? (
              <Box
                flexShrink="0"
                ml={onCompareRevisions ? "2" : "4"}
                className="header-tabs-picker"
                style={{ width: revisionPickerWidth(showsToggle) }}
              >
                {revisionPicker}
              </Box>
            ) : null}
            {showsToggle ? (
              <DetailsPanelToggle
                open={detailsOpen}
                setOpen={setDetailsOpen}
                name={panelName}
                className="header-tabs-toggle"
              />
            ) : null}
          </Flex>
        </Box>
      </PageBleed>
      {statusBar ? (
        <div className="details-status-bar d-print-none">{statusBar}</div>
      ) : null}
    </>
  );
}

import { CSSProperties, ReactElement, ReactNode, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiCaretLeft, PiCaretRight, PiCheckCircle } from "react-icons/pi";
import clsx from "clsx";
import { ago, datetime } from "shared/dates";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import HomeCard from "./HomeCard";
import ItemSummary from "./ItemSummary";
import { shortName } from "./owner";
import { ITEM_TYPES } from "./itemTypes";
import {
  NEEDS_ATTENTION_PAGE_SIZE,
  NEEDS_ATTENTION_STATUS,
  NeedsAttentionItem,
  paginate,
} from "./needsAttentionItems";
import { useNeedsAttention } from "./useNeedsAttention";
import styles from "./Home.module.scss";

// Keyed by Project in index.tsx, so a Project switch starts again on page 1.
export default function NeedsAttention(): ReactElement {
  const state = useNeedsAttention();
  const [requestedPage, setRequestedPage] = useState(1);

  return (
    <HomeCard
      title="Needs Attention"
      count={state.status === "ready" ? state.data.length : undefined}
      skeletonRows={NEEDS_ATTENTION_PAGE_SIZE}
      state={state}
    >
      {(items) => {
        if (!items.length) return <AllCaughtUp />;
        const { rows, page, pageCount, first, last, total } = paginate(
          items,
          requestedPage,
        );
        return (
          <>
            <Box
              className={clsx(styles.rows, { [styles.paged]: pageCount > 1 })}
              style={
                { "--page-size": NEEDS_ATTENTION_PAGE_SIZE } as CSSProperties
              }
            >
              {rows.map((item) => (
                <NeedsAttentionRow key={item.key} item={item} />
              ))}
            </Box>
            <Flex align="center" justify="between" className={styles.pager}>
              <Text size="sm" color="text-mid">
                {first === last ? first : `${first}–${last}`} of {total}
              </Text>
              <Flex gap="1">
                <Button
                  size="sm"
                  variant="ghost"
                  color="gray"
                  icon={<PiCaretLeft />}
                  aria-label="Previous page"
                  disabled={page <= 1}
                  onClick={() => setRequestedPage(page - 1)}
                >
                  Previous
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  color="gray"
                  icon={<PiCaretRight />}
                  iconPosition="right"
                  aria-label="Next page"
                  disabled={page >= pageCount}
                  onClick={() => setRequestedPage(page + 1)}
                >
                  Next
                </Button>
              </Flex>
            </Flex>
          </>
        );
      }}
    </HomeCard>
  );
}

function NeedsAttentionRow({
  item,
}: {
  item: NeedsAttentionItem;
}): ReactElement {
  const { project, getProjectById } = useDefinitions();
  const { userId, getOwnerDisplay } = useUser();
  const { label: typeLabel, Icon, mono } = ITEM_TYPES[item.type];
  const status = NEEDS_ATTENTION_STATUS[item.status];
  // No signed-in user owns nothing.
  const isMine = (userId ?? null) !== null && item.ownerId === userId;
  const ownerName = getOwnerDisplay(item.ownerId) || "";
  const owner = isMine ? "You" : shortName(ownerName);
  const ownedBy = isMine ? "you" : ownerName;
  const date = new Date(item.updated);
  const updated = (
    <Tooltip content={datetime(date)}>
      <span>{ago(date)}</span>
    </Tooltip>
  );
  const showProject = !project;
  const projectName = getProjectById(item.projectId)?.name ?? "";
  const ownerAndTime: ReactNode = ownedBy ? (
    <>
      Owned by {ownedBy} · updated {updated}
    </>
  ) : (
    <>Updated {updated}</>
  );

  return (
    <ItemSummary
      type={item.type}
      name={item.name}
      badge={status}
      summary={item.summary}
      // The summary is where a truncated Project name can be read in full.
      meta={
        showProject && projectName ? (
          <>
            {projectName} · {ownerAndTime}
          </>
        ) : (
          ownerAndTime
        )
      }
    >
      <Link
        href={item.href}
        color="inherit"
        underline="none"
        className={clsx(styles.row, styles.naRow, {
          [styles.withProject]: showProject,
        })}
      >
        <Icon role="img" aria-label={typeLabel} className={styles.typeIcon} />
        <Flex direction="column" minWidth="0">
          <Text weight="medium" color="text-high" mono={mono} truncate>
            {item.name}
          </Text>
          <Text size="sm" color="text-mid" truncate>
            {owner ? `${item.reason} · ${owner}` : item.reason}
          </Text>
        </Flex>
        {showProject ? (
          <Text size="sm" color="text-mid" truncate>
            {projectName}
          </Text>
        ) : null}
        <Badge label={status.label} color={status.color} variant="soft" />
      </Link>
    </ItemSummary>
  );
}

function AllCaughtUp(): ReactElement {
  return (
    <Flex direction="column" align="center" gap="1" p="5">
      <PiCheckCircle aria-hidden className={styles.caughtUpIcon} />
      <Text weight="semibold">You&apos;re all caught up.</Text>
      <Text color="text-mid">Nothing needs action right now.</Text>
    </Flex>
  );
}

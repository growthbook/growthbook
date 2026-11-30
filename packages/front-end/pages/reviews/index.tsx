import { useEffect, useState } from "react";
import router from "next/router";
import NextLink from "next/link";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { PiCaretLeft, PiCaretRight, PiChatCircleDots } from "react-icons/pi";
import useApi from "@/hooks/useApi";
import useDebouncedValue from "@/hooks/useDebouncedValue";
import { useUser } from "@/services/UserContext";
import LoadingSpinner from "@/components/LoadingSpinner";
import UserAvatar from "@/components/Avatar/UserAvatar";
import { useNotificationCenter } from "@/components/Notifications/useNotificationCenter";
import HeaderLabel from "@/components/Notifications/TableHeaderLabel";
import type {
  InboxItem,
  InboxLane,
  InboxResponse,
} from "@/components/Notifications/types";
import {
  compactAge,
  entityNoun,
  firstName,
  reviewHref,
} from "@/components/ReviewRequests/utils";
import styles from "@/components/ReviewRequests/ReviewsList.module.scss";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Badge from "@/ui/Badge";
import Callout from "@/ui/Callout";
import Frame from "@/ui/Frame";
import { TextField } from "@/ui/TextField";
import { Tabs, TabsList, TabsTrigger } from "@/ui/Tabs";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";

type Top = "review" | "mine";

const SECTIONS: Record<Top, { lane: InboxLane; label: string }[]> = {
  review: [
    { lane: "need", label: "Needs your review" },
    { lane: "again", label: "Needs another look" },
  ],
  mine: [
    { lane: "yours", label: "Changes requested" },
    { lane: "waiting", label: "Waiting on reviewers" },
    { lane: "ready", label: "Ready to publish" },
  ],
};

function CountBadge({ n }: { n: number }) {
  return <Badge label={String(n)} color="gray" size="xs" ml="1" />;
}

const MAX_ENVS = 3;

function Environments({ ids }: { ids: string[] }) {
  if (!ids.length) return <Text color="text-low">—</Text>;
  const shown = ids.slice(0, MAX_ENVS);
  return (
    <Flex gap="1" wrap="wrap" title={ids.join(", ")}>
      {shown.map((id) => (
        <Badge key={id} label={id} color="gray" />
      ))}
      {ids.length > shown.length && (
        <Badge label={`+${ids.length - shown.length}`} color="gray" />
      )}
    </Flex>
  );
}

// Feature Flags: the flag key under a draft title. Other entities: their type,
// plus the name when a draft title is shown above it.
function subline(item: InboxItem): string | null {
  const titled = !!item.title && item.title !== item.name;
  if (item.engine !== "generic") return titled ? item.name : null;
  const noun = entityNoun(item.parent?.type);
  return titled ? `${noun} · ${item.name}` : noun;
}

function requestedBy(
  item: InboxItem,
  userId: string | undefined,
  myTeamIds: Set<string>,
): string {
  const who = firstName(item.author?.name);
  switch (item.lane) {
    case "need": {
      // Asked by name wins over an ask through one of my teams.
      const direct = item.reviewers.some(
        (r) =>
          r.type === "user" && r.state === "awaiting" && r.userId === userId,
      );
      const team = item.reviewers.find(
        (r) =>
          r.type === "team" &&
          r.state === "awaiting" &&
          myTeamIds.has(r.teamId),
      );
      return `${who} asked ${team && !direct ? team.name : "you"}`;
    }
    case "again": {
      // Asked again after my review; otherwise the draft changed since it.
      const reasked = item.reviewers.some(
        (r) =>
          r.state === "awaiting" &&
          r.previousState !== null &&
          (r.type === "user" ? r.userId === userId : myTeamIds.has(r.teamId)),
      );
      return reasked
        ? "Asked again after your review"
        : `${who} edited since your review`;
    }
    case "yours": {
      const r = item.reviewers.find((r) => r.state === "changes");
      return r ? `${firstName(r.name)} requested changes` : "Draft";
    }
    case "waiting": {
      const names = item.reviewers
        .filter((r) => r.state === "awaiting")
        .map((r) => firstName(r.name));
      return names.length ? `Waiting on ${names.join(", ")}` : "In review";
    }
    case "ready": {
      const r = item.reviewers.find((r) => r.state === "approved");
      return r ? `${firstName(r.name)} approved` : "Approved";
    }
  }
}

export default function ReviewsPage() {
  const enabled = useNotificationCenter();
  const { userId, teams } = useUser();
  const [top, setTop] = useState<Top>("review");
  const [section, setSection] = useState<Record<Top, InboxLane>>({
    review: "need",
    mine: "yours",
  });
  const [cursors, setCursors] = useState<string[]>([]);
  const [search, setSearch] = useState("");

  const lane = section[top];
  const cursor = cursors[cursors.length - 1];
  // The search runs on the server, over every page of the lane.
  const q = useDebouncedValue(search.trim(), search.trim(), 250);
  useEffect(() => setCursors([]), [q]);
  const { data, error } = useApi<InboxResponse>(
    `/reviews/inbox?lane=${lane}${q ? `&q=${encodeURIComponent(q)}` : ""}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    { shouldRun: () => enabled },
  );
  // Each lane loads on its own; the tab counts keep their last values while
  // the next lane is on its way, rather than dropping to zero.
  const [counts, setCounts] = useState<InboxResponse["counts"]>({});
  useEffect(() => {
    if (data?.counts) setCounts(data.counts);
  }, [data]);
  // While a new search loads, the list keeps the last results for the same
  // lane and page.
  const pageKey = `${lane}:${cursor ?? ""}`;
  const [last, setLast] = useState<{
    key: string;
    data: InboxResponse;
  } | null>(null);
  useEffect(() => {
    if (data) setLast({ key: pageKey, data });
  }, [data, pageKey]);
  const shown = data ?? (last?.key === pageKey ? last.data : undefined);

  if (!enabled) {
    return (
      <Box p="4" style={{ maxWidth: 800, margin: "0 auto" }}>
        <Callout status="info">Reviews are not available.</Callout>
      </Box>
    );
  }

  const count = (l: InboxLane) => (data?.counts ?? counts)[l] ?? 0;
  const topCount = (t: Top) =>
    SECTIONS[t].reduce((sum, s) => sum + count(s.lane), 0);
  const myTeamIds = new Set(
    (teams ?? [])
      .filter((t) => t.members?.some((m) => m.id === userId))
      .map((t) => t.id),
  );

  const items = shown?.items ?? [];

  const changeLane = (next: Partial<Record<Top, InboxLane>>, t?: Top) => {
    setCursors([]);
    if (t) setTop(t);
    setSection((s) => ({ ...s, ...next }));
  };

  return (
    <Box className="pagecontents" px="5" pt="4" pb="6">
      <Heading as="h1" size="xl" mb="3">
        Reviews
      </Heading>
      <Tabs value={top} onValueChange={(v) => changeLane({}, v as Top)}>
        <TabsList>
          <TabsTrigger value="review">
            Needs my review
            <CountBadge n={topCount("review")} />
          </TabsTrigger>
          <TabsTrigger value="mine">
            My reviews
            <CountBadge n={topCount("mine")} />
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <Box mt="4" mb="4">
        <Tabs
          value={lane}
          onValueChange={(v) => changeLane({ [top]: v as InboxLane })}
        >
          <TabsList>
            {SECTIONS[top].map((s) => (
              <TabsTrigger key={s.lane} value={s.lane}>
                {s.label}
                <CountBadge n={count(s.lane)} />
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </Box>

      <Frame px="0" py="0" mb="0" className={styles.card}>
        <Flex align="center" gap="3" px="3" py="3" className={styles.toolbar}>
          <Box style={{ width: 300 }}>
            <TextField
              type="search"
              placeholder="Search"
              aria-label="Search reviews"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </Box>
        </Flex>

        {error ? (
          <Box p="3">
            <Callout status="error">{error.message}</Callout>
          </Box>
        ) : !shown ? (
          <Box p="3">
            <LoadingSpinner />
          </Box>
        ) : (
          <>
            <Table className={styles.table}>
              <TableHeader>
                <TableRow>
                  <TableColumnHeader style={{ width: "34%" }}>
                    <HeaderLabel>Request</HeaderLabel>
                  </TableColumnHeader>
                  <TableColumnHeader>
                    <HeaderLabel>
                      {top === "mine" ? "Status" : "Requested by"}
                    </HeaderLabel>
                  </TableColumnHeader>
                  <TableColumnHeader>
                    <HeaderLabel>Environments</HeaderLabel>
                  </TableColumnHeader>
                  <TableColumnHeader style={{ width: 90, textAlign: "right" }}>
                    <HeaderLabel>Comments</HeaderLabel>
                  </TableColumnHeader>
                  <TableColumnHeader style={{ width: 70, textAlign: "right" }}>
                    <HeaderLabel>Age</HeaderLabel>
                  </TableColumnHeader>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const href = reviewHref(item.parent, item.version);
                  const title = (
                    <Text as="div" weight="medium" truncate>
                      {item.title || item.name}
                    </Text>
                  );
                  return (
                    <TableRow
                      key={`${item.engine}:${item.ref}`}
                      style={{ height: 52, cursor: "pointer" }}
                      onClick={(e) => {
                        // The title's own link handles its clicks.
                        if (!href || (e.target as HTMLElement).closest("a")) {
                          return;
                        }
                        if (e.metaKey || e.ctrlKey || e.shiftKey) {
                          window.open(href, "_blank", "noopener");
                        } else {
                          void router.push(href);
                        }
                      }}
                    >
                      <TableCell py="2" style={{ verticalAlign: "middle" }}>
                        {href ? (
                          <NextLink href={href} className={styles.rowLink}>
                            {title}
                          </NextLink>
                        ) : (
                          title
                        )}
                        {subline(item) && (
                          <Text as="div" size="sm" color="text-mid" truncate>
                            {subline(item)}
                          </Text>
                        )}
                      </TableCell>
                      <TableCell py="2" style={{ verticalAlign: "middle" }}>
                        <Flex align="center" gap="2">
                          <UserAvatar
                            name={item.author?.name}
                            size="sm"
                            variant="soft"
                          />
                          <Text truncate>
                            {requestedBy(item, userId, myTeamIds)}
                          </Text>
                        </Flex>
                      </TableCell>
                      <TableCell py="2" style={{ verticalAlign: "middle" }}>
                        <Environments ids={item.environments} />
                      </TableCell>
                      <TableCell
                        py="2"
                        style={{ verticalAlign: "middle", textAlign: "right" }}
                      >
                        {item.commentCount > 0 && (
                          <Flex align="center" justify="end" gap="1">
                            <PiChatCircleDots
                              size={16}
                              color="var(--gray-11)"
                              aria-hidden
                            />
                            <Text>{item.commentCount}</Text>
                          </Flex>
                        )}
                      </TableCell>
                      <TableCell
                        py="2"
                        style={{
                          verticalAlign: "middle",
                          textAlign: "right",
                          whiteSpace: "nowrap",
                          fontVariantNumeric: "tabular-nums",
                        }}
                        title={new Date(
                          item.reviewRequestedAt ?? item.lastActivityAt,
                        ).toLocaleString()}
                      >
                        {compactAge(
                          item.reviewRequestedAt ?? item.lastActivityAt,
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
                {items.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} style={{ textAlign: "center" }}>
                      <Text color="text-mid">Nothing here right now.</Text>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
            {(cursors.length > 0 || shown.nextCursor) && (
              <Flex
                align="center"
                justify="end"
                gap="2"
                px="3"
                py="3"
                className={styles.pager}
              >
                <IconButton
                  variant="ghost"
                  color="gray"
                  aria-label="Previous page"
                  disabled={cursors.length === 0}
                  onClick={() => setCursors((c) => c.slice(0, -1))}
                >
                  <PiCaretLeft />
                </IconButton>
                <Text size="sm" color="text-mid">
                  Page {cursors.length + 1}
                </Text>
                <IconButton
                  variant="ghost"
                  color="gray"
                  aria-label="Next page"
                  disabled={!shown.nextCursor}
                  onClick={() => {
                    const next = shown.nextCursor;
                    if (next) setCursors((c) => [...c, next]);
                  }}
                >
                  <PiCaretRight />
                </IconButton>
              </Flex>
            )}
          </>
        )}
      </Frame>
    </Box>
  );
}

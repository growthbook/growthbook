import { useState } from "react";
import router from "next/router";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { PiCaretLeft, PiCaretRight } from "react-icons/pi";
import { formatShortAgo } from "shared/dates";
import useApi from "@/hooks/useApi";
import { useUser } from "@/services/UserContext";
import LoadingSpinner from "@/components/LoadingSpinner";
import UserAvatar from "@/components/Avatar/UserAvatar";
import { useNotificationCenter } from "@/components/Notifications/useNotificationCenter";
import type {
  InboxItem,
  InboxLane,
  InboxResponse,
} from "@/components/Notifications/types";
import {
  entityNoun,
  firstName,
  reviewPath,
} from "@/components/ReviewRequests/utils";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Badge from "@/ui/Badge";
import Callout from "@/ui/Callout";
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
        <Badge key={id} label={id} color="gray" size="xs" />
      ))}
      {ids.length > shown.length && (
        <Badge label={`+${ids.length - shown.length}`} color="gray" size="xs" />
      )}
    </Flex>
  );
}

function requestedBy(item: InboxItem, myTeamIds: Set<string>): string {
  const who = firstName(item.author?.name);
  switch (item.lane) {
    case "need": {
      const team = item.reviewers.find(
        (r) =>
          r.type === "team" &&
          r.state === "awaiting" &&
          myTeamIds.has(r.teamId),
      );
      return `${who} asked ${team ? team.name : "you"}`;
    }
    case "again":
      return `${who} edited since your review`;
    case "yours": {
      const r = item.reviewers.find((r) => r.state === "changes");
      return r ? `${firstName(r.name)} requested changes` : "Draft";
    }
    case "waiting": {
      const names = item.reviewers
        .filter((r) => r.state === "awaiting")
        .map((r) => firstName(r.name));
      return names.length ? `waiting on ${names.join(", ")}` : "In review";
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
  const { data, error } = useApi<InboxResponse>(
    `/reviews/inbox?lane=${lane}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    { shouldRun: () => enabled },
  );

  if (!enabled) {
    return (
      <Box p="4" style={{ maxWidth: 800, margin: "0 auto" }}>
        <Callout status="info">Reviews are not available.</Callout>
      </Box>
    );
  }

  const counts = data?.counts ?? {};
  const count = (l: InboxLane) => counts[l] ?? 0;
  const topCount = (t: Top) =>
    SECTIONS[t].reduce((sum, s) => sum + count(s.lane), 0);
  const myTeamIds = new Set(
    (teams ?? [])
      .filter((t) => t.members?.some((m) => m.id === userId))
      .map((t) => t.id),
  );

  const q = search.trim().toLowerCase();
  const items = (data?.items ?? []).filter(
    (i) =>
      !q ||
      i.name.toLowerCase().includes(q) ||
      (i.title ?? "").toLowerCase().includes(q) ||
      (i.author?.name ?? "").toLowerCase().includes(q),
  );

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
          <TabsList size="sm">
            {SECTIONS[top].map((s) => (
              <TabsTrigger key={s.lane} value={s.lane}>
                {s.label}
                <CountBadge n={count(s.lane)} />
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </Box>

      <Flex align="center" gap="3" mb="3">
        <Box style={{ width: 300 }}>
          <TextField
            type="search"
            placeholder="Search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </Box>
      </Flex>

      {error ? (
        <Callout status="error">{error.message}</Callout>
      ) : !data ? (
        <LoadingSpinner />
      ) : (
        <>
          <Table variant="list" stickyHeader roundedCorners>
            <TableHeader>
              <TableRow>
                <TableColumnHeader style={{ width: "34%" }}>
                  Request
                </TableColumnHeader>
                <TableColumnHeader>Requested by</TableColumnHeader>
                <TableColumnHeader>Environments</TableColumnHeader>
                <TableColumnHeader style={{ width: 90, textAlign: "right" }}>
                  Comments
                </TableColumnHeader>
                <TableColumnHeader style={{ width: 70, textAlign: "right" }}>
                  Age
                </TableColumnHeader>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <TableRow
                  key={`${item.engine}:${item.ref}`}
                  style={{ height: 52, cursor: "pointer" }}
                  onClick={() => router.push(reviewPath(item.engine, item.ref))}
                >
                  <TableCell style={{ verticalAlign: "middle" }}>
                    <Text as="div" weight="medium" truncate>
                      {item.title || item.name}
                    </Text>
                    {item.title && (
                      <Text as="div" size="sm" color="text-mid" truncate>
                        {item.engine === "generic"
                          ? `${entityNoun(item.parent?.type)} · `
                          : ""}
                        {item.name}
                      </Text>
                    )}
                  </TableCell>
                  <TableCell style={{ verticalAlign: "middle" }}>
                    <Flex align="center" gap="2">
                      <UserAvatar
                        name={item.author?.name}
                        size="sm"
                        variant="soft"
                      />
                      <Text truncate>{requestedBy(item, myTeamIds)}</Text>
                    </Flex>
                  </TableCell>
                  <TableCell style={{ verticalAlign: "middle" }}>
                    <Environments ids={item.environments} />
                  </TableCell>
                  <TableCell
                    style={{ verticalAlign: "middle", textAlign: "right" }}
                  >
                    {item.commentCount > 0 ? (
                      item.commentCount
                    ) : (
                      <Text color="text-low">—</Text>
                    )}
                  </TableCell>
                  <TableCell
                    style={{ verticalAlign: "middle", textAlign: "right" }}
                    title={new Date(
                      item.reviewRequestedAt ?? item.lastActivityAt,
                    ).toLocaleString()}
                  >
                    {formatShortAgo(
                      new Date(item.reviewRequestedAt ?? item.lastActivityAt),
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {items.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} style={{ textAlign: "center" }}>
                    <Text color="text-mid">Nothing here right now.</Text>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          {(cursors.length > 0 || data.nextCursor) && (
            <Flex align="center" justify="end" gap="2" py="3">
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
                disabled={!data.nextCursor}
                onClick={() => {
                  const next = data.nextCursor;
                  if (next) setCursors((c) => [...c, next]);
                }}
              >
                <PiCaretRight />
              </IconButton>
            </Flex>
          )}
        </>
      )}
    </Box>
  );
}

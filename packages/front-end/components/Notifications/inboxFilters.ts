import { matchesWords } from "shared/util";
import {
  notificationEntityTypes,
  notificationTypes,
  recipientKey,
} from "shared/validators";
import { type SyntaxFilter, transformQuery } from "@/services/search";
import { NOTIFICATION_GROUPS } from "./notificationGroups";
import type { NotificationView, UpdatesShown } from "./notificationParts";
import type { WorkItem } from "./types";

export const INBOX_FILTER_FIELDS = ["activity", "entity", "to"];

export type InboxSort = "newest" | "oldest";
export type InboxState = {
  search: string;
  view: NotificationView;
  updates: UpdatesShown;
  sort: InboxSort;
};

// A facet's chosen values, out of every value it has, or null when nothing
// narrows it. An unknown value matches nothing.
function chosen(
  filters: SyntaxFilter[],
  field: string,
  all: readonly string[],
): string[] | null {
  const mine = filters.filter((f) => f.field === field);
  if (!mine.length) return null;
  return all.filter((value) =>
    mine.every(
      (f) =>
        f.values.some((v) => v.toLowerCase() === value.toLowerCase()) !==
        f.negated,
    ),
  );
}

// The kind of notification a to-do is filtered as.
export const workGroup = (item: Pick<WorkItem, "source">) =>
  item.source === "reviews.requested" ? "requested" : "verdict";

// What the inbox asks the server for, and which to-dos it shows: those come
// all at once, so they're matched here. A null query can match nothing.
export function inboxQuery(
  { search, view, updates, sort }: InboxState,
  userId: string,
  myTeams: { id: string; name: string }[],
): {
  query: string | null;
  repeats: boolean;
  filtered: boolean;
  syntaxFilters: SyntaxFilter[];
  searchTerm: string;
  matchesWork: (item: WorkItem) => boolean;
} {
  const { searchTerm, syntaxFilters } = transformQuery(
    search,
    INBOX_FILTER_FIELDS,
  );
  const groups = chosen(
    syntaxFilters,
    "activity",
    NOTIFICATION_GROUPS.map((g) => g.id),
  );
  const entityTypes = chosen(syntaxFilters, "entity", notificationEntityTypes);
  const names = chosen(syntaxFilters, "to", [
    "me",
    ...myTeams.map((t) => t.name),
  ]);
  const recipients =
    names &&
    [
      ...(names.includes("me") ? [{ type: "user" as const, userId }] : []),
      ...myTeams
        .filter((t) => names.includes(t.name))
        .map((t) => ({ type: "team" as const, teamId: t.id })),
    ].map(recipientKey);

  // The to-dos stand for the open requests; the history lists past ones too.
  const types = notificationTypes.filter(
    (type) =>
      (view === "all" || type !== "reviews.requested") &&
      (!groups ||
        NOTIFICATION_GROUPS.some(
          (g) => groups.includes(g.id) && g.types.includes(type),
        )),
  );
  // What matched a search, and the full history, each show on their own.
  const repeats = (view === "all" && updates === "all") || !!searchTerm;

  const params = new URLSearchParams({
    view,
    priority: updates,
    sort,
    types: types.join(","),
  });
  if (repeats) params.set("repeats", "show");
  if (searchTerm) params.set("q", searchTerm.slice(0, 200));
  if (entityTypes) params.set("entityTypes", entityTypes.join(","));
  if (recipients) params.set("recipients", recipients.join(","));
  const impossible =
    !types.length || entityTypes?.length === 0 || recipients?.length === 0;

  return {
    query: impossible ? null : params.toString(),
    repeats,
    filtered: !!searchTerm || syntaxFilters.length > 0,
    syntaxFilters,
    searchTerm,
    matchesWork: (item) =>
      (!groups || groups.includes(workGroup(item))) &&
      (!entityTypes || entityTypes.includes(item.subject.type)) &&
      (!recipients || recipients.includes(recipientKey(item.recipient))) &&
      (!searchTerm ||
        matchesWords(searchTerm, [
          item.sentence.actorName,
          item.sentence.verb,
          item.sentence.objectName,
          item.sentence.title,
          item.sentence.suffix,
          item.context?.version,
        ])),
  };
}

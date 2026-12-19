import {
  notificationEntityTypes,
  notificationTypes,
  recipientKey,
} from "shared/validators";
import { type SyntaxFilter, transformQuery } from "@/services/search";
import { NOTIFICATION_GROUPS } from "./notificationGroups";

const FILTER_FIELDS = ["activity", "entity", "to"];

// To Do and Updates are the inbox's two halves.
const INBOX_VIEWS = ["inbox", "todo", "updates"] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];
export type NotificationView = InboxView | "resolved" | "all";

export const isInboxView = (view: NotificationView): view is InboxView =>
  INBOX_VIEWS.some((v) => v === view);

export type NotificationSort = "newest" | "oldest";
export type ListState = {
  search: string;
  view: NotificationView;
  sort: NotificationSort;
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

// A search looks through everything, so one in the inbox shows what All does.
export const shownView = (
  view: NotificationView,
  filtered: boolean,
): NotificationView => (isInboxView(view) && filtered ? "all" : view);

// What a list of past and present notifications asks the server for. A null
// query can match nothing.
export function listQuery(
  { search, view, sort }: ListState,
  userId: string,
  myTeams: { id: string; name: string }[],
): {
  query: string | null;
  filtered: boolean;
  syntaxFilters: SyntaxFilter[];
  searchTerm: string;
} {
  const { searchTerm, syntaxFilters } = transformQuery(search, FILTER_FIELDS);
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

  const types = notificationTypes.filter(
    (type) =>
      !groups ||
      NOTIFICATION_GROUPS.some(
        (g) => groups.includes(g.id) && g.types.includes(type),
      ),
  );
  const params = new URLSearchParams({
    state: view === "resolved" ? "resolved" : "all",
    sort,
    types: types.join(","),
    repeats: "show",
  });
  if (searchTerm) params.set("q", searchTerm.slice(0, 200));
  if (entityTypes) params.set("entityTypes", entityTypes.join(","));
  if (recipients) params.set("recipients", recipients.join(","));
  const impossible =
    !types.length || entityTypes?.length === 0 || recipients?.length === 0;

  return {
    query: impossible ? null : params.toString(),
    filtered: !!searchTerm || syntaxFilters.length > 0,
    syntaxFilters,
    searchTerm,
  };
}

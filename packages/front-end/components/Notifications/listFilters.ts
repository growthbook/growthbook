import {
  notificationEntityTypes,
  notificationTypes,
  recipientKey,
} from "shared/validators";
import { type SyntaxFilter, transformQuery } from "@/services/search";
import { NOTIFICATION_GROUPS } from "./notificationGroups";

const FILTER_FIELDS = ["activity", "entity", "to"];

const INBOX_VIEWS = ["inbox", "todo", "updates"] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];
export type NotificationView = InboxView | "resolved" | "all";

export const isInboxView = (view: NotificationView): view is InboxView =>
  INBOX_VIEWS.some((v) => v === view);

export const NOTIFICATION_SORTS = [
  "newest",
  "oldest",
  "active",
  "cleared",
] as const;
export type NotificationSort = (typeof NOTIFICATION_SORTS)[number];

// Everything under Cleared has the same status.
export const sortsFor = (view: NotificationView): NotificationSort[] =>
  NOTIFICATION_SORTS.filter(
    (s) => view !== "resolved" || s === "newest" || s === "oldest",
  );
export const shownSort = (
  view: NotificationView,
  sort: NotificationSort,
): NotificationSort => sortsFor(view).find((s) => s === sort) ?? "newest";
export type ListState = {
  search: string;
  view: NotificationView;
  sort: NotificationSort;
};

// Null when nothing narrows it; an unknown value matches nothing.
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

export const shownView = (
  view: NotificationView,
  filtered: boolean,
): NotificationView => (isInboxView(view) && filtered ? "all" : view);

// Null when nothing can match.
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
    sort: shownSort(view, sort),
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

import { notificationTypes } from "shared/validators";
import {
  listQuery,
  type ListState,
  shownView,
} from "@/components/Notifications/listFilters";
import {
  NOTIFICATION_CHOICES,
  NOTIFICATION_GROUPS,
} from "@/components/Notifications/notificationGroups";

const teams = [{ id: "team_1", name: "Growth Team" }];
const list = (search: string, over: Partial<ListState> = {}) => {
  const result = listQuery(
    { search, view: "all", sort: "newest", ...over },
    "u_me",
    teams,
  );
  return { ...result, params: new URLSearchParams(result.query ?? "") };
};

describe("listQuery", () => {
  it("turns filters into the server's, and a negated one into the rest", () => {
    const { params } = list(
      'activity:commented,mentions to:"Growth Team" hero',
    );
    expect(params.get("types")).toBe("reviews.commented,mentions.created");
    expect(params.get("recipients")).toBe("team:team_1");
    expect(params.get("q")).toBe("hero");
    expect(list("entity:!feature").params.get("entityTypes")).not.toContain(
      "feature",
    );
  });

  it("asks for nothing when no value can match", () => {
    expect(list("entity:nonsense").query).toBeNull();
    expect(list("entity:config entity:feature").query).toBeNull();
  });

  it("searches everything from the inbox, and only what's resolved from there", () => {
    const shown = (search: string, view: ListState["view"]) =>
      shownView(view, list(search).filtered);
    expect(shown("", "inbox")).toBe("inbox");
    expect(shown("hero", "inbox")).toBe("all");
    expect(shown("", "todo")).toBe("todo");
    expect(shown("hero", "updates")).toBe("all");
    expect(shown("entity:config", "inbox")).toBe("all");
    expect(shown("hero", "resolved")).toBe("resolved");
    const resolved = list("hero", { view: "resolved", sort: "active" }).params;
    expect(resolved.get("state")).toBe("resolved");
    // They all have one status, so there's nothing to sort by.
    expect(resolved.get("sort")).toBe("newest");
  });

  it("names requests among the types, which the server leaves out otherwise", () => {
    expect(list("").params.get("types")).toContain("reviews.requested");
  });

  it("can filter to every type of notification", () => {
    expect(NOTIFICATION_GROUPS.flatMap((g) => g.types).sort()).toEqual(
      [...notificationTypes].sort(),
    );
  });

  it("has a setting for every type of notification, each kind once", () => {
    const kinds = NOTIFICATION_CHOICES.flatMap((c) => c.kinds);
    expect(new Set(kinds.map((k) => k.type))).toEqual(
      new Set(notificationTypes),
    );
    expect(new Set(kinds.map((k) => `${k.type} ${k.priority}`)).size).toBe(
      kinds.length,
    );
  });
});

import { notificationTypes } from "shared/validators";
import {
  inboxQuery,
  type InboxState,
} from "@/components/Notifications/inboxFilters";
import { NOTIFICATION_GROUPS } from "@/components/Notifications/notificationGroups";
import type { WorkItem } from "@/components/Notifications/types";

const teams = [{ id: "team_1", name: "Growth Team" }];
const inbox = (search: string, over: Partial<InboxState> = {}) => {
  const result = inboxQuery(
    { search, view: "relevant", updates: "important", sort: "newest", ...over },
    "u_me",
    teams,
  );
  return { ...result, params: new URLSearchParams(result.query ?? "") };
};
const item = {
  source: "reviews.requested",
  subject: { type: "config", id: "cfg", revisionId: "rev_1" },
  recipient: { type: "team", teamId: "team_1" },
  sentence: {
    actorName: "Ana Lee",
    verb: "asked Growth Team to review",
    objectName: "homepage",
    title: "New hero",
  },
  context: { version: "v7" },
} as WorkItem;

describe("inboxQuery", () => {
  it("turns filters into the server's, and a negated one into the rest", () => {
    const { params } = inbox(
      'activity:commented,mentions to:"Growth Team" hero',
    );
    expect(params.get("types")).toBe("reviews.commented,mentions.created");
    expect(params.get("recipients")).toBe("team:team_1");
    expect(params.get("q")).toBe("hero");
    expect(inbox("entity:!feature").params.get("entityTypes")).not.toContain(
      "feature",
    );
  });

  it("asks for nothing when no value can match", () => {
    expect(inbox("entity:nonsense").query).toBeNull();
    expect(inbox("entity:config entity:feature").query).toBeNull();
    // Open requests are the to-dos; only the history has past ones.
    expect(inbox("activity:requested").query).toBeNull();
    expect(
      inbox("activity:requested", { view: "all" }).params.get("types"),
    ).toBe("reviews.requested");
  });

  it("lists every event only when all of the history is asked for", () => {
    const repeats = (over: Partial<InboxState>, search = "") =>
      inbox(search, over).params.get("repeats");
    expect(repeats({ view: "all", updates: "all" })).toBe("show");
    expect(repeats({ view: "all" })).toBeNull();
    expect(repeats({ updates: "all" })).toBeNull();
    expect(repeats({}, "hero")).toBe("show");
  });

  it("applies the same filters to the to-dos", () => {
    const shows = (search: string) => inbox(search).matchesWork(item);
    expect(
      ["", "entity:config", "hero v7", "to:!me", "activity:requested"].map(
        shows,
      ),
    ).toEqual([true, true, true, true, true]);
    expect(
      ["entity:feature", "to:me", "activity:mentions", "hero v8"].map(shows),
    ).toEqual([false, false, false, false]);
    const reviewed = { ...item, source: "drafts.reviewed" };
    expect(
      ["activity:verdict", "activity:requested"].map((search) =>
        inbox(search).matchesWork(reviewed),
      ),
    ).toEqual([true, false]);
  });

  it("can filter to every type of notification", () => {
    expect(NOTIFICATION_GROUPS.flatMap((g) => g.types).sort()).toEqual(
      [...notificationTypes].sort(),
    );
  });
});

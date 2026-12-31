import type {
  NotificationRow,
  WorkItem,
} from "@/components/Notifications/types";
import { rowStanding } from "@/components/Notifications/notificationParts";
import { saysTheSame } from "@/components/Notifications/useTodos";

const me = { type: "user" as const, userId: "u_me" };
const myTeam = { type: "team" as const, teamId: "team_mine" };
const row = (extra: Partial<NotificationRow>) =>
  ({
    open: true,
    resolvedAt: null,
    unread: false,
    ...extra,
  }) as NotificationRow;
const answered = { open: false, resolvedAt: "2026-12-30T00:00:00Z" };
const todoFor = (recipient: WorkItem["recipient"]) =>
  ({ recipient }) as WorkItem;

it("lets each request's row dismiss only that request", () => {
  const mine = todoFor(me);
  expect(rowStanding(row({ recipient: me }), mine)).toEqual({
    dismisses: mine,
    resolved: false,
  });
  expect(rowStanding(row({ recipient: myTeam }), mine)).toEqual({
    dismisses: null,
    resolved: false,
  });
});

it("resolves my answered request while my team's is still open", () => {
  const team = todoFor(myTeam);
  expect(rowStanding(row({ recipient: me, ...answered }), team)).toEqual({
    dismisses: null,
    resolved: true,
  });
  expect(rowStanding(row({ recipient: myTeam }), team).dismisses).toBe(team);
});

it("doesn't take an earlier verdict for the one a to-do is about", () => {
  const draft = { type: "feature" as const, id: "feat", version: 2 };
  const todo = {
    ...todoFor(me),
    subject: draft,
    standsFor: ["reviews.verdict"],
    since: "2026-12-30T12:00:00.000Z",
  } as WorkItem;
  const verdict = (dateCreated: string, open = false) =>
    row({ type: "reviews.verdict", target: draft, dateCreated, open });
  expect(saysTheSame(todo, verdict("2026-12-30T12:00:00.040Z"))).toBe(true);
  expect(saysTheSame(todo, verdict("2026-12-30T11:00:00.000Z"))).toBe(false);
  expect(saysTheSame(todo, verdict("2026-12-30T11:00:00.000Z", true))).toBe(
    true,
  );
});

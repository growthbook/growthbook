import type { Context } from "back-end/src/models/BaseModel";
import { inInbox } from "back-end/src/notifications/inbox";
import { reviewedDraftsSource } from "./sources/reviewedDrafts";
import { reviewRequestsSource } from "./sources/reviewRequests";
import { workKey, type WorkItem, type WorkSource } from "./types";

const SOURCES: WorkSource[] = [reviewRequestsSource, reviewedDraftsSource];

export const WORK_LIMIT = 50;

async function listFrom(ctx: Context, dismissed: boolean): Promise<WorkItem[]> {
  const settings = await ctx.models.userNotificationSettings.getMine();
  const lists = await Promise.all(
    SOURCES.map(async (s) =>
      (await s.list(ctx, WORK_LIMIT, dismissed)).map(
        (item): WorkItem => ({
          ...item,
          key: workKey(s.type, item.subject),
          source: s.type,
          standsFor: s.standsFor,
          inInbox: s.standsFor.some((type) =>
            inInbox(settings, {
              type,
              priority: "important",
              recipient: item.recipient,
            }),
          ),
        }),
      ),
    ),
  );
  const listedAt = (w: WorkItem) => (w.dismissedAt ?? w.since).getTime();
  return lists
    .flat()
    .sort((a, b) => listedAt(b) - listedAt(a))
    .slice(0, WORK_LIMIT);
}

export const listWork = (ctx: Context) => listFrom(ctx, false);
export const listDismissedWork = (ctx: Context) => listFrom(ctx, true);

type WorkRef = Pick<WorkItem, "source" | "subject" | "recipient">;

export async function dismissWork(
  ctx: Context,
  { source, ...item }: WorkRef,
): Promise<void> {
  await SOURCES.find((s) => s.type === source)?.dismiss(ctx, item);
}

export async function restoreWork(
  ctx: Context,
  { source, ...item }: WorkRef,
): Promise<void> {
  await SOURCES.find((s) => s.type === source)?.restore(ctx, item);
}

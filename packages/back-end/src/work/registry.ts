import type { Context } from "back-end/src/models/BaseModel";
import { inInbox } from "back-end/src/notifications/inbox";
import { reviewedDraftsSource } from "./sources/reviewedDrafts";
import { reviewRequestsSource } from "./sources/reviewRequests";
import { workKey, type WorkItem, type WorkSource } from "./types";

const SOURCES: WorkSource[] = [reviewRequestsSource, reviewedDraftsSource];

export const WORK_LIMIT = 50;

export async function listWork(ctx: Context): Promise<WorkItem[]> {
  const settings = await ctx.models.userNotificationSettings.getMine();
  const lists = await Promise.all(
    SOURCES.map(async (s) =>
      (await s.list(ctx, WORK_LIMIT)).map(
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
  return lists
    .flat()
    .sort((a, b) => b.since.getTime() - a.since.getTime())
    .slice(0, WORK_LIMIT);
}

export async function dismissWork(
  ctx: Context,
  items: Pick<WorkItem, "source" | "subject">[],
): Promise<void> {
  for (const item of items) {
    await SOURCES.find((s) => s.type === item.source)?.dismiss(
      ctx,
      item.subject,
    );
  }
}

import type { Context } from "back-end/src/models/BaseModel";
import { reviewedDraftsSource } from "./sources/reviewedDrafts";
import { reviewRequestsSource } from "./sources/reviewRequests";
import { workKey, type WorkItem, type WorkSource } from "./types";

const SOURCES: WorkSource[] = [reviewRequestsSource, reviewedDraftsSource];

export const WORK_LIMIT = 50;

export async function listWork(
  ctx: Context,
  limit = WORK_LIMIT,
): Promise<WorkItem[]> {
  const lists = await Promise.all(
    SOURCES.map(async (s) =>
      (await s.list(ctx, limit)).map(
        (item): WorkItem => ({
          ...item,
          key: workKey(s.type, item.subject),
          source: s.type,
        }),
      ),
    ),
  );
  return lists
    .flat()
    .sort((a, b) => b.since.getTime() - a.since.getTime())
    .slice(0, limit);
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

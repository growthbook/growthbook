import type { NotificationEntity } from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import { refKey } from "back-end/src/notifications/entities";
import { reviewRequestsSource } from "./sources/reviewRequests";
import type { WorkItem, WorkSource } from "./types";

const SOURCES: WorkSource[] = [reviewRequestsSource];

export const WORK_LIMIT = 50;

export function workKey(source: string, subject: NotificationEntity): string {
  return `${source}:${refKey(subject)}`;
}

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

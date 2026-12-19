import type { Job } from "agenda";

const MAX_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [30_000, 300_000];

// The caller then throws, so Agenda records the failure.
export async function scheduleJobRetry<T extends { attempt?: number }>(
  job: Job<T>,
): Promise<void> {
  const attempt = job.attrs.data.attempt ?? 0;
  if (attempt + 1 >= MAX_ATTEMPTS) return;
  job.attrs.data.attempt = attempt + 1;
  job.attrs.nextRunAt = new Date(Date.now() + RETRY_DELAYS_MS[attempt]);
  await job.save();
}

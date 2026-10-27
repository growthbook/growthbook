import type { Agenda, Job } from "agenda";
import { findOrganizationById } from "back-end/src/models/OrganizationModel";
import {
  getContextForAgendaJobByOrgObject,
  getContextForUserIdInOrg,
} from "back-end/src/services/organizations";
import { logger } from "back-end/src/util/logger";
import {
  NOTIFICATION_SEND_JOB,
  NotificationSendJobData,
} from "back-end/src/notifications/pipeline";
import { getChannel } from "back-end/src/notifications/registry";
import {
  absoluteUrl,
  hydrateRefs,
  loadRowEvents,
  renderRow,
  rowRefs,
} from "back-end/src/notifications/hydrate";
import {
  countSend,
  type SendOutcome,
} from "back-end/src/notifications/metrics";

export const MAX_NOTIFICATION_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [30_000, 300_000];

let defined = false;

// Re-schedules the job and rethrows so Agenda records the failure. After the
// last attempt the failed job is the record.
async function retryOrFail<T extends { attempt: number }>(
  job: Job<T>,
  err: unknown,
): Promise<never> {
  const attempt = job.attrs.data.attempt ?? 0;
  if (attempt + 1 < MAX_NOTIFICATION_ATTEMPTS) {
    job.attrs.data.attempt = attempt + 1;
    job.attrs.nextRunAt = new Date(
      Date.now() +
        RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)],
    );
    await job.save();
  }
  throw err;
}

function recordSend(
  organization: string,
  type: string,
  channel: string,
  outcome: SendOutcome,
) {
  countSend(type, channel, outcome);
  logger.info({ type, channel, outcome, organization }, "notifications: send");
}

export async function runSendJob(job: Job<NotificationSendJobData>) {
  const { organization, rowId, userId, channel: channelId } = job.attrs.data;
  let type: string | null = null;
  try {
    const org = await findOrganizationById(organization);
    if (!org) return;
    const channel = getChannel(channelId);
    if (!channel) return;
    const systemCtx = getContextForAgendaJobByOrgObject(org);
    const row = await systemCtx.models.notifications.dangerousGetRow(rowId);
    if (!row) return;
    type = row.type;
    // Hydrate as the recipient so the message never shows what they cannot see.
    const userCtx = await getContextForUserIdInOrg(org, userId);
    if (!userCtx) return;
    if (!(await channel.isAvailable(userCtx, userId))) {
      recordSend(organization, row.type, channelId, "skipped_unavailable");
      return;
    }
    // What happened from the row's event; what is true now, as the recipient.
    const event =
      (await loadRowEvents(userCtx, [row])).get(row.eventId) ?? null;
    const hydrated = await hydrateRefs(userCtx, rowRefs(row, event));
    const { rendered, path, context } = renderRow(row, event, hydrated);
    await channel.deliver(userCtx, {
      row,
      userId,
      rendered,
      url: absoluteUrl(path),
      context,
    });
    recordSend(organization, row.type, channelId, "sent");
  } catch (e) {
    if (type !== null) recordSend(organization, type, channelId, "failed");
    logger.error(
      { err: e, rowId, userId, channel: channelId },
      "notifications: send job failed",
    );
    await retryOrFail(job, e);
  }
}

export function defineNotificationJobs(agenda: Agenda): void {
  if (defined) return;
  agenda.define<NotificationSendJobData>(NOTIFICATION_SEND_JOB, runSendJob);
  defined = true;
}

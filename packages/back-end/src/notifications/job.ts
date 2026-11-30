import type { Agenda, Job } from "agenda";
import { findOrganizationById } from "back-end/src/models/OrganizationModel";
import {
  getContextForAgendaJobByOrgObject,
  getContextForUserIdInOrg,
} from "back-end/src/services/organizations";
import { logger } from "back-end/src/util/logger";
import {
  currentTeamIds,
  NOTIFICATION_SEND_JOB,
  NotificationSendJobData,
  rowPushChannels,
} from "back-end/src/notifications/pipeline";
import {
  getChannel,
  getDefinition,
  kindOf,
} from "back-end/src/notifications/registry";
import {
  absoluteUrl,
  hydrateRefs,
  loadRowEvents,
  renderRow,
  rowRefs,
} from "back-end/src/notifications/hydrate";
import { notificationsEnabled } from "back-end/src/notifications/eventHandler";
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

// A send can go out minutes after its event, after a retry. Everything that
// decided it is asked again here, as it stands now.
export async function runSendJob(job: Job<NotificationSendJobData>) {
  const {
    organization,
    rowId,
    userId,
    channel: channelId,
    eventId,
  } = job.attrs.data;
  let type: string | null = null;
  try {
    const org = await findOrganizationById(organization);
    if (!org) return;
    const channel = getChannel(channelId);
    if (!channel) return;
    const systemCtx = getContextForAgendaJobByOrgObject(org);
    if (!notificationsEnabled(systemCtx)) return;
    const row = await systemCtx.models.notifications.dangerousGetRow(rowId);
    const def = row ? getDefinition(row.type) : null;
    if (!row || !def) return;
    type = row.type;
    if (kindOf(row.type) === "action" && !row.open) {
      recordSend(organization, row.type, channelId, "skipped_settled");
      return;
    }
    const settings =
      (
        await systemCtx.models.userNotificationSettings.dangerousGetForUsers([
          userId,
        ])
      ).find((s) => s.userId === userId) ?? null;
    const wanted = rowPushChannels({
      row,
      userId,
      teamIds: currentTeamIds(org, userId),
      def,
      settings,
      orgEnabled: org.settings?.notifications?.channelsEnabled ?? {},
    });
    if (!wanted.includes(channelId)) {
      recordSend(organization, row.type, channelId, "skipped_unwanted");
      return;
    }
    // Hydrate as the recipient so the message never shows what they cannot see.
    const userCtx = await getContextForUserIdInOrg(org, userId);
    if (!userCtx) return;
    if (!(await channel.isAvailable(userCtx, userId))) {
      recordSend(organization, row.type, channelId, "skipped_unavailable");
      return;
    }
    // What happened from the event this send was queued for: a later event
    // on the row queued a send of its own. What is true now, as the recipient.
    const event =
      (await loadRowEvents(userCtx, [{ eventId }])).get(eventId) ?? null;
    const hydrated = await hydrateRefs(userCtx, rowRefs(row, event));
    if ([...hydrated.values()].some((h) => h.failed)) {
      throw new Error("notifications: hydration failed");
    }
    const { rendered, path, context } = renderRow(row, event, hydrated);
    const delivery = await channel.deliver(userCtx, {
      row,
      userId,
      rendered,
      url: absoluteUrl(path),
      context,
    });
    recordSend(
      organization,
      row.type,
      channelId,
      delivery === "sent" ? "sent" : "skipped_unavailable",
    );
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

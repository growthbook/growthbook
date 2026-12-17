import type { Agenda, Job } from "agenda";
import { teamMembersLookup } from "shared/enterprise";
import { findOrganizationById } from "back-end/src/models/OrganizationModel";
import {
  getContextForAgendaJobByOrgObject,
  getContextForUserIdInOrg,
} from "back-end/src/services/organizations";
import { logger } from "back-end/src/util/logger";
import { scheduleJobRetry } from "back-end/src/util/jobRetry";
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
  shownEventId,
} from "back-end/src/notifications/hydrate";
import { notificationsEnabled } from "back-end/src/notifications/eventHandler";
import {
  countSend,
  type SendOutcome,
} from "back-end/src/notifications/metrics";
import { refKey } from "back-end/src/notifications/entities";
import {
  closedAfter,
  rowStateDate,
  settledSince,
} from "back-end/src/notifications/readSettle";

let defined = false;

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
    // What happened, from the event this send was queued for: a later event
    // on the row queued a send of its own.
    const queuedFor = {
      eventId,
      editEventId: row.eventId === eventId ? row.editEventId : undefined,
    };
    const events = await loadRowEvents(systemCtx, [{ eventId }, queuedFor]);
    const event = events.get(eventId) ?? null;
    const shown = events.get(shownEventId(queuedFor)) ?? event;
    // An event after this one closed the ask. A close on read does not count:
    // the bell showed the row, and what it says still stands.
    if (
      kindOf(row.type) === "action" &&
      (event ? closedAfter(row, event.date) : !row.open)
    ) {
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
    // What is true now, as the recipient.
    const hydrated = await hydrateRefs(userCtx, rowRefs(row, shown));
    if ([...hydrated.values()].some((h) => h.failed)) {
      throw new Error("notifications: hydration failed");
    }
    // Answered or withdrawn, though the event that closes the row is not
    // handled yet.
    const live = hydrated.get(refKey(row.entity));
    if (live?.exists && !live.canView) {
      recordSend(organization, row.type, channelId, "skipped_unavailable");
      return;
    }
    if (
      live &&
      settledSince(
        def,
        row.recipient,
        event?.date ?? rowStateDate(row),
        live,
        teamMembersLookup(org),
      )
    ) {
      recordSend(organization, row.type, channelId, "skipped_settled");
      return;
    }
    const { rendered, path, context } = renderRow(row, shown, hydrated);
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
    await scheduleJobRetry(job);
    throw e;
  }
}

export function defineNotificationJobs(agenda: Agenda): void {
  if (defined) return;
  agenda.define<NotificationSendJobData>(NOTIFICATION_SEND_JOB, runSendJob);
  defined = true;
}

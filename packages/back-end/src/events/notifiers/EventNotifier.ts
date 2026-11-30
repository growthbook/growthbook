import { Agenda, Job, JobAttributesData } from "agenda";
import { EventInterface } from "shared/types/events/event";
import { getAgendaInstance } from "back-end/src/services/queueing";
import { webHooksEventHandler } from "back-end/src/events/handlers/webhooks/webHooksEventHandler";
import { slackEventHandler } from "back-end/src/events/handlers/slack/slackEventHandler";
import { getEvent } from "back-end/src/models/EventModel";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { Context } from "back-end/src/models/BaseModel";
import { getEventListeners } from "back-end/src/events/listeners";
import { logger } from "back-end/src/util/logger";

let jobDefined = false;

const MAX_LISTENER_ATTEMPTS = 3;
const LISTENER_RETRY_DELAYS_MS = [30_000, 300_000];

interface Notifier {
  perform(): void;
}

interface EventNotificationData extends JobAttributesData {
  eventId: string;
  // False for an event saved with notify: false. Webhooks and Slack skip it;
  // registered listeners still run.
  deliver?: boolean;
  // A retry: only these listeners run again. Webhooks and Slack already ran.
  listeners?: string[];
  attempt?: number;
}

export interface NotificationEventHandler {
  (event: EventInterface, context: Context): Promise<void>;
}

export class EventNotifier implements Notifier {
  private readonly eventId: string;

  constructor(
    eventId: string,
    private agenda: Agenda = getAgendaInstance(),
    private deliver: boolean = true,
  ) {
    this.eventId = eventId;
    EventNotifier.defineJob(this.agenda);
  }

  /**
   * Registers the "eventCreated" job with Agenda. Safe to call repeatedly.
   */
  static defineJob(agenda: Agenda): void {
    if (jobDefined) return;

    agenda.define<EventNotificationData>(
      "eventCreated",
      EventNotifier.jobHandler,
    );
    jobDefined = true;
  }

  static async jobHandler(job: Job<EventNotificationData>): Promise<void> {
    const { eventId, deliver = true, listeners: retrying } = job.attrs.data;

    const event = await getEvent(eventId);
    if (!event) {
      // We should never get here
      throw new Error(`jobHandler -> No event for ID ${eventId}`);
    }

    const context = await getContextForAgendaJobByOrgId(event.organizationId);

    if (deliver && !retrying) {
      webHooksEventHandler(event, context);
      slackEventHandler(event, context);
    }
    const failed: string[] = [];
    for (const listener of getEventListeners(event.data.event)) {
      if (retrying && !retrying.includes(listener.name)) continue;
      try {
        await listener.handle(event, context);
      } catch (e) {
        failed.push(listener.name);
        logger.error(
          { err: e, eventId, listener: listener.name },
          "Event listener failed to handle event",
        );
      }
    }
    if (failed.length) await EventNotifier.retryListeners(job, failed);
  }

  // Schedules the failed listeners alone to run again, then throws so Agenda
  // records the failure. After the last attempt the failed job is the record.
  private static async retryListeners(
    job: Job<EventNotificationData>,
    failed: string[],
  ): Promise<never> {
    const attempt = job.attrs.data.attempt ?? 0;
    if (attempt + 1 < MAX_LISTENER_ATTEMPTS) {
      job.attrs.data.listeners = failed;
      job.attrs.data.attempt = attempt + 1;
      job.attrs.nextRunAt = new Date(
        Date.now() +
          LISTENER_RETRY_DELAYS_MS[
            Math.min(attempt, LISTENER_RETRY_DELAYS_MS.length - 1)
          ],
      );
      await job.save();
    }
    throw new Error(`Event listeners failed: ${failed.join(", ")}`);
  }

  async perform() {
    const job = this.agenda.create<EventNotificationData>("eventCreated", {
      eventId: this.eventId,
      ...(this.deliver ? {} : { deliver: false }),
    });
    job.unique({ "data.eventId": this.eventId });
    job.schedule(new Date());
    await job.save();
  }
}

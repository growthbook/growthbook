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

interface Notifier {
  perform(): void;
}

interface EventNotificationData extends JobAttributesData {
  eventId: string;
  // False for an event saved with notify: false. Webhooks and Slack skip it;
  // registered listeners still run.
  deliver?: boolean;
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
    const { eventId, deliver = true } = job.attrs.data;

    const event = await getEvent(eventId);
    if (!event) {
      // We should never get here
      throw new Error(`jobHandler -> No event for ID ${eventId}`);
    }

    const context = await getContextForAgendaJobByOrgId(event.organizationId);

    if (deliver) {
      webHooksEventHandler(event, context);
      slackEventHandler(event, context);
    }
    for (const listener of getEventListeners(event.data.event)) {
      try {
        await listener.handle(event, context);
      } catch (e) {
        logger.error(
          { err: e, eventId, listener: listener.name },
          "Event listener failed to handle event",
        );
      }
    }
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

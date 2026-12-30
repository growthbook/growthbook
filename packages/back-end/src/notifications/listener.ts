import { registerEventListener } from "back-end/src/events/listeners";
import { isNotificationEvent } from "back-end/src/notifications/registry";
import { notificationsEventHandler } from "back-end/src/notifications/eventHandler";

registerEventListener({
  name: "notifications",
  events: isNotificationEvent,
  handle: notificationsEventHandler,
});

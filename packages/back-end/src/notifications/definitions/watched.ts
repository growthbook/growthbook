import type { NotificationPriority, WatchTopic } from "shared/validators";
import { ANALYSIS_MS } from "back-end/src/notifications/analysisWindow";
import { defineNotification } from "back-end/src/notifications/define";
import {
  ITEM_EVENTS,
  publishedItem,
} from "back-end/src/notifications/itemEvent";
import { listenFor } from "back-end/src/notifications/registry";
import type {
  NotificationDefinition,
  NotificationEvent,
} from "back-end/src/notifications/types";
import { actorName, said } from "./reviews.shared";

const asItem = (e: NotificationEvent | null) =>
  e && "verb" in e ? publishedItem(e) : e;

// What people watching an item hear about it. Their rows come from
// notifyWatchers, since who watches is a lookup.
function watched(
  type: WatchTopic,
  priority: NotificationPriority,
  extra: Partial<Pick<NotificationDefinition, "reportsEnd" | "batchMs">> = {},
  // Nothing reaches the people already watching when this shipped by email
  // except the results that always did.
  email = false,
) {
  return defineNotification<NotificationEvent>({
    type,
    kind: "info",
    on: [],
    recipients: () => [],
    priority: () => priority,
    ...extra,
    render: (event, entity, { actor }) => {
      const item = asItem(event);
      const noun = "item";
      if (!item) {
        return said({
          actor: null,
          verb: "",
          entity,
          noun,
          icon: "pencil",
          suffix: "changed",
        });
      }
      const { icon, active, passive, detail } = item.says;
      const rendered =
        active && item.actor && item.actor.type !== "system"
          ? said({
              actor: actorName(actor),
              verb: active,
              entity,
              noun,
              icon,
              detail,
            })
          : said({
              actor: null,
              verb: "",
              suffix: passive,
              entity,
              noun,
              icon,
              detail,
            });
      return { ...rendered, opens: "View" };
    },
    defaults: { email, "slack-dm": false },
  });
}

watched("watched.rollout", "important");
watched("watched.lifecycle", "important", { reportsEnd: true });
watched("watched.results", "important", { batchMs: ANALYSIS_MS }, true);
watched("watched.health", "important");
watched("watched.details", "normal");
listenFor(ITEM_EVENTS);

import type { NotificationPriority, WatchTopic } from "shared/validators";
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

// How far apart the events of one analysis can be stored.
export const ANALYSIS_MS = 60_000;

const asItem = (e: NotificationEvent | null) =>
  e && "verb" in e ? publishedItem(e) : e;

// What people watching an item hear about it. Their rows come from
// notifyWatchers, since who watches is a lookup.
function watched(
  type: WatchTopic,
  priority: NotificationPriority,
  {
    // Off for people already watching when this shipped, except for the
    // results that always reached them by email.
    email = false,
    tab,
    ...extra
  }: Partial<Pick<NotificationDefinition, "reportsEnd" | "batchMs">> & {
    email?: boolean;
    tab?: string;
  } = {},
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
      return {
        ...rendered,
        opens: "View",
        ...(tab ? { tab } : {}),
        ...(item.says.body && rendered.detail ? { body: item.says.body } : {}),
      };
    },
    defaults: { email, "slack-dm": false },
  });
}

watched("watched.rollout", "important");
watched("watched.lifecycle", "important", { reportsEnd: true });
watched("watched.results", "important", {
  batchMs: ANALYSIS_MS,
  email: true,
  tab: "results",
});
watched("watched.health", "important", { batchMs: ANALYSIS_MS });
watched("watched.details", "normal");
listenFor(ITEM_EVENTS);

import { registerChannel } from "back-end/src/notifications/registry";
import type { Channel } from "back-end/src/notifications/types";

// The row is the delivery.
const inAppChannel: Channel = {
  id: "in-app",
  isAvailable: async () => true,
  deliver: async () => "sent",
};

registerChannel(inAppChannel);

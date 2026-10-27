import { getUserById } from "back-end/src/models/UserModel";
import {
  isEmailEnabled,
  sendNotificationEmail,
} from "back-end/src/services/email";
import { registerChannel } from "back-end/src/notifications/registry";
import type { Channel } from "back-end/src/notifications/types";
import { plainDetail } from "back-end/src/notifications/mentions";
import {
  contextLine,
  headline,
} from "back-end/src/notifications/definitions/reviews.shared";

// One message per row. Digests would be a scheduler over queued sends.
export const emailChannel: Channel = {
  id: "email",
  isAvailable: async (ctx, userId) => {
    if (!isEmailEnabled()) return false;
    const user = await getUserById(userId);
    return !!user?.verified && !!user.email;
  },
  deliver: async (ctx, { userId, rendered, url, context }) => {
    const user = await getUserById(userId);
    if (!user?.email) return;
    await sendNotificationEmail({
      to: user.email,
      title: headline(rendered),
      context: context ? contextLine([context.title, context.version]) : null,
      body: rendered.body ?? plainDetail(rendered.detail),
      url,
    });
  },
};

registerChannel(emailChannel);

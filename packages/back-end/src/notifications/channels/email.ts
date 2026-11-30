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

// The address to send to: null when email is off, or the user has no verified
// email (or no longer exists). A failed lookup throws.
async function verifiedEmail(userId: string): Promise<string | null> {
  if (!isEmailEnabled()) return null;
  const user = await getUserById(userId);
  return user?.verified && user.email ? user.email : null;
}

// One message per row. Digests would be a scheduler over queued sends.
export const emailChannel: Channel = {
  id: "email",
  isAvailable: async (ctx, userId) => (await verifiedEmail(userId)) !== null,
  deliver: async (ctx, { userId, rendered, url, context }) => {
    const to = await verifiedEmail(userId);
    if (to === null) return "unavailable";
    await sendNotificationEmail({
      to,
      title: headline(rendered),
      context: context ? contextLine([context.title, context.version]) : null,
      body: rendered.body ?? plainDetail(rendered.detail),
      url,
    });
    return "sent";
  },
};

registerChannel(emailChannel);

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

type EmailState =
  | { state: "ready"; address: string }
  | { state: "not-configured" | "unverified" };

export async function emailStateForUser(userId: string): Promise<EmailState> {
  if (!isEmailEnabled()) return { state: "not-configured" };
  const user = await getUserById(userId);
  return user?.verified && user.email
    ? { state: "ready", address: user.email }
    : { state: "unverified" };
}

export const emailChannel: Channel = {
  id: "email",
  isAvailable: async (ctx, userId) =>
    (await emailStateForUser(userId)).state === "ready",
  deliver: async (ctx, { userId, rendered, url, context }) => {
    const email = await emailStateForUser(userId);
    if (email.state !== "ready") return "unavailable";
    await sendNotificationEmail({
      to: email.address,
      title: headline(rendered),
      context: context ? contextLine([context.title, context.version]) : null,
      body: rendered.body ?? plainDetail(rendered.detail),
      url,
    });
    return "sent";
  },
};

registerChannel(emailChannel);

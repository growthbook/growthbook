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

export type EmailState =
  | { state: "ready"; address: string }
  | { state: "not-configured" | "unverified" };

// A failed lookup throws.
export async function emailStateForUser(userId: string): Promise<EmailState> {
  if (!isEmailEnabled()) return { state: "not-configured" };
  const user = await getUserById(userId);
  return user?.verified && user.email
    ? { state: "ready", address: user.email }
    : { state: "unverified" };
}

// One message per row. Digests would be a scheduler over queued sends.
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
      opens: rendered.opens ?? "Open review",
    });
    return "sent";
  },
};

registerChannel(emailChannel);

import { z } from "zod";
import {
  notificationEntityTypes,
  notificationTypeSchema,
} from "shared/validators";
import { notificationSorts } from "back-end/src/notifications/list";

const list = z
  .string()
  .max(2000)
  .transform((s) => s.split(","));

export const listNotificationsQuery = z
  .object({
    cursor: z.string().max(100).optional(),
    limit: z.string().regex(/^\d+$/).optional(),
    // The inbox is what's unresolved, less what the person left out of it.
    state: z.enum(["inbox", "unresolved", "resolved", "all"]),
    q: z.string().max(200).optional(),
    types: list.pipe(z.array(notificationTypeSchema)).optional(),
    entityTypes: list.pipe(z.array(z.enum(notificationEntityTypes))).optional(),
    // recipientKeys: "user:<id>" or "team:<id>".
    recipients: list.optional(),
    sort: z.enum(notificationSorts).optional(),
    repeats: z.enum(["collapse", "show"]).optional(),
  })
  .strict();

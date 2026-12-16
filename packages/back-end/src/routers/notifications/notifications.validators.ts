import { z } from "zod";
import {
  notificationEntityTypes,
  notificationTypeSchema,
} from "shared/validators";

const list = z
  .string()
  .max(2000)
  .transform((s) => s.split(","));

export const listNotificationsQuery = z
  .object({
    cursor: z.string().max(100).optional(),
    limit: z.string().regex(/^\d+$/).optional(),
    // "all" includes read and settled rows.
    view: z.enum(["relevant", "all"]).optional(),
    // "important" unless everything is asked for.
    priority: z.enum(["important", "all"]).optional(),
    q: z.string().max(200).optional(),
    types: list.pipe(z.array(notificationTypeSchema)).optional(),
    entityTypes: list.pipe(z.array(z.enum(notificationEntityTypes))).optional(),
    // recipientKeys: "user:<id>" or "team:<id>".
    recipients: list.optional(),
    sort: z.enum(["newest", "oldest"]).optional(),
    // Repeats of one kind of news about one draft show once unless asked for.
    repeats: z.enum(["collapse", "show"]).optional(),
  })
  .strict();

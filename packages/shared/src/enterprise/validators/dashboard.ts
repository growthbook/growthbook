import { z } from "zod";
import {
  dateGranularity,
  baseExplorationConfigValidator,
} from "../../validators/product-analytics";
import { namedSchema } from "../../validators/openapi-helpers";
import {
  ownerEmailField,
  ownerField,
  ownerInputField,
} from "../../validators/owner-field";

import {
  apiCreateDashboardBlockInterface,
  apiDashboardBlockInterface,
  blockComparisonValidator,
  dashboardBlockInterface,
  DASHBOARD_GRID_COLS,
  DASHBOARD_GRID_ROW_HEIGHT_DEFAULT,
} from "./dashboard-block";

export const dashboardEditLevel = z.enum(["published", "private"]);
export const dashboardShareLevel = z.enum(["published", "private"]);
export const dashboardUpdateSchedule = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("stale"),
      hours: z.number(),
    })
    .strict(),
  z
    .object({
      type: z.literal("cron"),
      cron: z.string(),
    })
    .strict(),
]);

export const dashboardGridConfig = z
  .object({
    cols: z
      .number()
      .int()
      .min(1)
      .max(DASHBOARD_GRID_COLS)
      .default(DASHBOARD_GRID_COLS),
    rowHeight: z
      .number()
      .int()
      .min(8)
      .default(DASHBOARD_GRID_ROW_HEIGHT_DEFAULT),
  })
  .strict();
export type DashboardGridConfig = z.infer<typeof dashboardGridConfig>;

export const dashboardGlobalControlsValidator = z
  .object({
    dateRange: baseExplorationConfigValidator.shape.dateRange.optional(),
    dateGranularity: z.enum(dateGranularity).optional(),
    // Experiment-block filters, applied per-block via globalControlSettings.
    // `projects: []` means all projects; absent means no dashboard-wide filter.
    projects: z.array(z.string()).optional(),
    experimentSearchString: z.string().optional(),
  })
  .strict();
export type DashboardGlobalControls = z.infer<
  typeof dashboardGlobalControlsValidator
>;

export const DASHBOARD_ANNOTATION_TEXT_MAX = 80;
const annotationShape = {
  id: z.string(),
  date: z.iso.date(),
  endDate: z.iso.date().optional(), // Set when the note covers a range of days
  text: z.string().min(1).max(DASHBOARD_ANNOTATION_TEXT_MAX),
  userId: z.string(),
  blockId: z.string().optional(), // Absent: every chart over time on the dashboard shows it
};
// ISO days compare as text.
const endsAfterStart = (a: { date: string; endDate?: string }) =>
  !a.endDate || a.endDate > a.date;
const END_BEFORE_START = {
  message: "End date must be after the date",
  path: ["endDate"],
};
// A dated note on the dashboard's charts over time.
export const dashboardAnnotation = z
  .strictObject(annotationShape)
  .refine(endsAfterStart, END_BEFORE_START);
export type DashboardAnnotation = z.infer<typeof dashboardAnnotation>;
// What a client sends: the server gives a new note its id and records who added it.
export const dashboardAnnotationInput = z
  .strictObject({
    ...annotationShape,
    id: annotationShape.id.optional(),
    userId: annotationShape.userId.optional(),
  })
  .refine(endsAfterStart, END_BEFORE_START);
export type DashboardAnnotationInput = z.infer<typeof dashboardAnnotationInput>;

export const dashboardInterface = z
  .object({
    id: z.string(),
    uid: z.string(), // Enables sharing/linking to dashboards in future
    organization: z.string(),
    experimentId: z.string().optional(), // If an empty string, it's a general dashboard
    isDefault: z.boolean(), // Deprecated
    isDeleted: z.boolean(), // For soft-deletes (currently unused)
    isDraft: z.boolean().optional(), // Never published, readable only by its owner
    publishedVersion: z.number().int().optional(), // Absent on dashboards saved before versioning
    userId: z.string(),
    editLevel: dashboardEditLevel,
    shareLevel: dashboardShareLevel, // Only configurable for orgs with product-analytics-dashboards commercialFeature (PA) or dashboards commercialFeature (Exp)
    enableAutoUpdates: z.boolean(),
    updateSchedule: dashboardUpdateSchedule.optional(),
    title: z.string(),
    blocks: z.array(dashboardBlockInterface),
    globalControls: dashboardGlobalControlsValidator.optional(),
    // Dashboard-wide period comparison, set from the dashboard date controls.
    // Takes precedence over a block's own setting (see resolveBlockComparison)
    // and is honored on refresh and render.
    comparison: blockComparisonValidator.optional(),
    grid: dashboardGridConfig.optional(),
    annotations: z.array(dashboardAnnotation).optional(),
    projects: z.array(z.string()).optional(), // General dashboards only, experiment dashboards use the experiment's projects
    nextUpdate: z.date().optional(),
    lastUpdated: z.date().optional(),
    dateCreated: z.date(),
    dateUpdated: z.date(),
  })
  .strict();

export const apiDashboardInterface = namedSchema(
  "Dashboard",
  dashboardInterface
    .omit({
      nextUpdate: true,
      lastUpdated: true,
      dateCreated: true,
      dateUpdated: true,
      blocks: true,
    })
    .safeExtend({
      nextUpdate: z.iso.datetime().optional(),
      lastUpdated: z.iso.datetime().optional(),
      dateCreated: z.iso.datetime(),
      dateUpdated: z.iso.datetime(),
      blocks: z.array(apiDashboardBlockInterface),
      owner: ownerField,
      ownerEmail: ownerEmailField,
    }),
);

/** A GET response is a superset of what a write accepts; drop the extra rather than reject it. */
function withoutKeys(raw: unknown, keys: readonly string[]): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const copy = { ...(raw as Record<string, unknown>) };
  for (const key of keys) {
    delete copy[key];
  }
  return copy;
}

/** Every block on a create is new, so none of them may carry server-owned keys. */
const apiCreateDashboardBlock = z.preprocess(
  (raw) => withoutKeys(raw, ["id", "uid", "organization"]),
  apiCreateDashboardBlockInterface,
);

/**
 * `{ "id": "dshblk_…" }` carries a saved block through untouched. An update
 * replaces the whole list, and re-sending tiles verbatim just to keep them is a
 * transcription job — write out only the blocks you are actually changing.
 */
export const dashboardBlockRef = z.strictObject({ id: z.string().min(1) });
export type DashboardBlockRef = z.infer<typeof dashboardBlockRef>;

export function isDashboardBlockRef(
  block: unknown,
): block is DashboardBlockRef {
  return dashboardBlockRef.safeParse(block).success;
}

/**
 * A saved block sent in full: the create shape plus the `id` that says which
 * tile it is. `uid` and `organization` are the server's — accepted so a block
 * copied straight from the `GET` parses, ignored on the way in. Sharing the
 * create shape is what lets an edit drop `explorerAnalysisId` to re-run a chart.
 */
const apiUpdateSavedBlockOptions = apiCreateDashboardBlockInterface.options.map(
  (option) =>
    option.extend({
      id: z.string().min(1),
      uid: z.string().optional(),
      organization: z.string().optional(),
    }),
);
const apiUpdateSavedBlock = z.discriminatedUnion(
  "type",
  apiUpdateSavedBlockOptions as [
    (typeof apiUpdateSavedBlockOptions)[number],
    ...(typeof apiUpdateSavedBlockOptions)[number][],
  ],
);

const apiUpdateDashboardBlock = z.preprocess(
  // A block whose id was removed to re-add it as a new tile still carries the
  // server keys from the GET; drop those rather than reject it.
  (raw) => {
    const id = (raw as { id?: unknown } | null)?.id;
    if (typeof id === "string" && id) return raw;
    return withoutKeys(raw, ["uid", "organization"]);
  },
  // Ref first: it is strict, so a fuller block falls through to the shapes below.
  z.union([
    dashboardBlockRef,
    apiUpdateSavedBlock,
    apiCreateDashboardBlockInterface,
  ]),
);

const apiCreateDashboardFields = z
  .object({
    title: z.string().describe("The display name of the Dashboard"),
    editLevel: z
      .enum(["published", "private"])
      .describe(
        'Dashboards that are "published" are editable by organization members with appropriate permissions',
      ),
    shareLevel: z
      .enum(["published", "private"])
      .describe(
        'General Dashboards only. Dashboards that are "published" are viewable by organization members with appropriate permissions',
      ),
    enableAutoUpdates: z
      .boolean()
      .describe(
        "If enabled for a General Dashboard, also requires an updateSchedule",
      ),
    updateSchedule: z
      .union([
        z.strictObject({ type: z.literal("stale"), hours: z.number() }),
        z.strictObject({ type: z.literal("cron"), cron: z.string() }),
      ])
      .describe(
        "General Dashboards only. Experiment Dashboards update based on the parent experiment instead",
      )
      .optional(),
    experimentId: z
      .string()
      .describe(
        "The parent experiment for an Experiment Dashboard, or undefined for a general dashboard",
      )
      .optional(),
    projects: z
      .array(z.string())
      .describe(
        "General Dashboards only, Experiment Dashboards use the experiment's projects",
      )
      .optional(),
    globalControls: dashboardGlobalControlsValidator.optional(),
    comparison: blockComparisonValidator
      .optional()
      .describe(
        "Dashboard-wide compare-to-previous-period. Takes precedence over any " +
          "per-block comparison.",
      ),
    blocks: z.array(apiCreateDashboardBlock),
  })
  .strict();

/** Everything a GET returns that a write cannot set — derived, so a new field can't be missed. */
const READ_ONLY_DASHBOARD_FIELDS = Object.keys(dashboardInterface.shape).filter(
  (key) => !(key in apiCreateDashboardFields.shape),
);

/**
 * Display-only, so every write drops it. On the response rather than the stored
 * doc, so the read-only derivation above misses it.
 */
const DISPLAY_ONLY_FIELDS = ["ownerEmail"] as const;

/** An empty string would otherwise read as "omitted" and silently keep the default owner. */
const dashboardOwnerInput = ownerInputField.min(
  1,
  "Owner must be the user id or email of an organization member.",
);

/** `owner` too: a v1 create always belongs to the caller, so a GET's owner is ignored. */
export const apiCreateDashboardBody = z.preprocess(
  (raw) =>
    withoutKeys(raw, [
      ...READ_ONLY_DASHBOARD_FIELDS,
      ...DISPLAY_ONLY_FIELDS,
      "owner",
    ]),
  apiCreateDashboardFields,
);
export type ApiCreateDashboardBody = z.infer<typeof apiCreateDashboardBody>;

export const apiCreateDashboardBodyV2 = z.preprocess(
  (raw) =>
    withoutKeys(raw, [
      ...READ_ONLY_DASHBOARD_FIELDS.filter((key) => key !== "isDraft"),
      ...DISPLAY_ONLY_FIELDS,
    ]),
  apiCreateDashboardFields.extend({
    isDraft: z
      .boolean()
      .optional()
      .describe(
        "Create the dashboard unpublished: only its owner can see it until its draft is published with POST /v2/dashboards/{id}/draft/publish. Send `blocks: []` and add blocks to the draft one at a time.",
      ),
    owner: dashboardOwnerInput
      .optional()
      .describe(
        "The userId or email address of the owner. If an email address is provided, it will be used to look up the userId of the matching organization member. If an ID is provided, it will be validated as existing in the organization. Optional when authenticating with a Personal Access Token (PAT): when omitted, the owner defaults to the PAT's user. Required when authenticating with an organization secret API key (which has no associated user): omitting it fails with a 400. A private dashboard created with an organization secret API key can only be retrieved or updated using its owner's Personal Access Token (PAT).",
      ),
  }),
);

const apiUpdateDashboardFields = apiCreateDashboardFields
  .omit({ experimentId: true, blocks: true })
  .extend({
    blocks: z.array(apiUpdateDashboardBlock),
    owner: dashboardOwnerInput
      .optional()
      .describe(
        "The userId or email address of the owner. If an email address is provided, it will be used to look up the userId of the matching organization member. If an ID is provided, it will be validated as existing in the organization. Omit to leave the current owner unchanged.",
      ),
  })
  .partial();

/** `experimentId` too: an update cannot reparent a dashboard, but a GET still returns it. */
export const apiUpdateDashboardBody = z.preprocess(
  (raw) =>
    withoutKeys(raw, [
      ...READ_ONLY_DASHBOARD_FIELDS,
      ...DISPLAY_ONLY_FIELDS,
      "experimentId",
    ]),
  apiUpdateDashboardFields,
);
export type ApiUpdateDashboardBody = z.infer<typeof apiUpdateDashboardBody>;

export const apiGetDashboardsForExperimentValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: z.strictObject({ experimentId: z.string() }),
};
export const apiGetDashboardsForExperimentReturn = z.strictObject({
  dashboards: z.array(apiDashboardInterface),
});
export type ApiGetDashboardsForExperimentReturn = z.infer<
  typeof apiGetDashboardsForExperimentReturn
>;
export type DashboardInterface = z.infer<typeof dashboardInterface>;
export type ApiDashboardInterface = z.infer<typeof apiDashboardInterface>;

export type DashboardEditLevel = z.infer<typeof dashboardEditLevel>;
export type DashboardShareLevel = z.infer<typeof dashboardShareLevel>;
export type DashboardUpdateSchedule = z.infer<typeof dashboardUpdateSchedule>;

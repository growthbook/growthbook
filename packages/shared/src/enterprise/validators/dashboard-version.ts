import { z } from "zod";
import { componentSchema, namedSchema } from "../../validators/openapi-helpers";
import { dashboardInterface } from "./dashboard";
import {
  apiCreateDashboardBlockInterface,
  apiDashboardBlockInterface,
  createDashboardBlockInterface,
  dashboardBlockInterface,
} from "./dashboard-block";

export const dashboardVersionContent = dashboardInterface.pick({
  title: true,
  blocks: true,
  globalControls: true,
  comparison: true,
  grid: true,
  annotations: true,
});
export type DashboardVersionContent = z.infer<typeof dashboardVersionContent>;

// A dashboard revision as the dashboard pages read it: whole content, not a patch.

// The dashboard-wide settings a draft can change or revert one at a time.
export const dashboardVersionSetting = z.enum([
  "title",
  "globalControls",
  "comparison",
  "annotations",
]);
export type DashboardVersionSetting = z.infer<typeof dashboardVersionSetting>;

export const dashboardVersionChange = z
  .object({
    type: z.enum(["block-added", "block-edited", "block-removed", "settings"]),
    blockId: z.string().optional(),
    userId: z.string(),
    // Only the block's place or size on the grid changed.
    moved: z.boolean().optional(),
    date: z.date(),
  })
  .strict();
export type DashboardVersionChange = z.infer<typeof dashboardVersionChange>;

export const dashboardVersionInterface = z
  .object({
    id: z.string(),
    organization: z.string(),
    dashboardId: z.string(),
    version: z.number().int().min(1), // The revision's number: each person's draft takes the next one
    status: z.enum(["draft", "published"]),
    content: dashboardVersionContent,
    changes: z.array(dashboardVersionChange),
    note: z.string().optional(),
    publishedBy: z.string().optional(),
    datePublished: z.date().optional(),
    dateCreated: z.date(),
    dateUpdated: z.date(),
  })
  .strict();
export type DashboardVersionInterface = z.infer<
  typeof dashboardVersionInterface
>;

const removeBlockOp = z.strictObject({
  op: z.literal("remove-block"),
  blockId: z.string(),
});
const setSettingsOp = z.strictObject({
  op: z.literal("set-settings"),
  settings: dashboardVersionContent
    .omit({ blocks: true, annotations: true })
    .partial(),
});
const blockIndex = z.number().int().min(0).optional();

export const dashboardDraftOp = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("add-block"),
    block: dashboardBlockInterface,
    index: blockIndex,
  }),
  z.strictObject({
    op: z.literal("update-block"),
    block: dashboardBlockInterface,
  }),
  removeBlockOp,
  setSettingsOp,
]);
export type DashboardDraftOp = z.infer<typeof dashboardDraftOp>;

// What a client sends: a new block has no server-generated ids yet.
export const dashboardDraftOpInput = z.union([
  z.strictObject({
    op: z.literal("add-block"),
    block: createDashboardBlockInterface,
    index: blockIndex,
  }),
  dashboardDraftOp,
]);
export type DashboardDraftOpInput = z.infer<typeof dashboardDraftOpInput>;

// ---- Public REST API shapes

// Named so the spec holds the block schemas once instead of once per draft route.
const apiDraftBlock = componentSchema(
  "DashboardBlock",
  apiDashboardBlockInterface,
);
const apiDraftBlockInput = componentSchema(
  "DashboardBlockInput",
  apiCreateDashboardBlockInterface,
);

export const apiDashboardDraft = namedSchema(
  "DashboardDraft",
  z.object({
    dashboardId: z.string(),
    version: z
      .number()
      .int()
      .describe("The version this draft becomes when it is published."),
    title: z.string(),
    globalControls: dashboardVersionContent.shape.globalControls,
    blocks: z.array(apiDraftBlock),
    dateUpdated: z.iso.datetime(),
  }),
);
export type ApiDashboardDraft = z.infer<typeof apiDashboardDraft>;

const draftParams = z.strictObject({ id: z.string() });
const draftBlockParams = z.strictObject({
  id: z.string(),
  blockId: z.string(),
});

export const apiDashboardDraftReturn = z.object({ draft: apiDashboardDraft });
export const apiDashboardDraftBlockReturn = z.object({
  block: apiDraftBlock,
  draft: apiDashboardDraft,
});

export const apiGetDashboardDraftValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: draftParams,
};
export const apiUpdateDashboardDraftValidator = {
  bodySchema: z.strictObject({
    title: z.string().optional(),
    globalControls: dashboardVersionContent.shape.globalControls,
    comparison: dashboardVersionContent.shape.comparison,
  }),
  querySchema: z.never(),
  paramsSchema: draftParams,
};
export const apiAddDashboardDraftBlockValidator = {
  bodySchema: apiDraftBlockInput,
  querySchema: z.never(),
  paramsSchema: draftParams,
};
export const apiReplaceDashboardDraftBlockValidator = {
  bodySchema: apiDraftBlockInput,
  querySchema: z.never(),
  paramsSchema: draftBlockParams,
};
export const apiRemoveDashboardDraftBlockValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: draftBlockParams,
};
export const apiPublishDashboardDraftValidator = {
  bodySchema: z.strictObject({
    note: z.string().optional().describe("Shown in the version history."),
  }),
  querySchema: z.never(),
  paramsSchema: draftParams,
};

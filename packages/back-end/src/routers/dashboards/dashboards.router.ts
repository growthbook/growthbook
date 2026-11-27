import express from "express";
import { z } from "zod";
import {
  blockComparisonValidator,
  createDashboardBlockInterface,
  dashboardBlockInterface,
  dashboardDraftOpInput,
  dashboardGlobalControlsValidator,
  legacyDashboardBlockInterface,
  dashboardEditLevel,
  dashboardShareLevel,
  dashboardUpdateSchedule,
  dashboardVersionSetting,
} from "shared/enterprise";
import { aiChatMentionValidator } from "shared/validators";
import { aiModelValidator } from "back-end/src/routers/ai/ai.validators";
import { wrapController } from "back-end/src/routers/wrapController";
import { validateRequestMiddleware } from "back-end/src/routers/utils/validateRequestMiddleware";
import {
  cancelChat,
  deleteChat,
  getChat,
} from "back-end/src/routers/utils/chat-controllers";
import * as rawDashboardsController from "./dashboards.controller";

const router = express.Router();
const dashboardsController = wrapController(rawDashboardsController);
// Conversation reads and cancels are the same for every agent.
const chatController = wrapController({ cancelChat, deleteChat, getChat });

const dashboardParams = z.object({ id: z.string() }).strict();
export const createDashboardBody = z
  .object({
    experimentId: z.string().optional(),
    title: z.string(),
    editLevel: dashboardEditLevel,
    shareLevel: dashboardShareLevel,
    enableAutoUpdates: z.boolean(),
    updateSchedule: dashboardUpdateSchedule.optional(),
    globalControls: dashboardGlobalControlsValidator.optional(),
    comparison: blockComparisonValidator.optional(),
    blocks: z.array(createDashboardBlockInterface),
    projects: z.array(z.string()).optional(),
    userId: z.string().optional(),
    isDraft: z.boolean().optional(),
  })
  .strict();

export const updateDashboardBody = z
  .object({
    title: z.string().optional(),
    editLevel: dashboardEditLevel.optional(),
    userId: z.string().optional(),
    shareLevel: dashboardShareLevel.optional(),
    enableAutoUpdates: z.boolean().optional(),
    updateSchedule: dashboardUpdateSchedule.optional(),
    globalControls: dashboardGlobalControlsValidator.optional(),
    // Dashboard-wide period comparison. Declared here because the body is
    // `.strict()` — without it the field is rejected rather than ignored, so
    // the dashboard-level compare toggle can never persist.
    comparison: blockComparisonValidator.optional(),
    projects: z.array(z.string()).optional(),
    blocks: z
      .array(
        z.union([
          createDashboardBlockInterface,
          dashboardBlockInterface,
          legacyDashboardBlockInterface,
        ]),
      )
      .optional(),
  })
  .strict();

export const saveDashboardDraftBody = updateDashboardBody
  .pick({
    title: true,
    blocks: true,
    globalControls: true,
    comparison: true,
  })
  // The draft the blocks were edited from, or null for none; one changed since is refused.
  .extend({ dateUpdated: z.iso.datetime().nullable().optional() });

export const revertDashboardDraftBody = z
  .object({
    blockId: z.string().optional(),
    setting: dashboardVersionSetting.optional(),
  })
  .strict()
  .refine((b) => !b.blockId !== !b.setting, {
    message: "Send exactly one of blockId or setting",
  });

export const addDashboardCommentBody = z
  .object({
    threadId: z.string().optional(),
    blockId: z.string().optional(),
    annotationDate: z.iso.date().optional(),
    annotationEndDate: z.iso.date().optional(),
    // Every viewer loads every thread.
    content: z.string().max(10000),
    sentToAI: z.boolean().optional(),
    // With threadId: the index of the comment this reply answers.
    replyTo: z.number().int().min(0).optional(),
  })
  .strict();

export const editDashboardAnnotationBody = z
  .object({
    content: z.string().max(10000),
    annotationDate: z.iso.date(),
    annotationEndDate: z.iso.date().optional(),
  })
  .strict();

export const publishDashboardDraftBody = z
  .object({
    note: z.string().optional(),
    dateUpdated: z.iso.datetime().optional(),
  })
  .strict();

const conversationParams = z
  .object({ conversationId: z.string().min(1) })
  .strict();

// Before the /:id routes so "chat" is never read as a dashboard id.
router.post(
  "/chat",
  validateRequestMiddleware({
    body: z
      .object({
        message: z.string().min(1),
        conversationId: z.string().min(1),
        // Absent while planning a dashboard that does not exist yet.
        dashboardId: z.string().min(1).optional(),
        datasourceId: z.string(),
        mode: z.enum(["build", "ask"]).optional(),
        model: aiModelValidator,
        mentions: aiChatMentionValidator.array().optional(),
        // The reply to a parked action, such as a query's cost approval.
        confirmActionId: z.string().min(1).optional(),
        confirmDecision: z.enum(["confirm", "cancel"]).optional(),
      })
      .strict(),
  }),
  dashboardsController.postDashboardBuilderChat,
);
router.get("/chat", dashboardsController.listDashboardPlanningChats);
router.get(
  "/chat/:conversationId",
  validateRequestMiddleware({ params: conversationParams }),
  chatController.getChat,
);
router.delete(
  "/chat/:conversationId",
  validateRequestMiddleware({ params: conversationParams }),
  chatController.deleteChat,
);
router.post(
  "/chat/:conversationId/cancel",
  validateRequestMiddleware({ params: conversationParams }),
  chatController.cancelChat,
);

router.get(
  "/",
  validateRequestMiddleware({
    query: z
      .object({ includeExperimentDashboards: z.string().optional() })
      .strict(),
  }),
  dashboardsController.getAllDashboards,
);

router.get(
  "/by-experiment/:experimentId",
  validateRequestMiddleware({
    params: z.object({ experimentId: z.string() }).strict(),
  }),
  dashboardsController.getDashboardsForExperiment,
);

router.post(
  "/",
  validateRequestMiddleware({ body: createDashboardBody }),
  dashboardsController.createDashboard,
);

router.get(
  "/:id",
  validateRequestMiddleware({ params: dashboardParams }),
  dashboardsController.getDashboard,
);
router.put(
  "/:id",
  validateRequestMiddleware({
    body: updateDashboardBody,
    params: dashboardParams,
  }),
  dashboardsController.updateDashboard,
);

router.delete(
  "/:id",
  validateRequestMiddleware({ params: dashboardParams }),
  dashboardsController.deleteDashboard,
);

router.post(
  "/:id/refresh",
  validateRequestMiddleware({ params: dashboardParams }),
  dashboardsController.refreshDashboardData,
);

router.get(
  "/:id/snapshots",
  validateRequestMiddleware({ params: dashboardParams }),
  dashboardsController.getDashboardSnapshots,
);

router.get(
  "/:id/draft",
  validateRequestMiddleware({ params: dashboardParams }),
  dashboardsController.getDashboardDraft,
);
router.put(
  "/:id/draft",
  validateRequestMiddleware({
    body: saveDashboardDraftBody,
    params: dashboardParams,
  }),
  dashboardsController.saveDashboardDraft,
);
router.post(
  "/:id/draft",
  validateRequestMiddleware({ params: dashboardParams }),
  dashboardsController.createDashboardDraft,
);
router.post(
  "/:id/draft/ops",
  validateRequestMiddleware({
    body: dashboardDraftOpInput,
    params: dashboardParams,
  }),
  dashboardsController.editDashboardDraft,
);
router.post(
  "/:id/draft/summary",
  validateRequestMiddleware({ params: dashboardParams }),
  dashboardsController.summarizeDashboardDraft,
);
router.get(
  "/:id/comments",
  validateRequestMiddleware({ params: dashboardParams }),
  dashboardsController.getDashboardComments,
);
router.post(
  "/:id/comments",
  validateRequestMiddleware({
    body: addDashboardCommentBody,
    params: dashboardParams,
  }),
  dashboardsController.addDashboardComment,
);
router.put(
  "/:id/comments/:threadId",
  validateRequestMiddleware({
    // With a comment index, resolves that comment; without one, the whole thread.
    body: z
      .object({ resolved: z.boolean(), comment: z.number().int().min(0) })
      .partial({ comment: true })
      .strict(),
    params: dashboardParams.extend({ threadId: z.string() }),
  }),
  dashboardsController.resolveDashboardComment,
);
router.put(
  "/:id/comments/:threadId/annotation",
  validateRequestMiddleware({
    body: editDashboardAnnotationBody,
    params: dashboardParams.extend({ threadId: z.string() }),
  }),
  dashboardsController.editDashboardAnnotation,
);
router.get(
  "/:id/versions",
  validateRequestMiddleware({ params: dashboardParams }),
  dashboardsController.getDashboardVersions,
);
router.post(
  "/:id/draft/restore",
  validateRequestMiddleware({
    body: z.object({ version: z.number().int() }).strict(),
    params: dashboardParams,
  }),
  dashboardsController.restoreDashboardVersion,
);
router.post(
  "/:id/draft/revert",
  validateRequestMiddleware({
    body: revertDashboardDraftBody,
    params: dashboardParams,
  }),
  dashboardsController.revertDashboardDraftChange,
);
router.post(
  "/:id/draft/undo",
  validateRequestMiddleware({ params: dashboardParams }),
  dashboardsController.undoDashboardDraft,
);
router.post(
  "/:id/draft/publish",
  validateRequestMiddleware({
    body: publishDashboardDraftBody,
    params: dashboardParams,
  }),
  dashboardsController.publishDashboardDraft,
);
router.delete(
  "/:id/draft",
  validateRequestMiddleware({ params: dashboardParams }),
  dashboardsController.discardDashboardDraft,
);

export { router as dashboardsRouter };

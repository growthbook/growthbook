import express from "express";
import { z } from "zod";
import {
  productAnalyticsRunRequestBodyValidator,
  internalExplorationConfigValidator,
  aiChatFeedbackRatingValidator,
  aiChatMentionValidator,
  aiChatSnapshotIdValidator,
} from "shared/validators";
import { aiModelValidator } from "back-end/src/routers/ai/ai.validators";
import { wrapController } from "back-end/src/routers/wrapController";
import { validateRequestMiddleware } from "back-end/src/routers/utils/validateRequestMiddleware";
import * as rawProductAnalyticsController from "./product-analytics.controller";

const router = express.Router();

const productAnalyticsController = wrapController(
  rawProductAnalyticsController,
);

router.get(
  "/exploration/:id",
  validateRequestMiddleware({ params: z.object({ id: z.string() }).strict() }),
  productAnalyticsController.getExplorationById,
);

router.post(
  "/run",
  validateRequestMiddleware({
    body: productAnalyticsRunRequestBodyValidator,
    query: z
      .object({ cache: z.enum(["preferred", "required", "never"]) })
      .optional(),
  }),
  productAnalyticsController.postProductAnalyticsRun,
);

router.post(
  "/cached",
  validateRequestMiddleware({
    body: z.object({ config: internalExplorationConfigValidator }).strict(),
  }),
  productAnalyticsController.postProductAnalyticsCached,
);

router.post(
  "/chat",
  validateRequestMiddleware({
    body: z
      .object({
        message: z.string().min(1),
        conversationId: z.string().min(1),
        datasourceId: z.string(),
        model: aiModelValidator,
        mentions: aiChatMentionValidator.array().optional(),
        // A "Run again" on a chart whose results were removed
        rerunSnapshotId: aiChatSnapshotIdValidator.optional(),
      })
      .strict(),
  }),
  productAnalyticsController.postChat,
);

router.get("/chat", productAnalyticsController.listChats);

router.get(
  "/chat/:conversationId",
  validateRequestMiddleware({
    params: z.object({ conversationId: z.string().min(1) }).strict(),
  }),
  productAnalyticsController.getChat,
);

router.post(
  "/chat/:conversationId/cancel",
  validateRequestMiddleware({
    params: z.object({ conversationId: z.string().min(1) }).strict(),
  }),
  productAnalyticsController.cancelChat,
);

router.post(
  "/chat/:conversationId/feedback",
  validateRequestMiddleware({
    params: z.object({ conversationId: z.string().min(1) }).strict(),
    body: z
      .object({
        messageId: z.string().min(1),
        rating: aiChatFeedbackRatingValidator.nullable(),
        comment: z.string().optional(),
      })
      .strict(),
  }),
  productAnalyticsController.postChatFeedback,
);

router.delete(
  "/chat/:conversationId",
  validateRequestMiddleware({
    params: z.object({ conversationId: z.string().min(1) }).strict(),
  }),
  productAnalyticsController.deleteChat,
);

export { router as productAnalyticsRouter };

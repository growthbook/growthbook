import express from "express";
import { z } from "zod";
import { reviewerRefSchema } from "shared/validators";
import { inboxLanes } from "back-end/src/reviews/inbox";
import { requireNotificationCenter } from "back-end/src/middleware/requireNotificationCenter";
import { wrapController } from "back-end/src/routers/wrapController";
import { validateRequestMiddleware } from "back-end/src/routers/utils/validateRequestMiddleware";
import * as rawReviewsController from "./reviews.controller";

const router = express.Router();

const reviewsController = wrapController(rawReviewsController);

// Only the flag's own review pages call these routes.
router.use(requireNotificationCenter);

const reviewerList = z.array(reviewerRefSchema).max(50);

const reviewersPatchBody = z
  .object({
    add: reviewerList.optional(),
    remove: reviewerList.optional(),
    reRequest: reviewerList.optional(),
    allowNonApprovers: z.boolean().optional(),
  })
  .strict()
  .refine((b) => !!(b.add?.length || b.remove?.length || b.reRequest?.length), {
    message: "Add, remove or re-request at least one reviewer",
  });

const refParams = z
  .object({ engine: z.enum(["feature", "generic"]), ref: z.string().min(1) })
  .strict();

router.get(
  "/inbox",
  validateRequestMiddleware({
    query: z
      .object({
        lane: z.enum(inboxLanes).optional(),
        group: z.enum(["none", "parent"]).optional(),
        cursor: z.string().max(500).optional(),
        q: z.string().max(200).optional(),
      })
      .strict(),
  }),
  reviewsController.getInboxRoute,
);

// Before /:engine/:ref, which would take it.
router.get(
  "/inbox/position",
  validateRequestMiddleware({ query: refParams }),
  reviewsController.getInboxPositionRoute,
);

router.get(
  "/:engine/:ref",
  validateRequestMiddleware({ params: refParams }),
  reviewsController.getReviewView,
);

router.patch(
  "/:engine/:ref/reviewers",
  validateRequestMiddleware({
    params: refParams,
    body: reviewersPatchBody,
  }),
  reviewsController.patchReviewers,
);

export { router as reviewsRouter };

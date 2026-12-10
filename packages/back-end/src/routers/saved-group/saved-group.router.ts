import express from "express";
import { z } from "zod";
import {
  postSavedGroupBodyValidator,
  paginationQueryFields,
  postSavedGroupWarehouseImportBodyValidator,
  postSavedGroupUploadBodyValidator,
  putSavedGroupBodyValidator,
} from "shared/validators";
import { wrapController } from "back-end/src/routers/wrapController";
import { validateRequestMiddleware } from "back-end/src/routers/utils/validateRequestMiddleware";
import * as rawSavedGroupController from "./saved-group.controller";

const router = express.Router();

const savedGroupController = wrapController(rawSavedGroupController);

router.get("/", savedGroupController.getSavedGroups);

router.get("/draft-states", savedGroupController.getSavedGroupDraftStates);

router.get(
  "/metadata",
  validateRequestMiddleware({
    query: z.object({ ids: z.string() }).strict(),
  }),
  savedGroupController.getSavedGroupsMetadata,
);

router.get(
  "/:id/references",
  validateRequestMiddleware({
    params: z.object({ id: z.string() }).strict(),
  }),
  savedGroupController.getSavedGroupReferences,
);

router.get(
  "/:id",
  validateRequestMiddleware({
    params: z
      .object({
        id: z.string(),
      })
      .strict(),
  }),
  savedGroupController.getSavedGroup,
);

router.post(
  "/",
  validateRequestMiddleware({
    body: postSavedGroupBodyValidator,
  }),
  savedGroupController.postSavedGroup,
);

router.post(
  "/:id/add-items",
  validateRequestMiddleware({
    params: z
      .object({
        id: z.string(),
      })
      .strict(),
    body: z
      .object({
        items: z.array(z.string()),
      })
      .strict(),
  }),
  savedGroupController.postSavedGroupAddItems,
);

router.post(
  "/:id/remove-items",
  validateRequestMiddleware({
    params: z
      .object({
        id: z.string(),
      })
      .strict(),
    body: z
      .object({
        items: z.array(z.string()),
      })
      .strict(),
  }),
  savedGroupController.postSavedGroupRemoveItems,
);

router.put(
  "/:id",
  validateRequestMiddleware({
    params: z
      .object({
        id: z.string(),
      })
      .strict(),
    body: putSavedGroupBodyValidator,
  }),
  savedGroupController.putSavedGroup,
);

router.get(
  "/:id/uploads",
  validateRequestMiddleware({
    params: z.object({ id: z.string() }).strict(),
    query: z
      .object({
        ...paginationQueryFields,
        // Comma-separated version numbers, e.g. "3,7"
        versions: z
          .string()
          .regex(/^\d+(,\d+)*$/)
          // All of them are returned, so the list has the usual page cap
          .refine((v) => v.split(",").length <= 100, {
            message: "Too many versions. Request 100 or fewer.",
          })
          .optional(),
      })
      .strict(),
  }),
  savedGroupController.getSavedGroupUploads,
);

router.get(
  "/:id/uploads/:version",
  validateRequestMiddleware({
    params: z
      .object({ id: z.string(), version: z.coerce.number().int().positive() })
      .strict(),
  }),
  savedGroupController.getSavedGroupUpload,
);

router.get(
  "/:id/uploads/:version/download-url",
  validateRequestMiddleware({
    params: z
      .object({ id: z.string(), version: z.coerce.number().int().positive() })
      .strict(),
  }),
  savedGroupController.getSavedGroupUploadDownloadUrl,
);

router.delete(
  "/:id/uploads/:version",
  validateRequestMiddleware({
    params: z
      .object({ id: z.string(), version: z.coerce.number().int().positive() })
      .strict(),
  }),
  savedGroupController.deleteSavedGroupUpload,
);

router.post(
  "/:id/upload-url",
  validateRequestMiddleware({
    params: z.object({ id: z.string() }).strict(),
  }),
  savedGroupController.postSavedGroupUploadUrl,
);

router.post(
  "/:id/uploads",
  validateRequestMiddleware({
    params: z.object({ id: z.string() }).strict(),
    body: postSavedGroupUploadBodyValidator,
  }),
  savedGroupController.postSavedGroupUpload,
);

router.post(
  "/:id/warehouse-imports",
  validateRequestMiddleware({
    params: z.object({ id: z.string() }).strict(),
    body: postSavedGroupWarehouseImportBodyValidator,
  }),
  savedGroupController.postSavedGroupWarehouseImport,
);

router.get(
  "/:id/warehouse-imports",
  validateRequestMiddleware({
    params: z.object({ id: z.string() }).strict(),
  }),
  savedGroupController.getSavedGroupWarehouseImports,
);

router.post(
  "/:id/warehouse-imports/:importId/dismiss",
  validateRequestMiddleware({
    params: z.object({ id: z.string(), importId: z.string() }).strict(),
  }),
  savedGroupController.postSavedGroupWarehouseImportDismiss,
);

router.get(
  "/:id/warehouse-imports/:importId",
  validateRequestMiddleware({
    params: z.object({ id: z.string(), importId: z.string() }).strict(),
  }),
  savedGroupController.getSavedGroupWarehouseImport,
);

router.delete(
  "/:id",
  validateRequestMiddleware({
    params: z
      .object({
        id: z.string(),
      })
      .strict(),
  }),
  savedGroupController.deleteSavedGroup,
);

export { router as savedGroupRouter };

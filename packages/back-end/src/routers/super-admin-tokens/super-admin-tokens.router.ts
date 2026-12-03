import express from "express";
import { wrapController } from "back-end/src/routers/wrapController";
import {
  _dangerousAdminDeleteSuperAdminToken,
  _dangerousAdminGetSuperAdminTokens,
  _dangerousAdminPostSuperAdminToken,
} from "back-end/src/controllers/admin";

// Super admins managing the instance's super admin tokens
const router = express.Router();
const controller = wrapController({
  getTokens: _dangerousAdminGetSuperAdminTokens,
  postToken: _dangerousAdminPostSuperAdminToken,
  deleteToken: _dangerousAdminDeleteSuperAdminToken,
});

router.get("/admin/super-admin-tokens", controller.getTokens);
router.post("/admin/super-admin-tokens", controller.postToken);
router.delete("/admin/super-admin-tokens/:id", controller.deleteToken);

export { router as superAdminTokensRouter };

import type { Response } from "express";
import type { NotificationEntity } from "shared/validators";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import { dismissWork, listWork } from "back-end/src/work/registry";

export async function getWork(req: AuthRequest, res: Response) {
  const context = getContextFromReq(req);
  res.status(200).json({ status: 200, items: await listWork(context) });
}

export async function postDismiss(
  req: AuthRequest<{ source: string; subject: NotificationEntity }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  await dismissWork(context, [req.body]);
  res.status(200).json({ status: 200 });
}

export async function postDismissAll(req: AuthRequest, res: Response) {
  const context = getContextFromReq(req);
  await dismissWork(context, await listWork(context));
  res.status(200).json({ status: 200 });
}

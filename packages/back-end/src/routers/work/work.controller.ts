import type { Response } from "express";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import {
  dismissWork,
  listDismissedWork,
  listWork,
  restoreWork,
} from "back-end/src/work/registry";
import type { WorkItem } from "back-end/src/work/types";

export async function getWork(req: AuthRequest, res: Response) {
  const context = getContextFromReq(req);
  res.status(200).json({ status: 200, items: await listWork(context) });
}

export async function getDismissedWork(req: AuthRequest, res: Response) {
  const context = getContextFromReq(req);
  res
    .status(200)
    .json({ status: 200, items: await listDismissedWork(context) });
}

export async function postDismiss(
  req: AuthRequest<Pick<WorkItem, "source" | "subject" | "recipient">>,
  res: Response,
) {
  const context = getContextFromReq(req);
  await dismissWork(context, req.body);
  res.status(200).json({ status: 200 });
}

export async function postRestore(
  req: AuthRequest<Pick<WorkItem, "source" | "subject" | "recipient">>,
  res: Response,
) {
  const context = getContextFromReq(req);
  await restoreWork(context, req.body);
  res.status(200).json({ status: 200 });
}

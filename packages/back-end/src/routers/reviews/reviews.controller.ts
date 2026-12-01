import type { Response } from "express";
import type { ReviewersPatch } from "shared/enterprise";
import { ACTIVE_DRAFT_STATUSES } from "shared/validators";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import { BadRequestError } from "back-end/src/util/errors";
import {
  loadReviewTarget,
  parseReviewRef,
  ReviewTarget,
} from "back-end/src/reviews/targets";
import { saveReviewers } from "back-end/src/reviews/reviewersPatch";
import { NonApproverReviewerError } from "back-end/src/reviews/requestedReviewers";
import type { ReqContext } from "back-end/types/request";
import {
  getInbox,
  getInboxPosition,
  InboxLane,
} from "back-end/src/reviews/inbox";
import { buildReviewView } from "back-end/src/reviews/view";
import { featureEngineReview } from "back-end/src/reviews/adapters/feature";
import { genericEngineReview } from "back-end/src/reviews/adapters/generic";

async function engineReview(context: ReqContext, target: ReviewTarget) {
  return target.engine === "feature"
    ? featureEngineReview(context, target.feature, target.revision)
    : genericEngineReview(context, target.revision);
}

type RefParams = { engine: string; ref: string };

async function loadManageableTarget(
  req: AuthRequest<unknown, RefParams>,
): Promise<ReviewTarget> {
  const context = getContextFromReq(req);
  const target = await loadReviewTarget(
    context,
    parseReviewRef(req.params.engine, req.params.ref),
  );
  if (!target.canManageAsks) context.permissions.throwPermissionError();
  if (!(ACTIVE_DRAFT_STATUSES as readonly string[]).includes(target.status)) {
    throw new BadRequestError("Reviewers can only change on an open draft");
  }
  return target;
}

export async function patchReviewers(
  req: AuthRequest<ReviewersPatch & { allowNonApprovers?: boolean }, RefParams>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const target = await loadManageableTarget(req);
  let reloaded: ReviewTarget;
  try {
    reloaded = await saveReviewers(context, target, req.body);
  } catch (e) {
    if (!(e instanceof NonApproverReviewerError)) throw e;
    // Named, so the picker can ask whether to ask them anyway.
    return res.status(400).json({
      status: 400,
      message: e.message,
      nonApproverIds: e.userIds,
    });
  }
  const view = await buildReviewView(
    context,
    reloaded,
    await engineReview(context, reloaded),
  );
  res.status(200).json({ status: 200, reviewers: view.reviewers });
}

export async function getInboxRoute(
  req: AuthRequest<
    unknown,
    unknown,
    {
      lane?: InboxLane;
      group?: "none" | "parent";
      cursor?: string;
      q?: string;
    }
  >,
  res: Response,
) {
  const context = getContextFromReq(req);
  const inbox = await getInbox(context, {
    lane: req.query.lane ?? null,
    group: req.query.group ?? "none",
    cursor: req.query.cursor,
    q: req.query.q,
  });
  res.status(200).json({ status: 200, ...inbox });
}

export async function getInboxPositionRoute(
  req: AuthRequest<
    unknown,
    unknown,
    { engine: "feature" | "generic"; ref: string }
  >,
  res: Response,
) {
  const context = getContextFromReq(req);
  const position = await getInboxPosition(context, req.query);
  res.status(200).json({ status: 200, position });
}

export async function getReviewView(
  req: AuthRequest<unknown, RefParams>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const target = await loadReviewTarget(
    context,
    parseReviewRef(req.params.engine, req.params.ref),
  );
  res.status(200).json({
    status: 200,
    review: await buildReviewView(
      context,
      target,
      await engineReview(context, target),
    ),
  });
}

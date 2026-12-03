import { Response } from "express";
import { DiscussionParentType } from "shared/types/discussion";
import { DISCUSSION_PARENT_TYPES } from "shared/constants";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import {
  addComment,
  getDiscussionByParent,
  getDiscussionCommentCounts,
  getLastNDiscussions,
  getProjectsByParentId,
} from "back-end/src/services/discussions";
import { getContextFromReq } from "back-end/src/services/organizations";
import { getFeature } from "back-end/src/models/FeatureModel";
import { ReqContext } from "back-end/types/request";

async function canReadDiscussionParent(
  context: ReqContext,
  parentType: DiscussionParentType,
  parentId: string,
): Promise<boolean> {
  try {
    // getFeature already applies the targeting-project read scope, which the
    // primary project alone would under-grant.
    if (parentType === "feature") {
      return !!(await getFeature(context, parentId));
    }
    return context.permissions.canReadMultiProjectResource(
      await getProjectsByParentId(context, parentType, parentId),
    );
  } catch {
    // Parent not found, unreadable, or an unsupported type.
    return false;
  }
}

export async function postDiscussions(
  req: AuthRequest<
    { comment: string },
    { parentId: string; parentType: DiscussionParentType }
  >,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { org, userId, email, userName } = context;

  const { parentId, parentType } = req.params;
  const { comment } = req.body;

  try {
    const projects = await getProjectsByParentId(context, parentType, parentId);

    if (!context.permissions.canAddComment(projects)) {
      context.permissions.throwPermissionError();
    }
    await addComment(
      org.id,
      parentType,
      parentId,
      { id: userId, email: email, name: userName },
      comment,
    );
    res.status(200).json({
      status: 200,
    });
  } catch (e) {
    res.status(400).json({
      status: 400,
      message: e.message,
    });
  }
}

export async function deleteComment(
  req: AuthRequest<
    null,
    {
      parentId: string;
      parentType: DiscussionParentType;
      index: string;
    }
  >,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { org, userId } = context;
  const { parentId, parentType, index } = req.params;

  try {
    const projects = await getProjectsByParentId(context, parentType, parentId);

    if (!context.permissions.canAddComment(projects)) {
      context.permissions.throwPermissionError();
    }

    const i = parseInt(index);

    const discussion = await getDiscussionByParent(
      org.id,
      parentType,
      parentId,
    );
    if (!discussion) {
      return res.status(404).json({
        status: 404,
        message: "Discussion not found",
      });
    }

    const current = discussion.comments[parseInt(index)];
    if (current && current?.userId !== userId) {
      return res.status(403).json({
        status: 403,
        message: "Only the original author can delete a comment",
      });
    }

    discussion.comments.splice(i, 1);
    discussion.markModified("comments");

    await discussion.save();
    return res.status(200).json({
      status: 200,
    });
  } catch (e) {
    return res.status(400).json({
      status: 400,
      message: e.message || "Error deleting comment",
    });
  }
}

export async function putComment(
  req: AuthRequest<
    { comment: string },
    {
      parentId: string;
      parentType: DiscussionParentType;
      index: string;
    }
  >,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { org, userId } = context;
  const { parentId, parentType, index } = req.params;
  const { comment } = req.body;

  try {
    const projects = await getProjectsByParentId(context, parentType, parentId);

    if (!context.permissions.canAddComment(projects)) {
      context.permissions.throwPermissionError();
    }

    const i = parseInt(index);

    const discussion = await getDiscussionByParent(
      org.id,
      parentType,
      parentId,
    );
    if (!discussion || !discussion.comments[i]) {
      return res.status(404).json({
        status: 404,
        message: "Discussion not found",
      });
    }

    const current = discussion.comments[i];
    if (current.userId !== userId) {
      return res.status(403).json({
        status: 403,
        message: "Only the original author can edit a comment",
      });
    }

    current.content = comment;
    current.edited = true;
    discussion.dateUpdated = new Date();

    discussion.markModified("comments");

    await discussion.save();
    return res.status(200).json({
      status: 200,
    });
  } catch (e) {
    return res.status(400).json({
      status: 400,
      message: e.message || "Error saving comment",
    });
  }
}

export async function getDiscussion(
  req: AuthRequest<
    null,
    { parentId: string; parentType: DiscussionParentType }
  >,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { org } = context;
  const { parentId, parentType } = req.params;

  if (!(await canReadDiscussionParent(context, parentType, parentId))) {
    context.permissions.throwPermissionError();
  }

  try {
    const discussion = await getDiscussionByParent(
      org.id,
      parentType,
      parentId,
    );
    res.status(200).json({
      status: 200,
      discussion,
    });
  } catch (e) {
    res.status(400).json({
      status: 400,
      message: e.message,
    });
  }
}

// One page of cards is the realistic ask; anything beyond this is abuse or a
// bug, and each id costs its own permission lookup.
const MAX_DISCUSSION_COUNT_IDS = 100;

export async function getDiscussionCounts(
  req: AuthRequest<
    null,
    { parentType: DiscussionParentType },
    { ids?: string }
  >,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { org } = context;
  const { parentType } = req.params;

  // The route has no schema validation, so parentType is an unvalidated cast.
  // Reject unknown values rather than letting them reach the lookup switch.
  if (!DISCUSSION_PARENT_TYPES.includes(parentType)) {
    return res.status(400).json({
      status: 400,
      message: `Unsupported discussion parent type: ${parentType}`,
    });
  }

  // `?ids=a&ids=b` arrives as an array, so normalize before splitting rather
  // than assuming a string. Cap the batch: each id costs a permission lookup,
  // and they run concurrently.
  const rawIds = req.query?.ids;
  const ids = (Array.isArray(rawIds) ? rawIds.join(",") : rawIds || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .slice(0, MAX_DISCUSSION_COUNT_IDS);

  try {
    // Only return counts for parents the caller can actually read. Without
    // this, the batch endpoint leaks whether (and how many) comments exist on
    // resources the user isn't allowed to view. Mirrors the read check the
    // single-parent comment write path does via getProjectsByParentId.
    const readableIds = (
      await Promise.all(
        ids.map(async (id) =>
          (await canReadDiscussionParent(context, parentType, id)) ? id : null,
        ),
      )
    ).filter((id): id is string => id !== null);

    const counts = await getDiscussionCommentCounts(
      org.id,
      parentType,
      readableIds,
    );
    res.status(200).json({
      status: 200,
      counts,
    });
  } catch (e) {
    res.status(400).json({
      status: 400,
      message: e.message,
    });
  }
}

const RECENT_DISCUSSION_MAX_PAGES = 5;

export async function getRecentDiscussions(
  req: AuthRequest<null, { num: string }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { org } = context;
  const { num } = req.params;
  let intNum = parseInt(num);
  if (intNum > 100) intNum = 100;

  try {
    // since deletes can update the dateUpdated, we want to give ourselves a bit of buffer.
    const wanted = intNum + 5;
    const discussions: Awaited<ReturnType<typeof getLastNDiscussions>> = [];
    // Unreadable discussions can fill a page, so keep reading. Bounded so a
    // caller with little access doesn't scan the whole collection.
    for (
      let page = 0;
      page < RECENT_DISCUSSION_MAX_PAGES && discussions.length < wanted;
      page++
    ) {
      const batch = await getLastNDiscussions(org.id, wanted, page * wanted);
      const readable = await Promise.all(
        batch.map((d) =>
          canReadDiscussionParent(
            context,
            d.parentType as DiscussionParentType,
            d.parentId,
          ),
        ),
      );
      // A comment landing mid-scan shifts the offsets, so a discussion can
      // come back on a later page.
      discussions.push(
        ...batch.filter(
          (d, i) =>
            readable[i] && !discussions.some((seen) => seen.id === d.id),
        ),
      );
      if (batch.length < wanted) break;
    }

    let recent: {
      content: string;
      date: Date;
      userId: string;
      userName: string;
      userEmail: string;
      parentType: string;
      parentId: string;
    }[] = [];
    discussions.forEach((d) => {
      d.comments.forEach((c) => {
        recent.push({
          content: c.content,
          date: c.date,
          userId: c.userId,
          userName: c.userName,
          userEmail: c.userEmail,
          parentType: d.parentType,
          parentId: d.parentId,
        });
      });
    });
    recent = recent.sort((a, b) => b.date.getTime() - a.date.getTime());

    res.status(200).json({
      status: 200,
      discussions: recent.slice(0, intNum),
    });
  } catch (e) {
    res.status(400).json({
      status: 400,
      message: e.message,
    });
  }
}

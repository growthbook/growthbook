import {
  DashboardCommentThreadInterface,
  DashboardInterface,
} from "shared/enterprise";
import { ReqContext } from "back-end/types/request";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { assertDashboardBuilderOn } from "back-end/src/enterprise/services/dashboardVersions";

async function getDashboard(context: ReqContext, dashboardId: string) {
  // Reading the dashboard is what gates reading its comments.
  const dashboard = await context.models.dashboards.getById(dashboardId);
  if (!dashboard) throw new NotFoundError("Cannot find dashboard.");
  return dashboard;
}

async function getCommentableDashboard(
  context: ReqContext,
  dashboardId: string,
) {
  assertDashboardBuilderOn(context);
  const dashboard = await getDashboard(context, dashboardId);
  if (!context.permissions.canAddComment(dashboard.projects ?? [])) {
    context.permissions.throwPermissionError();
  }
  return dashboard;
}

// Threads started on the draft stay with the people who can see the draft.
function canSeeThread(
  context: ReqContext,
  dashboard: DashboardInterface,
  thread: DashboardCommentThreadInterface,
) {
  return (
    thread.version <= (dashboard.publishedVersion ?? 1) ||
    context.models.dashboards.canEdit(dashboard)
  );
}

export async function getDashboardComments(
  context: ReqContext,
  dashboardId: string,
): Promise<DashboardCommentThreadInterface[]> {
  const dashboard = await getDashboard(context, dashboardId);
  const threads =
    await context.models.dashboardComments.getAllForDashboard(dashboardId);
  return threads.filter((t) => canSeeThread(context, dashboard, t));
}

// Changes one thread the caller may see, retrying if someone else wrote to it first.
async function updateThread(
  context: ReqContext,
  dashboardId: string,
  threadId: string,
  change: (
    thread: DashboardCommentThreadInterface,
    dashboard: DashboardInterface,
  ) => Partial<
    Pick<
      DashboardCommentThreadInterface,
      "comments" | "resolved" | "annotationDate" | "annotationEndDate"
    >
  >,
): Promise<DashboardCommentThreadInterface> {
  const dashboard = await getCommentableDashboard(context, dashboardId);
  const threads = context.models.dashboardComments;
  const thread = await threads.getById(threadId);
  if (
    !thread ||
    thread.dashboardId !== dashboardId ||
    !canSeeThread(context, dashboard, thread)
  ) {
    throw new NotFoundError("Cannot find that comment thread.");
  }
  const updated = await threads.updateWithCas(
    thread.id,
    ["dateUpdated"],
    (current) => change(current, dashboard),
  );
  if (!updated) throw new NotFoundError("Cannot find that comment thread.");
  return updated;
}

// An annotation is its author's note on the chart: only they or an editor may change or remove it.
function assertOwnAnnotation(
  context: ReqContext,
  dashboard: DashboardInterface,
  thread: DashboardCommentThreadInterface,
) {
  if (
    thread.annotationDate &&
    thread.comments[0]?.userId !== context.userId &&
    !context.models.dashboards.canEdit(dashboard)
  ) {
    context.permissions.throwPermissionError();
  }
}

function assertAnnotationDays(input: {
  annotationDate?: string;
  annotationEndDate?: string;
}) {
  // ISO days compare as text.
  if (
    input.annotationDate &&
    input.annotationEndDate &&
    input.annotationEndDate <= input.annotationDate
  ) {
    throw new BadRequestError("The end date must be after the date.");
  }
}

// Starts a thread on a block, or replies to one when threadId is given.
export async function addDashboardComment(
  context: ReqContext,
  dashboardId: string,
  input: {
    threadId?: string;
    blockId?: string;
    annotationDate?: string;
    annotationEndDate?: string;
    content: string;
    sentToAI?: boolean;
  },
): Promise<DashboardCommentThreadInterface> {
  const content = input.content.trim();
  if (!content) throw new BadRequestError("A comment cannot be empty.");
  const comment = {
    userId: context.userId,
    content,
    date: new Date(),
    ...(input.sentToAI ? { sentToAI: true } : {}),
  };

  if (input.threadId) {
    return updateThread(context, dashboardId, input.threadId, (thread) => {
      // A reply reopens a thread, which would bring back a removed annotation.
      if (thread.annotationDate) {
        throw new BadRequestError("An annotation cannot be replied to.");
      }
      return { comments: [...thread.comments, comment], resolved: false };
    });
  }
  const dashboard = await getCommentableDashboard(context, dashboardId);
  const { blockId } = input;
  if (!blockId) throw new BadRequestError("A new comment needs a block.");
  assertAnnotationDays(input);
  // On a published block it outlives a discarded draft; on a draft-only block it goes with the draft.
  let version = dashboard.publishedVersion ?? 1;
  if (dashboard.isDraft || !dashboard.blocks.some((b) => b.id === blockId)) {
    const draft = context.models.dashboards.canEdit(dashboard)
      ? await context.models.dashboardVersions.getDraft(dashboard.id)
      : null;
    if (!draft?.content.blocks.some((b) => b.id === blockId)) {
      throw new NotFoundError("Cannot find that block.");
    }
    version = draft.version;
  }
  return context.models.dashboardComments.create({
    dashboardId,
    blockId,
    version,
    ...(input.annotationDate ? { annotationDate: input.annotationDate } : {}),
    ...(input.annotationDate && input.annotationEndDate
      ? { annotationEndDate: input.annotationEndDate }
      : {}),
    comments: [comment],
  });
}

export function resolveDashboardComment(
  context: ReqContext,
  dashboardId: string,
  threadId: string,
  resolved: boolean,
): Promise<DashboardCommentThreadInterface> {
  return updateThread(context, dashboardId, threadId, (thread, dashboard) => {
    assertOwnAnnotation(context, dashboard, thread);
    return { resolved };
  });
}

// Rewrites an annotation's note and days; leaving out the end date clears it.
export function editDashboardAnnotation(
  context: ReqContext,
  dashboardId: string,
  threadId: string,
  input: {
    content: string;
    annotationDate: string;
    annotationEndDate?: string;
  },
): Promise<DashboardCommentThreadInterface> {
  const content = input.content.trim();
  if (!content) throw new BadRequestError("An annotation cannot be empty.");
  assertAnnotationDays(input);
  return updateThread(context, dashboardId, threadId, (thread, dashboard) => {
    if (!thread.annotationDate) {
      throw new BadRequestError("That comment thread is not an annotation.");
    }
    assertOwnAnnotation(context, dashboard, thread);
    return {
      comments: [{ ...thread.comments[0], content }],
      annotationDate: input.annotationDate,
      annotationEndDate: input.annotationEndDate,
    };
  });
}

import type { Response } from "express";
import { type AIChatMessage } from "shared/ai-chat";
import {
  ExplorationConfig,
  ProductAnalyticsExploration,
  ExplorationCacheQuery,
  ProductAnalyticsRunRequestBody,
  internalExplorationConfigValidator,
  ProductAnalyticsRunComparisonPayload,
  type AIChatFeedbackEntry,
  type AIChatFeedbackRating,
} from "shared/validators";
import {
  buildComparisonExplorationConfig,
  computeExplorationComparisonPayload,
  getComparisonAlignmentStrategy,
  hasTimestampColumn,
  withRequestedDisplayConfig,
} from "shared/enterprise";
import { QueryInterface } from "shared/types/query";
import type { FactMetricInterface } from "shared/types/fact-table";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { canReadExplorationPopulation } from "back-end/src/enterprise/services/product-analytics-populations";
import { logger } from "back-end/src/util/logger";
import {
  findCachedProductAnalyticsExploration,
  loadExplorationCacheKeys,
  runProductAnalyticsExploration,
} from "back-end/src/enterprise/services/product-analytics";
import { getQueryById } from "back-end/src/models/QueryModel";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { ReqContext } from "back-end/types/request";
import {
  getConversationStatus,
  listConversations,
  type ConversationSummary,
} from "back-end/src/enterprise/services/conversation-buffer";
import { cancelAgentStream } from "back-end/src/enterprise/services/agent-handler";

export { postChat } from "back-end/src/enterprise/services/product-analytics-agent";

export const cancelChat = async (
  req: AuthRequest<never, { conversationId: string }, never>,
  res: Response<{ status: 200; cancelled: boolean }>,
) => {
  const context = getContextFromReq(req);
  const { conversationId } = req.params;

  const doc = await context.models.aiConversations.getById(conversationId);
  if (!doc) {
    throw new NotFoundError("Conversation not found");
  }

  const cancelled = cancelAgentStream(conversationId);

  await context.models.aiConversations.updateById(conversationId, {
    isStreaming: false,
  });

  return res.status(200).json({ status: 200, cancelled });
};

export const deleteChat = async (
  req: AuthRequest<never, { conversationId: string }, never>,
  res: Response<{ status: 200 } | { status: 404; message: string }>,
) => {
  const context = getContextFromReq(req);
  const { conversationId } = req.params;

  const doc = await context.models.aiConversations.getById(conversationId);
  if (!doc) {
    return res
      .status(404)
      .json({ status: 404, message: "Conversation not found" });
  }

  await context.models.aiConversations.deleteById(conversationId);
  return res.status(200).json({ status: 200 });
};

// An exploration's table shows the SQL of its first query
async function getExplorationQuery(
  context: ReqContext,
  exploration: ProductAnalyticsExploration | null,
): Promise<QueryInterface | null> {
  const queryId = exploration?.queries?.[0]?.query;
  return queryId ? await getQueryById(context, queryId) : null;
}

export const postProductAnalyticsRun = async (
  req: AuthRequest<
    ProductAnalyticsRunRequestBody,
    unknown,
    ExplorationCacheQuery
  >,
  res: Response<{
    status: 200;
    exploration: ProductAnalyticsExploration | null;
    query: QueryInterface | null;
    comparison?: ProductAnalyticsRunComparisonPayload & {
      query: QueryInterface | null;
      error?: string | null;
    };
  }>,
) => {
  const context = getContextFromReq(req);
  const cacheOpts = { cache: req.query.cache, allowDraftMetrics: true };
  const { config, previousTimeFrame, comparisonMode } = req.body;

  if (!previousTimeFrame) {
    const exploration = await runProductAnalyticsExploration(
      context,
      config,
      cacheOpts,
    );
    const query = await getExplorationQuery(context, exploration);
    return res.status(200).json({
      status: 200,
      exploration,
      query,
    });
  }

  if (config.chartType === "rawTable") {
    throw new BadRequestError("Raw tables do not support comparisons");
  }

  if (
    config.dataset.type === "sql" &&
    !hasTimestampColumn(config.dataset.timestampColumn)
  ) {
    throw new BadRequestError("Comparisons require a timestamp column");
  }

  const comparisonConfig: ExplorationConfig = buildComparisonExplorationConfig(
    config,
    previousTimeFrame,
  );

  // allSettled (not all): a comparison failure (timeout, upstream schema
  // change, transient warehouse issue) must not fail the whole request and
  // cost the user their primary result. Return the primary unconditionally and
  // only attach the comparison when its leg succeeded.
  const [primaryResult, comparisonResult] = await Promise.allSettled([
    runProductAnalyticsExploration(context, config, cacheOpts),
    runProductAnalyticsExploration(context, comparisonConfig, cacheOpts),
  ]);
  if (primaryResult.status === "rejected") {
    throw primaryResult.reason;
  }
  const exploration = primaryResult.value;
  let comparisonError: string | null = null;
  if (comparisonResult.status === "rejected") {
    logger.warn(
      { err: comparisonResult.reason },
      "Failed to run product analytics comparison query; returning primary only",
    );
    comparisonError =
      comparisonResult.reason instanceof Error
        ? comparisonResult.reason.message
        : "Failed to run the comparison query";
  }
  const comparisonExploration =
    comparisonResult.status === "fulfilled" ? comparisonResult.value : null;

  const query = await getExplorationQuery(context, exploration);
  const comparisonQuery = await getExplorationQuery(
    context,
    comparisonExploration,
  );

  const metricIds =
    config.dataset.type === "metric"
      ? config.dataset.values
          .map((v) => v.metricId)
          .filter((id): id is string => Boolean(id))
      : [];
  const metrics = metricIds.length
    ? await context.models.factMetrics.getByIds(metricIds)
    : [];
  const metricsById = new Map(metrics.map((m) => [m.id, m]));
  const getFactMetricById = (id: string): FactMetricInterface | null =>
    metricsById.get(id) ?? null;

  const comparisonPayload = computeExplorationComparisonPayload(
    exploration,
    comparisonExploration,
    config,
    previousTimeFrame,
    getFactMetricById,
    getComparisonAlignmentStrategy(comparisonMode ?? "previousPeriod"),
  );

  return res.status(200).json({
    status: 200,
    exploration,
    query,
    comparison: {
      exploration: comparisonPayload.exploration,
      query: comparisonQuery,
      previousPeriod: comparisonPayload.previousPeriod,
      bigNumberTrends: comparisonPayload.bigNumberTrends,
      tableTrendsByRow: comparisonPayload.tableTrendsByRow,
      error: comparisonError ?? comparisonExploration?.error ?? null,
    },
  });
};

export const getChat = async (
  req: AuthRequest<never, { conversationId: string }, never>,
  res: Response<{
    status: 200;
    isStreaming: boolean;
    lastStreamedAt: number;
    messages: AIChatMessage[];
    feedback: AIChatFeedbackEntry[];
  }>,
) => {
  const context = getContextFromReq(req);
  const { conversationId } = req.params;
  const statusData = await getConversationStatus(
    context.models.aiConversations,
    conversationId,
  );

  if (!statusData) {
    return res.status(200).json({
      status: 200,
      isStreaming: false,
      lastStreamedAt: 0,
      messages: [],
      feedback: [],
    });
  }

  return res.status(200).json({
    status: 200,
    isStreaming: statusData.isStreaming,
    lastStreamedAt: statusData.lastStreamedAt,
    messages: statusData.messages,
    feedback: statusData.feedback,
  });
};

export const listChats = async (
  req: AuthRequest,
  res: Response<{
    status: 200;
    conversations: ConversationSummary[];
  }>,
) => {
  const context = getContextFromReq(req);
  const conversations = await listConversations(
    context.models.aiConversations,
    "product-analytics",
  );
  return res.status(200).json({ status: 200, conversations });
};

export const postChatFeedback = async (
  req: AuthRequest<
    {
      messageId: string;
      rating: AIChatFeedbackRating | null;
      comment?: string;
    },
    { conversationId: string }
  >,
  res: Response<{ status: 200; feedback: AIChatFeedbackEntry[] }>,
) => {
  const context = getContextFromReq(req);
  const { conversationId } = req.params;
  const { messageId, rating, comment } = req.body;

  const doc = await context.models.aiConversations.getById(conversationId);
  if (!doc) {
    throw new NotFoundError("Conversation not found");
  }

  const now = new Date();
  const existingFeedback = (doc.feedback ?? []) as AIChatFeedbackEntry[];
  const existingIdx = existingFeedback.findIndex(
    (f) => f.messageId === messageId,
  );

  let updatedFeedback: AIChatFeedbackEntry[];

  if (rating === null) {
    updatedFeedback = existingFeedback.filter((f) => f.messageId !== messageId);
  } else if (existingIdx >= 0) {
    updatedFeedback = existingFeedback.map((f, i) =>
      i === existingIdx
        ? { ...f, rating, comment: comment ?? "", updatedAt: now }
        : f,
    );
  } else {
    updatedFeedback = [
      ...existingFeedback,
      {
        messageId,
        rating,
        comment: comment ?? "",
        userId: context.userId,
        createdAt: now,
        updatedAt: now,
      },
    ];
  }

  await context.models.aiConversations.updateById(conversationId, {
    feedback: updatedFeedback,
  });

  return res.status(200).json({ status: 200, feedback: updatedFeedback });
};

// Reads a cached result without running anything, so viewers who can't run
// queries still see results someone else ran.
export const postProductAnalyticsCached = async (
  req: AuthRequest<{ config: ExplorationConfig }>,
  res: Response<{
    status: 200;
    exploration: ProductAnalyticsExploration | null;
    query: QueryInterface | null;
  }>,
) => {
  const context = getContextFromReq(req);
  // Parsed like /run does, since the cache is keyed on the parsed config
  const config = internalExplorationConfigValidator.parse(req.body.config);
  // Results are only for readers of the Data Source.
  const datasource = await getDataSourceById(context, config.datasource);
  if (!datasource) {
    return res
      .status(200)
      .json({ status: 200, exploration: null, query: null });
  }
  const cacheKeys = await loadExplorationCacheKeys(context, config, datasource);
  const exploration = await findCachedProductAnalyticsExploration(
    context,
    config,
    cacheKeys,
  );
  const query = await getExplorationQuery(context, exploration);
  return res.status(200).json({ status: 200, exploration, query });
};

export const getExplorationById = async (
  req: AuthRequest<never, { id: string }, never>,
  res: Response<{
    status: 200;
    exploration: ProductAnalyticsExploration;
    query: QueryInterface | null;
  }>,
) => {
  const context = getContextFromReq(req);
  const { id } = req.params;

  const exploration = await context.models.analyticsExplorations.getById(id);
  if (
    !exploration ||
    !(await canReadExplorationPopulation(context, exploration))
  ) {
    throw new NotFoundError("Exploration not found");
  }

  const query = await getExplorationQuery(context, exploration);

  return res.status(200).json({
    status: 200,
    exploration: withRequestedDisplayConfig(exploration, exploration.config),
    query,
  });
};

import { AsyncLocalStorage } from "async_hooks";
import cloneDeep from "lodash/cloneDeep";
import findLastIndex from "lodash/findLastIndex";
import isEqual from "lodash/isEqual";
import omit from "lodash/omit";
import pick from "lodash/pick";
import {
  apiCreateDashboardBlockInterface,
  ApiCreateDashboardBlockInterface,
  ApiDashboardDraft,
  applyDashboardDraftOp,
  canAutoRefreshDashboard,
  autoEnrollDashboardBlocksInGlobalFilter,
  dashboardBlockHasIds,
  DashboardBlockInterface,
  dashboardDraftChangeFromOp,
  diffDashboardContent,
  DashboardDraftOp,
  DashboardDraftOpInput,
  DashboardInterface,
  DashboardVersionContent,
  DashboardVersionInterface,
  DashboardVersionSetting,
  DASHBOARD_GLOBAL_FILTER_KEYS,
  DASHBOARD_GRID_COLS,
  globalFilterIsSet,
  resolveGlobalControlsBlockEnrollment,
  DashboardVersionChange,
} from "shared/enterprise";
import { ReqContext } from "back-end/types/request";
import {
  fromBlockApiInterface,
  generateDashboardBlockIds,
  closeLayoutGap,
  normalizeLayouts,
  reopenLayoutGap,
  toBlockApiInterface,
} from "back-end/src/enterprise/services/dashboardBlocks";
import {
  refreshDashboardBlocks,
  runNewApiExplorationBlocks,
} from "back-end/src/enterprise/services/dashboards";
import { getDataSourcesByIds } from "back-end/src/models/DataSourceModel";
import { promiseAllChunks } from "back-end/src/util/promise";
import { simpleCompletion } from "back-end/src/enterprise/services/ai";
import {
  currentRequestSource,
  getBackendFeatureValue,
  getTrustedOrgAttributes,
} from "back-end/src/services/growthbook";
import { logger } from "back-end/src/util/logger";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
} from "back-end/src/util/errors";

// Every way into the builder passes through here: the app, the REST API, MCP and the agent.
export function assertDashboardBuilderOn(context: ReqContext) {
  if (
    !getBackendFeatureValue(
      "new-dashboard-builder",
      false,
      getTrustedOrgAttributes(context.org),
    )
  ) {
    throw new BadRequestError(
      "The dashboard builder is not enabled for this organization.",
    );
  }
}

export async function getEditableDashboard(
  context: ReqContext,
  dashboardId: string,
) {
  const dashboard = await context.models.dashboards.getById(dashboardId);
  if (!dashboard) throw new NotFoundError("Cannot find dashboard.");
  if (dashboard.experimentId) {
    throw new BadRequestError("Experiment dashboards do not support drafts.");
  }
  if (!context.models.dashboards.canEdit(dashboard)) {
    context.permissions.throwPermissionError();
  }
  return dashboard;
}

function contentOf(dashboard: DashboardInterface): DashboardVersionContent {
  return pick(dashboard, [
    "title",
    "blocks",
    "globalControls",
    "comparison",
    "grid",
  ]);
}

// The version a new draft takes. A dashboard saved before versioning counts as version 1.
function nextDraftVersion(dashboard: DashboardInterface): number {
  return (dashboard.publishedVersion ?? (dashboard.isDraft ? 0 : 1)) + 1;
}

// What a chart's result depends on besides its own config; the experiment filters reach no chart.
const controlsOf = (content: DashboardVersionContent) => ({
  ...pick(content.globalControls, ["dateRange", "dateGranularity"]),
  comparison: content.comparison,
});

// Editors get the draft with the dashboard; someone who can only read gets no draft.
async function getDashboardAndDraft(context: ReqContext, dashboardId: string) {
  const dashboard = await context.models.dashboards.getById(dashboardId);
  if (!dashboard) throw new NotFoundError("Cannot find dashboard.");
  const draft = context.models.dashboards.canEdit(dashboard)
    ? await context.models.dashboardVersions.getDraft(dashboard.id)
    : null;
  return { dashboard, draft };
}

// The draft when the caller may edit, otherwise what is published; changes is the draft's log.
export async function getDashboardWorkingContent(
  context: ReqContext,
  dashboardId: string,
): Promise<{
  content: DashboardVersionContent;
  changes: DashboardVersionChange[];
}> {
  const { dashboard, draft } = await getDashboardAndDraft(context, dashboardId);
  return {
    content: draft?.content ?? contentOf(dashboard),
    changes: draft?.changes ?? [],
  };
}

export async function getDashboardDraft(
  context: ReqContext,
  dashboardId: string,
): Promise<DashboardVersionInterface | null> {
  const dashboard = await getEditableDashboard(context, dashboardId);
  return context.models.dashboardVersions.getDraft(dashboard.id);
}

export async function getOrCreateDashboardDraft(
  context: ReqContext,
  dashboardId: string,
): Promise<DashboardVersionInterface> {
  const dashboard = await getEditableDashboard(context, dashboardId);
  const versions = context.models.dashboardVersions;
  const existing = await versions.getDraft(dashboard.id);
  if (existing) return existing;
  // Only a new draft needs the flag: one that exists stays editable with it off.
  assertDashboardBuilderOn(context);

  const content = contentOf(dashboard);
  try {
    // A dashboard saved before versioning becomes v1 the first time it is edited.
    if (!dashboard.publishedVersion && !dashboard.isDraft) {
      // An earlier attempt may have written v1 and then failed to record it.
      const all = await versions.getAllForDashboard(dashboard.id);
      if (!all.some((v) => v.version === 1)) {
        await versions.create({
          dashboardId: dashboard.id,
          version: 1,
          status: "published",
          content,
          changes: [],
          publishedBy: dashboard.userId,
          datePublished: dashboard.dateUpdated,
        });
      }
      await context.models.dashboards.updateById(dashboard.id, {
        publishedVersion: 1,
      });
    }
    return await versions.create({
      dashboardId: dashboard.id,
      version: nextDraftVersion(dashboard),
      status: "draft",
      content,
      changes: [],
    });
  } catch (e) {
    // The unique index makes a concurrent create lose; use the winner's draft.
    const raced = await versions.getDraft(dashboard.id);
    if (raced) return raced;
    throw e;
  }
}

// The draft's id if there is one, and the content an edit starts from. Creates nothing.
async function peekDashboardDraft(
  context: ReqContext,
  dashboardId: string,
): Promise<{ draftId?: string; content: DashboardVersionContent }> {
  const dashboard = await getEditableDashboard(context, dashboardId);
  const draft = await context.models.dashboardVersions.getDraft(dashboard.id);
  // Only a new draft needs the flag: one that exists stays editable with it off.
  if (!draft) assertDashboardBuilderOn(context);
  return {
    draftId: draft?.id,
    content: draft?.content ?? contentOf(dashboard),
  };
}

// A block that enters the draft follows the filters already on, so publishing changes nothing.
const followControls = (
  controls: DashboardVersionContent["globalControls"],
  block: DashboardBlockInterface,
) =>
  DASHBOARD_GLOBAL_FILTER_KEYS.filter((key) =>
    globalFilterIsSet(controls, key),
  ).reduce(
    (b, key) => autoEnrollDashboardBlocksInGlobalFilter([b], key)[0],
    block,
  );

// What the content becomes after an op, enrollment and layout included.
function withDraftOp(
  current: DashboardVersionContent,
  op: DashboardDraftOp,
): DashboardVersionContent {
  const content = applyDashboardDraftOp(current, op);
  const cols = content.grid?.cols ?? DASHBOARD_GRID_COLS;
  // Turning a dashboard-wide control on makes the existing blocks follow it.
  const blocks =
    op.op === "set-settings"
      ? (resolveGlobalControlsBlockEnrollment({
          existingGlobalControls: current.globalControls,
          nextGlobalControls: content.globalControls,
          nextBlocks: content.blocks,
        }) ?? content.blocks)
      : op.op === "remove-block"
        ? closeLayoutGap(
            content.blocks,
            current.blocks.find((b) => b.id === op.blockId)?.layout,
            cols,
          )
        : content.blocks.map((b) =>
            b.id === op.block.id
              ? followControls(content.globalControls, b)
              : b,
          );
  return {
    ...content,
    // Only here may a new block share the bottom row by resizing what is on it.
    blocks: normalizeLayouts(
      blocks,
      cols,
      op.op === "add-block" ? "join" : "pack",
    ),
  };
}

// ponytail: whole-content snapshots; store per-change inverses if drafts get large.
const UNDO_STEPS = 20;
// Only the builder, on a never-published dashboard (draft v1), has Undo; elsewhere a step would only block column deletes.
const withUndoStep = (current: DashboardVersionInterface) =>
  current.version === 1
    ? [...(current.undo ?? []), current.content].slice(-UNDO_STEPS)
    : [];

export async function undoDashboardDraft(
  context: ReqContext,
  dashboardId: string,
): Promise<DashboardVersionInterface> {
  const draft = await getDashboardDraft(context, dashboardId);
  const updated = draft
    ? await context.models.dashboardVersions.updateWithCas(
        draft.id,
        ["dateUpdated"],
        (current) => {
          const undo = current.undo ?? [];
          if (current.status !== "draft" || !undo.length) return null;
          // One save may record several changes; they share a date.
          const last = current.changes.at(-1)?.date.getTime();
          const keep = findLastIndex(
            current.changes,
            (c) => c.date.getTime() !== last,
          );
          return {
            content: undo[undo.length - 1],
            undo: undo.slice(0, -1),
            changes: current.changes.slice(0, keep + 1),
          };
        },
      )
    : null;
  if (!updated) throw new BadRequestError("There is nothing to undo");
  return updated;
}

// ponytail: two edits to the same block are last-write-wins; add a per-block revision when editors collide.
export async function editDashboardDraft(
  context: ReqContext,
  dashboardId: string,
  input: DashboardDraftOpInput,
  // draftId: the draft the caller started from; fails if it has since been published or discarded.
  // ranWith: the content a chart in this edit was run against; fails if the controls changed since.
  // results: charts already run against the content this edit produces, saved in the same write.
  options: {
    byAI?: boolean;
    draftId?: string;
    ranWith?: DashboardVersionContent;
    results?: {
      ranWith: DashboardVersionContent;
      blocks: DashboardBlockInterface[];
    };
  } = {},
): Promise<DashboardVersionInterface> {
  const op: DashboardDraftOp =
    input.op === "add-block" && !dashboardBlockHasIds(input.block)
      ? {
          ...input,
          block: generateDashboardBlockIds(context.org.id, input.block),
        }
      : (input as DashboardDraftOp);
  if (!options.draftId) {
    // An op that cannot apply throws here, before it leaves an empty draft behind.
    const peek = await peekDashboardDraft(context, dashboardId);
    if (!peek.draftId) withDraftOp(peek.content, op);
  }
  const draft = options.draftId
    ? await getDashboardDraft(context, dashboardId)
    : await getOrCreateDashboardDraft(context, dashboardId);
  if (!draft || (options.draftId && draft.id !== options.draftId)) {
    throw new ConflictError("This draft was published or discarded.");
  }
  const change = {
    ...dashboardDraftChangeFromOp(op),
    userId: context.userId,
    // The assistant's API calls are marked where they are dispatched.
    byAI: options.byAI ?? (currentRequestSource() === "assistant" || undefined),
    date: new Date(),
  };

  let stale = "";
  const updated = await context.models.dashboardVersions.updateWithCas(
    draft.id,
    ["dateUpdated"],
    (current) => {
      if (current.status !== "draft") return null;
      if (
        options.ranWith &&
        !isEqual(controlsOf(current.content), controlsOf(options.ranWith))
      ) {
        stale =
          "The dashboard's date range, filters or comparison changed while this chart was running. Send it again.";
        return null;
      }
      const content = withDraftOp(current.content, op);
      // A chart added or edited while the others ran has results for the old controls.
      const queried = options.results?.ranWith.blocks;
      if (
        queried &&
        content.blocks.some(
          (b) =>
            "explorerAnalysisId" in b &&
            !isEqual(
              b,
              queried.find((q) => q.id === b.id),
            ),
        )
      ) {
        stale =
          "A chart changed while the dashboard's date range, filters or comparison were being applied. Send it again.";
        return null;
      }
      return {
        content: options.results
          ? withFreshBlocks(content, options.results)
          : content,
        changes: [...current.changes, change],
        undo: withUndoStep(current),
      };
    },
  );
  if (!updated) {
    throw new ConflictError(stale || "This draft was published or discarded.");
  }
  return updated;
}

export async function publishDashboardDraft(
  context: ReqContext,
  dashboardId: string,
  // expectedDateUpdated: the draft the caller looked at; one changed since is refused.
  options: { note?: string; expectedDateUpdated?: Date } = {},
): Promise<{
  dashboard: DashboardInterface;
  version: DashboardVersionInterface;
}> {
  const { note, expectedDateUpdated: expected } = options;
  const dashboard = await getEditableDashboard(context, dashboardId);
  const versions = context.models.dashboardVersions;
  const draft = await versions.getDraft(dashboard.id);
  if (!draft) throw new BadRequestError("There is no draft to publish.");
  const seen = (d: DashboardVersionInterface) =>
    !expected || d.dateUpdated.getTime() === expected.getTime();
  if (!seen(draft)) {
    throw new ConflictError(
      "This draft changed after you opened it. Read it again before publishing.",
    );
  }

  // Claim first so a second publish, or an edit racing this one, loses.
  const version = await versions.updateWithCas(
    draft.id,
    ["dateUpdated"],
    (current) =>
      current.status === "draft" && seen(current)
        ? {
            status: "published",
            publishedBy: context.userId,
            datePublished: new Date(),
            ...(note ? { note } : {}),
          }
        : null,
  );
  if (!version) {
    throw new ConflictError(
      "This draft changed or was already published. Read it again before publishing.",
    );
  }

  try {
    const published = await context.models.dashboards.updateById(dashboard.id, {
      ...version.content,
      // Named so a setting the draft no longer has is cleared, not left at its live value.
      globalControls: version.content.globalControls,
      comparison: version.content.comparison,
      grid: version.content.grid,
      isDraft: false,
      publishedVersion: version.version,
    });
    // Only now: a failed publish reopens the draft, which should keep its Undo steps.
    // Best effort: the publish is live either way.
    await versions
      .update(version, { undo: [] })
      .catch((err) =>
        logger.warn(
          { err },
          "Failed to clear a published version's undo steps",
        ),
      );
    return { dashboard: published, version };
  } catch (e) {
    // The write can land and a later hook still throw; only reopen what is not live.
    const now = await context.models.dashboards.getById(dashboard.id);
    if (now?.publishedVersion !== version.version) {
      await versions.update(version, { status: "draft" });
    }
    throw e;
  }
}

// The manual editor saves whole content; the draft's change list is derived from the difference.
export async function saveDashboardDraftContent(
  context: ReqContext,
  dashboardId: string,
  // A function is applied to the draft as it is at write time, so a concurrent edit survives.
  updates:
    | Partial<DashboardVersionContent>
    | ((current: DashboardVersionContent) => Partial<DashboardVersionContent>),
  // The draft the caller's whole-content copy came from, or null for none; one edited since is refused.
  expectedDateUpdated?: Date | null,
  // Started over once already because charts changed while the filters ran.
  retried = false,
): Promise<DashboardVersionInterface> {
  const draft = await getOrCreateDashboardDraft(context, dashboardId);
  const versions = context.models.dashboardVersions;
  const edited = (d: DashboardVersionInterface) =>
    expectedDateUpdated === null
      ? d.changes.length > 0
      : !!expectedDateUpdated &&
        d.dateUpdated.getTime() !== expectedDateUpdated.getTime();
  const EDITED =
    "This draft changed after you opened it. Reload the page to see the latest before editing.";
  if (edited(draft)) throw new ConflictError(EDITED);
  const apply = (current: DashboardVersionContent) => {
    const next = {
      ...current,
      ...(typeof updates === "function" ? updates(current) : updates),
    };
    return {
      ...next,
      blocks: normalizeLayouts(
        resolveGlobalControlsBlockEnrollment({
          existingGlobalControls: current.globalControls,
          nextGlobalControls: next.globalControls,
          nextBlocks: next.blocks,
        }) ?? next.blocks,
        next.grid?.cols ?? DASHBOARD_GRID_COLS,
        "pack",
      ),
    };
  };
  // New controls: the charts run against them first, so controls and results land in one write.
  // Only on a managed warehouse; elsewhere the editor chooses when to run them, with Update.
  const ranWith = apply(draft.content);
  const results =
    isEqual(controlsOf(ranWith), controlsOf(draft.content)) ||
    !(await canAutoRun(context, ranWith))
      ? null
      : { ranWith, blocks: await runDraftCharts(context, ranWith) };

  let stale = false;
  let rerun = false;
  const unchanged: {
    hit?: {
      current: DashboardVersionInterface;
      content: DashboardVersionContent;
    };
  } = {};
  const updated = await versions.updateWithCas(
    draft.id,
    ["dateUpdated"],
    (current) => {
      unchanged.hit = undefined;
      stale = edited(current);
      if (current.status !== "draft" || stale) return null;
      // Charts added or edited while the filters ran have results for the old ones.
      rerun =
        !!results && !isEqual(current.content.blocks, draft.content.blocks);
      if (rerun) return null;
      const applied = apply(current.content);
      const content = results ? withFreshBlocks(applied, results) : applied;
      const date = new Date();
      const changes = diffDashboardContent(current.content, content).map(
        ({ type, blockId }) => ({
          type: type === "block-moved" ? ("block-edited" as const) : type,
          moved: type === "block-moved" || undefined,
          blockId,
          userId: context.userId,
          date,
        }),
      );
      if (!changes.length) {
        unchanged.hit = { current, content };
        return null;
      }
      return {
        content,
        changes: [...current.changes, ...changes],
        undo: withUndoStep(current),
      };
    },
  );
  if (unchanged.hit) {
    // No edit, at most new results: saved without moving dateUpdated, which a pending publish compares.
    const { current, content } = unchanged.hit;
    if (!isEqual(current.content, content)) {
      await versions.saveDraftResults(current, content);
    }
    return { ...current, content };
  }
  if (rerun && !retried) {
    return saveDashboardDraftContent(
      context,
      dashboardId,
      updates,
      expectedDateUpdated,
      true,
    );
  }
  if (!updated) {
    throw new ConflictError(
      stale || rerun ? EDITED : "This draft was published or discarded",
    );
  }
  return updated;
}

// Published versions for anyone who can read the dashboard; the draft only for its editors.
export async function getDashboardVersions(
  context: ReqContext,
  dashboardId: string,
): Promise<DashboardVersionInterface[]> {
  const dashboard = await context.models.dashboards.getById(dashboardId);
  if (!dashboard) throw new NotFoundError("Cannot find dashboard");
  const canEdit = context.models.dashboards.canEdit(dashboard);
  const versions = await context.models.dashboardVersions.getAllForDashboard(
    dashboard.id,
  );
  return versions
    .filter((v) => v.status === "published" || canEdit)
    .sort((a, b) => b.version - a.version)
    .map((v) => omit(v, "undo"));
}

// One version, by the same visibility rule as the list: published, or the draft for an editor.
export async function getDashboardVersion(
  context: ReqContext,
  dashboardId: string,
  version: number,
): Promise<DashboardVersionInterface | null> {
  const dashboard = await context.models.dashboards.getById(dashboardId);
  if (!dashboard) throw new NotFoundError("Cannot find dashboard");
  const found = await context.models.dashboardVersions.getVersion(
    dashboard.id,
    version,
  );
  return found &&
    (found.status === "published" ||
      context.models.dashboards.canEdit(dashboard))
    ? omit(found, "undo")
    : null;
}

// Copies an earlier version into the draft; nothing is live until that draft is published.
export async function restoreDashboardVersion(
  context: ReqContext,
  dashboardId: string,
  version: number,
): Promise<DashboardVersionInterface> {
  const source = await getDashboardVersion(context, dashboardId, version);
  if (source?.status !== "published")
    throw new NotFoundError("Cannot find that version");
  // Settings this version predates are cleared, not kept from the current draft.
  return saveDashboardDraftContent(context, dashboardId, {
    globalControls: undefined,
    comparison: undefined,
    grid: undefined,
    ...source.content,
  });
}

// Puts one block, or one dashboard setting, back to what is published.
export async function revertDashboardDraftChange(
  context: ReqContext,
  dashboardId: string,
  target: { blockId?: string; setting?: DashboardVersionSetting },
): Promise<DashboardVersionInterface> {
  const dashboard = await getEditableDashboard(context, dashboardId);
  const draft = await context.models.dashboardVersions.getDraft(dashboard.id);
  if (!draft) throw new BadRequestError("There is no draft to revert");
  const published = contentOf(dashboard);

  if (target.setting) {
    return saveDashboardDraftContent(context, dashboardId, {
      [target.setting]: published[target.setting],
    });
  }
  const original = published.blocks.find((b) => b.id === target.blockId);
  const enrolled =
    original && followControls(draft.content.globalControls, original);
  // Its published results fit the published controls; under different ones it is run again.
  const ranWith = enrolled && { ...draft.content, blocks: [enrolled] };
  const [fresh] =
    !ranWith ||
    isEqual(controlsOf(published), controlsOf(draft.content)) ||
    !(await canAutoRun(context, ranWith))
      ? []
      : await runDraftCharts(context, ranWith);
  // Applied to the draft as it is at write time: only this block changes.
  return saveDashboardDraftContent(context, dashboardId, (current) => {
    const at = current.blocks.findIndex((b) => b.id === target.blockId);
    let blocks = current.blocks.filter((b) => b.id !== target.blockId);
    if (!original) {
      // An added block goes like a removed one, so the row it joined widens again.
      blocks = closeLayoutGap(
        blocks,
        current.blocks[at]?.layout,
        current.grid?.cols ?? DASHBOARD_GRID_COLS,
      );
    } else {
      // A removed block comes back to the room its removal closed up.
      if (at === -1 && original.layout) {
        blocks = reopenLayoutGap(
          blocks,
          original.layout,
          (b) => published.blocks.find((p) => p.id === b.id)?.layout,
          current.grid?.cols ?? DASHBOARD_GRID_COLS,
        );
      }
      // The block was run or kept for the controls it was read with; new ones would pair it with stale results.
      if (
        !isEqual(current.globalControls, draft.content.globalControls) ||
        !isEqual(current.comparison, draft.content.comparison)
      ) {
        throw new ConflictError(
          "The dashboard's filters changed while this reverted. Try again.",
        );
      }
      const block = fresh ?? enrolled ?? original;
      blocks.splice(
        at === -1 ? published.blocks.indexOf(original) : at,
        0,
        block,
      );
    }
    return { blocks };
  });
}

// A version note drafted from the difference between the draft and what is published.
export async function summarizeDashboardDraft(
  context: ReqContext,
  dashboardId: string,
): Promise<string> {
  const dashboard = await getEditableDashboard(context, dashboardId);
  const draft = await context.models.dashboardVersions.getDraft(dashboard.id);
  const changes = draft
    ? diffDashboardContent(contentOf(dashboard), draft.content)
    : [];
  if (!draft || !changes.length) {
    throw new BadRequestError("This draft has no changes to summarize");
  }
  return simpleCompletion({
    context,
    type: "product-analytics-chat",
    isDefaultPrompt: true,
    temperature: 0.2,
    maxOutputTokens: 200,
    lowEffort: true,
    instructions:
      "Write a note for a dashboard's version history: one or two sentences saying what changed, for someone deciding whether to open this version. Plain text, no markdown, no preamble.",
    prompt: `Dashboard: ${draft.content.title}\nChanges:\n${changes
      .map((c) => `- ${c.summary}`)
      .join("\n")}`,
  });
}

export async function discardDashboardDraft(
  context: ReqContext,
  dashboardId: string,
): Promise<void> {
  const dashboard = await getEditableDashboard(context, dashboardId);
  await context.models.dashboardVersions.deleteDraft(dashboard.id);
}

// Runs the chart so a block only reaches the draft with data behind it.
async function runDraftBlock(
  context: ReqContext,
  content: DashboardVersionContent,
  apiBlock: ApiCreateDashboardBlockInterface,
) {
  const [ran] = await runNewApiExplorationBlocks(context, [apiBlock], content);
  return generateDashboardBlockIds(context.org.id, fromBlockApiInterface(ran));
}

// The Stop of the assistant turn an add runs in; a call from elsewhere has none.
export const buildStop = new AsyncLocalStorage<AbortSignal | undefined>();
const stopIfBuildStopped = () => {
  if (buildStop.getStore()?.aborted) {
    throw new BadRequestError("The build was stopped.");
  }
};

// ponytail: per process; adds served by different instances still land as their charts finish.
const addTurns = new Map<string, Promise<unknown>>();

export async function addDashboardDraftBlock(
  context: ReqContext,
  dashboardId: string,
  apiBlock: ApiCreateDashboardBlockInterface,
) {
  // Charts run together, but blocks land in the order asked for, so a row reads as requested.
  const earlier = addTurns.get(dashboardId);
  const add = (async () => {
    const { draftId, content } = await peekDashboardDraft(context, dashboardId);
    const block = await runDraftBlock(context, content, apiBlock);
    await earlier;
    stopIfBuildStopped();
    // The chart can take a while; a draft discarded meanwhile must not come back. None yet: this makes it.
    const draft = await editDashboardDraft(
      context,
      dashboardId,
      { op: "add-block", block },
      { draftId, ranWith: content },
    );
    return { draft, block };
  })();
  // Settles after the adds before it, so one that fails early does not let the next jump ahead.
  const turn = Promise.allSettled([earlier, add]);
  addTurns.set(dashboardId, turn);
  turn.then(() => {
    if (addTurns.get(dashboardId) === turn) addTurns.delete(dashboardId);
  });
  return add;
}

export async function replaceDashboardDraftBlock(
  context: ReqContext,
  dashboardId: string,
  blockId: string,
  apiBlock: ApiCreateDashboardBlockInterface,
) {
  const { draftId, content } = await peekDashboardDraft(context, dashboardId);
  const existing = content.blocks.find((b) => b.id === blockId);
  if (!existing) throw new NotFoundError("Block not found in the draft.");
  const ran = await runDraftBlock(context, content, {
    ...apiBlock,
    layout: apiBlock.layout ?? existing.layout,
  });
  const block = { ...ran, id: existing.id, uid: existing.uid };
  const draft = await editDashboardDraft(
    context,
    dashboardId,
    { op: "update-block", block },
    { draftId, ranWith: content },
  );
  return { draft, block };
}

export async function updateDashboardDraftSettings(
  context: ReqContext,
  dashboardId: string,
  settings: Partial<Omit<DashboardVersionContent, "blocks">>,
): Promise<DashboardVersionInterface> {
  const op = { op: "set-settings", settings } as const;
  if (
    settings.globalControls === undefined &&
    settings.comparison === undefined
  ) {
    return editDashboardDraft(context, dashboardId, op);
  }
  // The charts run against the new controls first, so the controls and their results land in
  // one write: a publish in between cannot pair new controls with old results.
  const draft = await getOrCreateDashboardDraft(context, dashboardId);
  const ranWith = withDraftOp(draft.content, op);
  const blocks = await runDraftCharts(context, ranWith);
  return editDashboardDraft(context, dashboardId, op, {
    draftId: draft.id,
    results: { ranWith, blocks },
  });
}

// The filter bar's own rule: charts run by themselves only on a managed warehouse.
async function canAutoRun(
  context: ReqContext,
  content: DashboardVersionContent,
): Promise<boolean> {
  const ids = content.blocks.flatMap((b) =>
    "config" in b && b.config && "datasource" in b.config
      ? [b.config.datasource]
      : [],
  );
  const datasources = await getDataSourcesByIds(context, [...new Set(ids)]);
  return canAutoRefreshDashboard(
    content,
    new Map(datasources.map((d) => [d.id, d])),
  );
}

// Runs every chart in the content against its controls. Best effort: one that fails is left out.
async function runDraftCharts(
  context: ReqContext,
  content: DashboardVersionContent,
): Promise<DashboardBlockInterface[]> {
  // A few at a time, so a large dashboard stays inside the data source's concurrency limit.
  const ran = await promiseAllChunks(
    content.blocks.map((block) => async () => {
      if (!("explorerAnalysisId" in block)) return null;
      try {
        const apiBlock = apiCreateDashboardBlockInterface.parse(
          omit(toBlockApiInterface(block), [
            "id",
            "uid",
            "organization",
            "explorerAnalysisId",
            "comparisonExplorerAnalysisId",
          ]),
        );
        const fresh = await runDraftBlock(context, content, apiBlock);
        return { ...fresh, id: block.id, uid: block.uid };
      } catch (err) {
        logger.warn(
          { err, blockId: block.id },
          "Failed to re-run a draft block after its dashboard controls changed",
        );
        return null;
      }
    }),
  );
  return ran.flatMap((b) => (b ? [b] : []));
}

// Puts results where the block and the controls are still what the charts ran against.
function withFreshBlocks(
  content: DashboardVersionContent,
  results: {
    ranWith: DashboardVersionContent;
    blocks: DashboardBlockInterface[];
  },
): DashboardVersionContent {
  // Controls changed again while these ran: that change runs the charts itself.
  if (!isEqual(controlsOf(content), controlsOf(results.ranWith)))
    return content;
  const queried = new Map(results.ranWith.blocks.map((b) => [b.id, b]));
  const fresh = new Map(results.blocks.map((b) => [b.id, b]));
  return {
    ...content,
    // A block edited while its query ran keeps the edit.
    blocks: content.blocks.map((b) =>
      isEqual(b, queried.get(b.id)) ? (fresh.get(b.id) ?? b) : b,
    ),
  };
}

// Saves results in one write with no change record. Null when the draft was published or discarded meanwhile.
async function saveFreshDraftBlocks(
  context: ReqContext,
  draft: DashboardVersionInterface,
  blocks: DashboardBlockInterface[],
): Promise<DashboardVersionInterface | null> {
  if (!blocks.length) return draft;
  const versions = context.models.dashboardVersions;
  // Retried when an edit lands in between; results merge into whatever the draft holds now.
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await versions.getDraft(draft.dashboardId);
    if (!current || current.id !== draft.id) return null;
    const content = withFreshBlocks(current.content, {
      ranWith: draft.content,
      blocks,
    });
    if (await versions.saveDraftResults(current, content)) {
      return { ...current, content };
    }
  }
  return versions.getDraft(draft.dashboardId);
}

// Update refreshes the live dashboard first; this brings the draft's blocks up to date after it.
// Null when the draft was published or discarded meanwhile.
export async function refreshDashboardDraft(
  context: ReqContext,
  // The dashboard as it was before Update ran.
  before: DashboardInterface,
  draft: DashboardVersionInterface,
): Promise<DashboardVersionInterface | null> {
  const live = await context.models.dashboards.getById(before.id);
  const was = new Map(before.blocks.map((b) => [b.id, b]));
  const now = new Map((live?.blocks ?? []).map((b) => [b.id, b]));
  // A result depends on the controls too, so live results only fit a draft that shares them.
  const sameControls = isEqual(
    controlsOf(contentOf(before)),
    controlsOf(draft.content),
  );
  const toRun: DashboardBlockInterface[] = [];
  const blocks = draft.content.blocks.map((block) => {
    // Same as the live block: take what Update just ran for it instead of paying twice.
    const refreshed = now.get(block.id);
    if (sameControls && refreshed && isEqual(block, was.get(block.id))) {
      return refreshed;
    }
    // A deep copy: the refresh writes into the block, and the draft's copy is what the save compares against.
    const copy = cloneDeep(block);
    toRun.push(copy);
    return copy;
  });
  if (toRun.length) {
    await refreshDashboardBlocks(context, toRun, {
      globalControls: draft.content.globalControls,
      comparison: draft.content.comparison,
    });
  }
  return saveFreshDraftBlocks(context, draft, blocks);
}

// What the draft holds, or would start from. Reading never creates one, so a question changes nothing.
export async function readApiDashboardDraft(
  context: ReqContext,
  dashboardId: string,
): Promise<ApiDashboardDraft> {
  assertDashboardBuilderOn(context);
  // Someone who can read but not edit gets what is published, which is what Ask mode needs.
  const { dashboard, draft } = await getDashboardAndDraft(context, dashboardId);
  if (dashboard.experimentId) {
    throw new BadRequestError("Experiment dashboards do not support drafts.");
  }
  return toApiDashboardDraft(
    draft ?? {
      dashboardId: dashboard.id,
      version: nextDraftVersion(dashboard),
      content: contentOf(dashboard),
      dateUpdated: dashboard.dateUpdated,
    },
  );
}

export function toApiDashboardDraft(
  draft: Pick<
    DashboardVersionInterface,
    "dashboardId" | "version" | "content" | "dateUpdated"
  >,
): ApiDashboardDraft {
  return {
    dashboardId: draft.dashboardId,
    version: draft.version,
    title: draft.content.title,
    globalControls: draft.content.globalControls,
    blocks: draft.content.blocks.map(toBlockApiInterface),
    dateUpdated: draft.dateUpdated.toISOString(),
  };
}

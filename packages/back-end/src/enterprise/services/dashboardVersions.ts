import { AsyncLocalStorage } from "async_hooks";
import cloneDeep from "lodash/cloneDeep";
import findLast from "lodash/findLast";
import isEqual from "lodash/isEqual";
import omit from "lodash/omit";
import omitBy from "lodash/omitBy";
import pick from "lodash/pick";
import sortBy from "lodash/sortBy";
import {
  apiCreateDashboardBlockInterface,
  ApiCreateDashboardBlockInterface,
  ApiDashboardDraft,
  applyDashboardDraftOp,
  canAutoRefreshDashboard,
  autoEnrollDashboardBlocksInGlobalFilter,
  dashboardBlockHasIds,
  DashboardBlockInterface,
  diffDashboardContent,
  DashboardDraftOp,
  DashboardDraftOpInput,
  DashboardInterface,
  DashboardVersionContent,
  DashboardVersionInterface,
  DashboardVersionSetting,
  DASHBOARD_GLOBAL_FILTER_KEYS,
  DASHBOARD_GRID_COLS,
  DASHBOARD_REVISION_FIELDS,
  withoutDashboardResults,
  globalFilterIsSet,
  JsonPatchOperation,
  normalizeProposedChanges,
  resolveGlobalControlsBlockEnrollment,
  Revision,
} from "shared/enterprise";
import { UpdateProps } from "shared/types/base-model";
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
  assertDashboardBuilderOn,
  dashboardBuilderOn,
} from "back-end/src/revisions/adapters/dashboard.adapter";
import { logger } from "back-end/src/util/logger";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
} from "back-end/src/util/errors";
import {
  applyPatchToSnapshot,
  buildMergeDesiredState,
  buildPatchOps,
  createOrUpdateRevision,
  ensureLiveRevisionExists,
} from "back-end/src/revisions/util";
import { publishRevision } from "back-end/src/revisions/revisionActions";
import { landDirectChange } from "back-end/src/revisions/revertActions";
import { runGuardedWrite } from "back-end/src/revisions/landingSequence";
import { advanceAuthorityOnRow } from "back-end/src/revisions/revisionAuthority";

export { assertDashboardBuilderOn };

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
  return pick(dashboard, DASHBOARD_REVISION_FIELDS);
}

// What a chart's result depends on besides its own config; the experiment filters reach no chart.
const controlsOf = (content: DashboardVersionContent) => ({
  ...pick(content.globalControls, ["dateRange", "dateGranularity"]),
  comparison: content.comparison,
});

// A dashboard's versions are revisions in the shared collection: each person has their own draft.
const TYPE = "dashboard";
const FIELDS: ReadonlySet<string> = new Set(DASHBOARD_REVISION_FIELDS);
const GONE = "This draft was published or discarded.";

// A patch clears a field with null; content leaves it out.
const toContent = (state: Record<string, unknown>) =>
  omitBy(
    contentOf(state as DashboardInterface),
    (v) => (v ?? null) === null,
  ) as DashboardVersionContent;

const ownContent = (row: Revision) =>
  toContent(
    applyPatchToSnapshot(row.target.snapshot, row.target.proposedChanges),
  );

// What a draft shows and would publish: its changes over the dashboard as it is now.
const draftContent = (row: Revision | null, dashboard: DashboardInterface) =>
  row
    ? toContent(
        buildMergeDesiredState(
          dashboard,
          row.target.snapshot as Record<string, unknown>,
          row.target.proposedChanges,
          FIELDS,
        ),
      )
    : contentOf(dashboard);

// When what the draft shows last changed: its own content, or the dashboard once that differs from where the draft began.
// ponytail: while it differs, a results refresh moves the date too; date the last publish if that refuses too much.
const shownDate = (row: Revision, dashboard: DashboardInterface) => {
  const own =
    findLast(row.activityLog, (e) => e.action === "updated")?.dateCreated ??
    row.dateCreated;
  const liveMoved = !isEqual(
    withoutDashboardResults(toContent(dashboard)),
    withoutDashboardResults(
      toContent(row.target.snapshot as Record<string, unknown>),
    ),
  );
  return liveMoved && dashboard.dateUpdated > own ? dashboard.dateUpdated : own;
};

function toVersion(
  row: Revision,
  dashboard: DashboardInterface,
): DashboardVersionInterface {
  const published = row.status === "merged";
  const content = published ? ownContent(row) : draftContent(row, dashboard);
  return {
    id: row.id,
    organization: row.organization,
    dashboardId: row.target.id,
    version: row.version ?? 1,
    status: published ? "published" : "draft",
    content,
    dateCreated: row.dateCreated,
    dateUpdated: published ? row.dateUpdated : shownDate(row, dashboard),
  };
}

const getDraftRow = (context: ReqContext, dashboardId: string) =>
  context.models.revisions.getOpenByTargetAndAuthor(
    TYPE,
    dashboardId,
    context.actorId,
  );

// Editors get their draft with the dashboard; someone who can only read gets no draft.
async function getDashboardAndDraft(context: ReqContext, dashboardId: string) {
  const dashboard = await context.models.dashboards.getById(dashboardId);
  if (!dashboard) throw new NotFoundError("Cannot find dashboard.");
  const row = context.models.dashboards.canEdit(dashboard)
    ? await getDraftRow(context, dashboard.id)
    : null;
  return { dashboard, row, draft: row && toVersion(row, dashboard) };
}

export async function getDashboardWorkingContent(
  context: ReqContext,
  dashboardId: string,
): Promise<DashboardVersionContent> {
  const { dashboard, row } = await getDashboardAndDraft(context, dashboardId);
  return draftContent(row, dashboard);
}

export async function getDashboardDraft(
  context: ReqContext,
  dashboardId: string,
): Promise<DashboardVersionInterface | null> {
  const dashboard = await getEditableDashboard(context, dashboardId);
  const row = await getDraftRow(context, dashboard.id);
  return row && toVersion(row, dashboard);
}

async function getOrCreateDraftRow(
  context: ReqContext,
  dashboard: DashboardInterface,
): Promise<Revision> {
  const revisions = context.models.revisions;
  const existing = await getDraftRow(context, dashboard.id);
  if (existing) return existing;
  // Only a new draft needs the flag: one that exists stays editable with it off.
  assertDashboardBuilderOn(context);
  // History starts from what was live; a never-published dashboard has nothing to start from.
  if (!dashboard.isDraft) {
    await ensureLiveRevisionExists(context, TYPE, {
      ...dashboard,
      owner: dashboard.userId,
    });
  }
  const created = await createOrUpdateRevision(context, TYPE, dashboard, [], {
    forceCreate: true,
  }).catch(async (e) => {
    // Refused because another request of theirs started one meanwhile: that is the draft.
    const started = await getDraftRow(context, dashboard.id);
    if (!started) throw e;
    return started;
  });
  // Two requests can each start one; the earlier stays and the other is dropped.
  const mine = (await revisions.getOpenByTarget(TYPE, dashboard.id))
    .filter((r) => r.authorId === context.actorId)
    .sort((a, b) => (a.version ?? 0) - (b.version ?? 0));
  if (!mine.length || mine[0].id === created.id) return created;
  await revisions.dangerousDeleteByIdBypassPermission(created.id);
  return mine[0];
}

export async function getOrCreateDashboardDraft(
  context: ReqContext,
  dashboardId: string,
): Promise<DashboardVersionInterface> {
  const dashboard = await getEditableDashboard(context, dashboardId);
  return toVersion(await getOrCreateDraftRow(context, dashboard), dashboard);
}

// What the edit left alone stays as the draft held it, so the dashboard's later changes still show through.
function toDraftOps(
  row: Revision,
  before: DashboardVersionContent,
  after: DashboardVersionContent,
): JsonPatchOperation[] {
  const own = ownContent(row);
  const was = new Map(before.blocks.map((b) => [b.id, b]));
  const held = new Map(own.blocks.map((b) => [b.id, b]));
  const next: Record<string, unknown> = { ...own };
  for (const key of DASHBOARD_REVISION_FIELDS) {
    if (key !== "blocks" && !isEqual(after[key], before[key])) {
      next[key] = after[key];
    }
  }
  next.blocks = after.blocks.flatMap((block) =>
    isEqual(block, was.get(block.id))
      ? // Untouched: the draft's copy, or none when only the dashboard has it.
        (held.get(block.id) ?? [])
      : block,
  );
  const base = row.target.snapshot as Record<string, unknown>;
  return DASHBOARD_REVISION_FIELDS.filter(
    (key) => !isEqual(next[key] ?? null, base[key] ?? null),
  ).map((key) => ({
    op: "replace" as const,
    path: `/${key}`,
    value: next[key] ?? null,
  }));
}

// A merge lists the dashboard's blocks first, so the same content can come in another order.
const unordered = (content: DashboardVersionContent) => ({
  ...content,
  blocks: sortBy(content.blocks, "id"),
});

// Saves what `edit` makes of the draft. `edit` runs again on the latest draft when another save lands first,
// and refuses the save by throwing.
async function writeDraft(
  context: ReqContext,
  dashboard: DashboardInterface,
  row: Revision,
  edit: (
    current: DashboardVersionContent,
    row: Revision,
  ) => DashboardVersionContent,
): Promise<DashboardVersionInterface> {
  const derive = (current: Revision) => {
    const before = draftContent(current, dashboard);
    const after = edit(before, current);
    return { after, ops: toDraftOps(current, before, after) };
  };
  const { after, ops } = derive(row);
  const shows = draftContent(
    { ...row, target: { ...row.target, proposedChanges: ops } } as Revision,
    dashboard,
  );
  try {
    // An edit the old starting point cannot hold, like removing a block published since: start again from live.
    if (!isEqual(unordered(shows), unordered(toContent(after)))) {
      const live = contentOf(dashboard);
      const rebased = await context.models.revisions.rebase(
        row.id,
        dashboard,
        DASHBOARD_REVISION_FIELDS.filter(
          (key) => !isEqual(after[key] ?? null, live[key] ?? null),
        ).map((key) => ({
          op: "replace" as const,
          path: `/${key}`,
          value: after[key] ?? null,
        })),
        context.actorId,
        advanceAuthorityOnRow(context),
        row,
      );
      return toVersion(rebased, dashboard);
    }
    // Nothing to save: the draft's date stays, which a pending publish compares.
    if (isEqual(ops, normalizeProposedChanges(row.target.proposedChanges))) {
      return toVersion(row, dashboard);
    }
    const saved = await createOrUpdateRevision(
      context,
      TYPE,
      dashboard,
      (current) => derive(current ?? row).ops,
      { replaceChanges: true, revisionId: row.id },
    );
    return toVersion(saved, dashboard);
  } catch (e) {
    // The engine's words for a draft that is no longer open.
    if (
      e instanceof Error &&
      /discarded or merged|Revision not found/.test(e.message)
    ) {
      throw new ConflictError(GONE);
    }
    throw e;
  }
}

// The dashboard and the caller's draft of it, for someone who may edit it.
async function getEditableDraft(context: ReqContext, dashboardId: string) {
  const dashboard = await getEditableDashboard(context, dashboardId);
  const row = await getDraftRow(context, dashboard.id);
  return { dashboard, row, draft: row && toVersion(row, dashboard) };
}

// The draft's id if there is one, and the content an edit starts from. Creates nothing.
async function peekDashboardDraft(
  context: ReqContext,
  dashboardId: string,
): Promise<{ draftId?: string; content: DashboardVersionContent }> {
  const dashboard = await getEditableDashboard(context, dashboardId);
  const row = await getDraftRow(context, dashboard.id);
  // Only a new draft needs the flag: one that exists stays editable with it off.
  if (!row) assertDashboardBuilderOn(context);
  return { draftId: row?.id, content: draftContent(row, dashboard) };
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

// ponytail: two edits to the same block are last-write-wins; add a per-block revision when editors collide.
export async function editDashboardDraft(
  context: ReqContext,
  dashboardId: string,
  input: DashboardDraftOpInput,
  // draftId: the draft the caller started from; fails if it has since been published or discarded.
  // ranWith: the content a chart in this edit was run against; fails if the controls changed since.
  // results: charts already run against the content this edit produces, saved in the same write.
  options: {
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
  const dashboard = await getEditableDashboard(context, dashboardId);
  const existing = await getDraftRow(context, dashboard.id);
  if (options.draftId && existing?.id !== options.draftId) {
    throw new ConflictError(GONE);
  }
  if (!existing) {
    assertDashboardBuilderOn(context);
    // An op that cannot apply throws here, before it leaves an empty draft behind.
    withDraftOp(contentOf(dashboard), op);
  }
  const row = existing ?? (await getOrCreateDraftRow(context, dashboard));

  return writeDraft(context, dashboard, row, (current) => {
    if (
      options.ranWith &&
      !isEqual(controlsOf(current), controlsOf(options.ranWith))
    ) {
      throw new ConflictError(
        "The dashboard's date range, filters or comparison changed while this chart was running. Send it again.",
      );
    }
    const content = withDraftOp(current, op);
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
      throw new ConflictError(
        "A chart changed while the dashboard's date range, filters or comparison were being applied. Send it again.",
      );
    }
    return options.results
      ? withFreshBlocks(content, options.results)
      : content;
  });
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
  const draft = await getDraftRow(context, dashboard.id);
  if (!draft) throw new BadRequestError("There is no draft to publish.");
  if (
    expected &&
    shownDate(draft, dashboard).getTime() !== expected.getTime()
  ) {
    throw new ConflictError(
      "This draft changed after you opened it. Read it again before publishing.",
    );
  }
  // The note is the revision's description, as on every other revision. Refused if the draft changed since it was read.
  const row = note
    ? await context.models.revisions.updateIfUnchanged(draft, { comment: note })
    : draft;
  // The engine claims the revision, writes the dashboard, and reopens the draft if that write fails.
  const merged = await publishRevision(context, row, dashboard);
  const published = await context.models.dashboards.getById(dashboard.id);
  if (!published) throw new NotFoundError("Cannot find dashboard.");
  return { dashboard: published, version: toVersion(merged, published) };
}

// A save made straight to a published dashboard is recorded as a revision published in the same request, as on the other revision types.
// Null when there is nothing to record: the builder is off, the dashboard was never published, or no content changed.
export async function saveDashboardAsRevision(
  context: ReqContext,
  dashboard: DashboardInterface,
  updates: UpdateProps<DashboardInterface>,
): Promise<DashboardInterface | null> {
  const dashboards = context.models.dashboards;
  if (
    dashboard.experimentId ||
    dashboard.isDraft ||
    !dashboardBuilderOn(context) ||
    !dashboards.canEdit(dashboard)
  ) {
    return null;
  }
  // As the write stores them, so placing blocks is not read as a change.
  const next: UpdateProps<DashboardInterface> = updates.blocks
    ? {
        ...updates,
        blocks: normalizeLayouts(
          updates.blocks,
          updates.grid?.cols ?? dashboard.grid?.cols ?? DASHBOARD_GRID_COLS,
        ),
      }
    : updates;
  const live = withoutDashboardResults(contentOf(dashboard));
  const sent = withoutDashboardResults(pick(next, DASHBOARD_REVISION_FIELDS));
  // ponytail: a field cleared to nothing is left out of the record; patch ops here cannot say "absent".
  const changes = pick(
    next,
    DASHBOARD_REVISION_FIELDS.filter(
      (key) => (sent[key] ?? null) !== null && !isEqual(sent[key], live[key]),
    ),
  );
  if (!Object.keys(changes).length) return null;

  await ensureLiveRevisionExists(context, TYPE, {
    ...dashboard,
    owner: dashboard.userId,
  });
  const { result } = await landDirectChange({
    context,
    entityType: TYPE,
    entity: dashboard,
    patchOps: buildPatchOps(changes),
    bypass: false,
    canBypassLock: false,
    changes,
    write: (report) =>
      runGuardedWrite(TYPE, dashboard.id, () =>
        dashboards.updateIfUnchanged(dashboard, updates, undefined, {
          onWritten: (doc) => report(doc),
        }),
      ),
    persistedFrom: (written) => written,
  });
  return result;
}

// The manual editor saves whole content; what that changes is worked out against the draft.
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
  const dashboard = await getEditableDashboard(context, dashboardId);
  const row = await getOrCreateDraftRow(context, dashboard);
  const edited = (r: Revision) =>
    expectedDateUpdated === null
      ? normalizeProposedChanges(r.target.proposedChanges).length > 0
      : !!expectedDateUpdated &&
        shownDate(r, dashboard).getTime() !== expectedDateUpdated.getTime();
  const EDITED =
    "This draft changed after you opened it. Check the latest version, then save again.";
  if (edited(row)) throw new ConflictError(EDITED);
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
  const started = draftContent(row, dashboard);
  const ranWith = apply(started);
  const results =
    isEqual(controlsOf(ranWith), controlsOf(started)) ||
    !(await canAutoRun(context, ranWith))
      ? null
      : { ranWith, blocks: await runDraftCharts(context, ranWith) };

  // Charts added or edited while the filters ran have results for the old ones.
  const RERUN = new ConflictError(EDITED);
  try {
    return await writeDraft(context, dashboard, row, (current, latest) => {
      if (edited(latest)) throw new ConflictError(EDITED);
      if (results && !isEqual(current.blocks, started.blocks)) throw RERUN;
      const applied = apply(current);
      return results ? withFreshBlocks(applied, results) : applied;
    });
  } catch (e) {
    if (e !== RERUN || retried) throw e;
    return saveDashboardDraftContent(
      context,
      dashboardId,
      updates,
      expectedDateUpdated,
      true,
    );
  }
}

// One revision of a dashboard the caller can read, as whole content.
export async function getDashboardVersion(
  context: ReqContext,
  dashboardId: string,
  version: number,
): Promise<DashboardVersionInterface | null> {
  const dashboard = await context.models.dashboards.getById(dashboardId);
  if (!dashboard) throw new NotFoundError("Cannot find dashboard");
  const row = await context.models.revisions.getByTargetAndVersion(
    TYPE,
    dashboard.id,
    version,
  );
  return row && toVersion(row, dashboard);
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
  const { dashboard, draft } = await getEditableDraft(context, dashboardId);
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
  const { dashboard, draft } = await getEditableDraft(context, dashboardId);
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

// Update refreshes the live dashboard first; this runs the charts only the caller's draft has.
export async function refreshDashboardDraft(
  context: ReqContext,
  dashboardId: string,
): Promise<void> {
  const { dashboard, row } = await getEditableDraft(context, dashboardId);
  if (!row) return;
  const ranWith = draftContent(row, dashboard);
  // A result depends on the controls too, so live results only fit a draft that shares them.
  const sameControls = isEqual(
    controlsOf(contentOf(dashboard)),
    controlsOf(ranWith),
  );
  const live = new Map(dashboard.blocks.map((b) => [b.id, b]));
  // A deep copy: the refresh writes into the block, and the draft's copy is what the save compares against.
  const blocks = ranWith.blocks
    .filter((b) => !(sameControls && isEqual(b, live.get(b.id))))
    .map((b) => cloneDeep(b));
  if (!blocks.length) return;
  await refreshDashboardBlocks(context, blocks, {
    globalControls: ranWith.globalControls,
    comparison: ranWith.comparison,
  });
  // Published or discarded meanwhile: there is nothing left to bring up to date.
  await writeDraft(context, dashboard, row, (current) =>
    withFreshBlocks(current, { ranWith, blocks }),
  ).catch((e) => {
    if (!(e instanceof ConflictError)) throw e;
  });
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
      // No draft yet, so no revision number: 0 until the first edit makes one.
      version: 0,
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
